export const TICK_MS = 1000 / 60;
const HANDSHAKE_MS = 10_000;
const RECONNECT_MS = 60_000;
const PING_INTERVAL_MS = 500;
const PING_TIMEOUT_MS = 2_000;
const SNAPSHOT_SILENCE_MS = 250;
const TOKEN_PREFIX = 'tank1990.multiplayer.token:';
const LOST = 'UTRACONO POLACZENIE Z SERWEREM';
const ERROR_TEXT = {
  1: 'POKOJ NIE ISTNIEJE', 2: 'POKOJ JEST PELNY',
  3: 'ZAKTUALIZUJ GRE ODSWIEZ STRONE', 4: 'NIEPOPRAWNE ZADANIE',
  5: 'TYLKO ZALOZYCIEL MOZE TO ZROBIC', 6: 'POKOJ ZOSTAL ZAMKNIETY', 7: 'GRA JUZ TRWA',
};
const neutral = () => ({ dir: -1, shoot: false });
const delta = (a, b) => (a - b) | 0;
const validToken = value => Array.isArray(value) && value.length === 16
  && value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255);
const sameToken = (a, b) => a !== null && a.length === b.length && a.every((byte, i) => byte === b[i]);

/** Jedyny właściciel transportu, predykcji i zegara wejść multiplayer. */
export function createMultiplayerSession({ endpoint, transportFactory, codecFactory,
  predictionFactory, stateFactory, sessionStore,
  setTimer = setTimeout, clearTimer = clearTimeout, now = () => performance.now() }) {
  const url = new URL(endpoint);
  url.hash = '';
  const tokenKey = TOKEN_PREFIX + url.href;
  let current = null;
  let state = null;
  let status = { kind: 'idle' };
  let token = null;
  let slot = null;
  let inRoom = false;
  let restoring = false;
  let ready = false;
  let connectWaiter = null;
  let reconnectDeadline = null;
  let deadlineTimer = null;
  let retryTimer = null;
  let retryCount = 0;
  let anchor = null;
  let nextInputAt = null;
  let lastInputTick = null;
  let pendingShoot = false;
  let inputHistory = new Map();
  let rttMs = 0;
  let nonce = 0;
  const listeners = new Set();
  function publish(value) {
    status = value;
    for (const listener of listeners) listener({ ...value });
  }
  function storage(operation) { try { return operation(); } catch { return null; } }
  function readToken() {
    const value = storage(() => JSON.parse(sessionStore?.getItem(tokenKey) ?? 'null'));
    return validToken(value) ? Uint8Array.from(value) : null;
  }
  function clearToken() { storage(() => sessionStore?.removeItem(tokenKey)); }
  function settle(error, result) {
    if (!connectWaiter) return;
    const waiter = connectWaiter; connectWaiter = null;
    if (error) waiter.reject(new Error(error)); else waiter.resolve(result);
  }
  function clearSchedule() {
    anchor = null; nextInputAt = null; lastInputTick = null; pendingShoot = false; inputHistory.clear();
  }
  function reanchor(tick, time) { anchor = { tick, time }; }
  function resetTimeline(time = now()) {
    clearSchedule();
    const checkpoint = state?.resetTimeline();
    if (checkpoint != null) reanchor(checkpoint, time);
  }
  function stopAttempt(attempt = current, close = true) {
    if (!attempt) return;
    if (current === attempt) current = null;
    for (const off of attempt.off) off();
    clearTimer(attempt.handshakeTimer); clearTimer(attempt.pingTimer);
    attempt.probe = null;
    if (close) attempt.transport.close();
  }
  function clearReconnect() {
    clearTimer(deadlineTimer); clearTimer(retryTimer);
    deadlineTimer = null; retryTimer = null; reconnectDeadline = null; retryCount = 0;
  }
  function fail(message) {
    stopAttempt(); clearReconnect(); clearSchedule(); ready = false;
    state?.resetTimeline(); settle(message);
    publish({ kind: 'error', message });
  }
  function restoredRoomReady() {
    restoring = false;
    clearReconnect();
    clearTimer(current?.handshakeTimer);
    if (current) current.handshakeDeadline = null;
  }
  function failedAttempt(attempt) {
    if (current !== attempt) return;
    stopAttempt(attempt); ready = false; resetTimeline();
    if (inRoom && token) {
      if (reconnectDeadline === null) {
        reconnectDeadline = now() + RECONNECT_MS;
        deadlineTimer = setTimer(() => fail(LOST), RECONNECT_MS);
      }
      if (now() >= reconnectDeadline) { fail(LOST); return; }
      publish({ kind: 'reconnecting' });
      const delay = Math.min(250 * 2 ** Math.min(retryCount++, 3), 2000);
      retryTimer = setTimer(() => {
        retryTimer = null;
        if (reconnectDeadline !== null && now() < reconnectDeadline) beginAttempt(token);
      }, Math.min(delay, reconnectDeadline - now()));
    } else fail(LOST);
  }
  function send(attempt, bytes, input = false) {
    try {
      return Promise.resolve(input ? attempt.transport.sendInput(bytes) : attempt.transport.sendReliable(bytes))
        .then(ok => current === attempt && ok === true, () => { failedAttempt(attempt); return false; });
    } catch { failedAttempt(attempt); return Promise.resolve(false); }
  }
  function finishHandshake(attempt) {
    if (current !== attempt || !attempt.welcomed || !attempt.transportReady || attempt.handshaken) return;
    attempt.handshaken = true;
    if (!attempt.restored) {
      clearTimer(attempt.handshakeTimer); attempt.handshakeDeadline = null;
      if (!inRoom) publish({ kind: 'lobby', code: null, slot: null });
    }
    settle(null, { restored: attempt.restored });
    ping(attempt);
  }
  function ping(attempt) {
    if (current !== attempt || !attempt.handshaken) return;
    const sentAt = now();
    const value = nonce = (nonce + 1) >>> 0;
    attempt.probe = { nonce: value, sentAt };
    attempt.pingTimer = setTimer(() => {
      if (current !== attempt) return;
      attempt.probe = null; ping(attempt);
    }, PING_TIMEOUT_MS);
    void send(attempt, attempt.codec.ping(value));
  }
  function onReliable(attempt, message) {
    if (current !== attempt) return;
    if (reconnectDeadline !== null && now() >= reconnectDeadline) { fail(LOST); return; }
    if (attempt.handshakeDeadline !== null && now() >= attempt.handshakeDeadline) { failedAttempt(attempt); return; }
    if (message.type === 'error') { fail(ERROR_TEXT[message.code] ?? 'BLAD SERWERA'); return; }
    if (message.type === 'welcome') {
      if (attempt.welcomed) return;
      if (message.version !== attempt.codec.protocolVersion) { fail(ERROR_TEXT[3]); return; }
      const received = Array.from(message.token ?? []);
      if (!validToken(received)) { fail(ERROR_TEXT[4]); return; }
      const restored = sameToken(attempt.requestedToken, received);
      if (reconnectDeadline !== null && !restored) { clearToken(); fail(LOST); return; }
      attempt.welcomed = true; restoring = restored; inRoom = restored;
      token = Uint8Array.from(received); slot = restored ? message.slot : null;
      storage(() => sessionStore?.setItem(tokenKey, JSON.stringify(received)));
      attempt.restored = restored;
      finishHandshake(attempt);
      return;
    }
    if (!attempt.welcomed) return;
    const time = now();
    switch (message.type) {
      case 'pong': {
        const probe = attempt.probe;
        if (!probe || probe.nonce !== message.nonce || time - probe.sentAt >= PING_TIMEOUT_MS) break;
        rttMs = Math.max(0, time - probe.sentAt);
        attempt.probe = null; clearTimer(attempt.pingTimer);
        attempt.pingTimer = setTimer(() => ping(attempt), Math.max(0, PING_INTERVAL_MS - rttMs));
        break;
      }
      case 'room':
        if (ready) break;
        slot = message.slot; inRoom = true; restoredRoomReady();
        publish({ kind: 'lobby', code: message.code, stageIndex: message.stageIndex, slot, peers: message.peers });
        break;
      case 'stageStart':
        ready = false; clearSchedule(); state?.applyReliable(message, time);
        break;
      case 'full': {
        if (slot !== 0 && slot !== 1) break;
        if (!state) {
          const local = message.stats.find(item => item.slot === slot);
          const prediction = predictionFactory({ cells: message.cells, tankId: local?.tankId ?? 0, tick: message.tick, dynamic: message.dynamic });
          state = stateFactory({ slot, prediction });
        }
        state.applyReliable(message, time); clearSchedule(); reanchor(message.tick, time); ready = true;
        if (!restoring) publish({ kind: 'playing' });
        break;
      }
      case 'pause': case 'stageCleared': case 'gameOver':
        if (!ready) break;
        state.applyReliable(message, time);
        // Faza zeruje predykcję wewnątrz stanu. Nie kasuj poprzedzających ją Fx.
        clearSchedule(); reanchor(state.checkpointTick, time); restoredRoomReady();
        if (message.type === 'pause') {
          const view = state.view(time);
          publish(view.phase === 'cleared'
            ? { kind: 'cleared', rows: view.tally, paused: view.paused, bySlot: message.bySlot }
            : { kind: message.paused ? 'paused' : 'playing', bySlot: message.bySlot });
        } else if (message.type === 'stageCleared') {
          publish({ kind: 'cleared', rows: message.rows, paused: state.view(time).paused, bySlot: status.bySlot });
        } else publish({ kind: 'gameover' });
        break;
      case 'peer':
        if (message.event === 'gone') {
          if (ready && (status.kind === 'paused' || (status.kind === 'cleared' && status.paused))) publish({ kind: 'peer-gone', slot: message.slot });
        } else publish({ ...status, peerEvent: message });
        break;
      default: if (ready) state.applyReliable(message, time);
    }
  }
  function onSnapshot(attempt, snapshot) {
    if (current !== attempt || !attempt.welcomed || !ready || restoring) return;
    const time = now();
    if (anchor && delta(snapshot.tick, anchor.tick) < 0) return;
    const stale = anchor && time - anchor.time > SNAPSHOT_SILENCE_MS;
    state.applySnapshot(snapshot, time);
    // Powtórzony checkpoint odświeża zegar, lecz nie nadpisuje świata.
    if (stale) resetTimeline(time);
    reanchor(snapshot.tick, time);
  }
  function beginAttempt(savedToken) {
    let codec;
    let attempt;
    try {
      codec = codecFactory();
      const transport = transportFactory({ codec, url: url.href });
      attempt = { codec, transport, off: [], welcomed: false, transportReady: false, handshaken: false, requestedToken: savedToken, probe: null, handshakeDeadline: now() + HANDSHAKE_MS };
      current = attempt; rttMs = 0;
      for (const [type, handler] of [['reliable', message => onReliable(attempt, message)],
        ['snapshot', snapshot => onSnapshot(attempt, snapshot)], ['closed', () => failedAttempt(attempt)], ['error', () => failedAttempt(attempt)]]) {
        attempt.off.push(transport.on(type, handler));
      }
      attempt.handshakeTimer = setTimer(() => failedAttempt(attempt), HANDSHAKE_MS);
      Promise.resolve(transport.connect(savedToken)).then(() => {
        attempt.transportReady = true;
        finishHandshake(attempt);
      }, () => failedAttempt(attempt));
    } catch {
      if (attempt) failedAttempt(attempt);
      else { codec?.free(); fail(LOST); }
    }
  }
  function command(name, argument, allowed) {
    const attempt = current;
    if (!attempt?.handshaken || !allowed || restoring || status.kind === 'error') return Promise.resolve(false);
    try { return send(attempt, attempt.codec[name](argument)); }
    catch { return Promise.resolve(false); }
  }
  function tick(input, time = now()) {
    if (!ready || restoring || status.kind !== 'playing' || !anchor || !current?.handshaken) return;
    if (time - anchor.time > SNAPSHOT_SILENCE_MS) { pendingShoot = false; return; }
    pendingShoot ||= input.shoot === true;
    if (nextInputAt !== null && time + 1e-6 < nextInputAt) return;
    // Pominięte kroki nie są wysyłane seriami. Zegar zachowuje fazę 60Hz.
    nextInputAt = nextInputAt === null ? time + TICK_MS
      : nextInputAt + (Math.floor((time - nextInputAt + 1e-6) / TICK_MS) + 1) * TICK_MS;
    const ageTicks = Math.floor(Math.max(0, time - anchor.time) / TICK_MS + 1e-6);
    const lead = Math.ceil(rttMs / TICK_MS) + 2;
    const target = (anchor.tick + ageTicks + lead) >>> 0;
    if (lastInputTick !== null && delta(target, lastInputTick) === 0) return;
    if (lastInputTick !== null && delta(target, lastInputTick) < 0) {
      state.resetTimeline(); inputHistory.clear(); pendingShoot = false;
    }
    let checkpoint = state.checkpointTick;
    if (checkpoint === null) return;
    if (delta(target, checkpoint) < 0) return;
    if (delta(target, checkpoint) >= 64) {
      checkpoint = state.resetTimeline(); inputHistory.clear(); pendingShoot = false;
      if (checkpoint === null || delta(target, checkpoint) >= 64) return;
    }
    while (checkpoint !== target) {
      state.tick({ tick: checkpoint, frame: neutral() }, time);
      checkpoint = (checkpoint + 1) >>> 0;
    }
    const frame = { dir: input.dir ?? -1, shoot: pendingShoot };
    pendingShoot = false;
    state.tick({ tick: target, frame }, time);
    inputHistory.set(target, frame);
    const frames = [0, 1, 2].map(offset => inputHistory.get((target - offset) >>> 0) ?? neutral());
    for (const key of inputHistory.keys()) if (delta(target, key) > 2 || delta(target, key) < 0) inputHistory.delete(key);
    lastInputTick = target;
    void send(current, current.codec.input(target, frames.map(item => item.dir), frames.map(item => Number(item.shoot))), true);
  }
  return {
    connect() {
      if (connectWaiter) return connectWaiter.promise;
      if (current || !['idle', 'error'].includes(status.kind)) return Promise.reject(new Error('SESJA JUZ POLACZONA'));
      state?.dispose(); state = null; slot = null; inRoom = false; restoring = false; ready = false; clearSchedule(); clearReconnect();
      token = readToken();
      const promise = new Promise((resolve, reject) => { connectWaiter = { resolve, reject }; });
      connectWaiter.promise = promise;
      publish({ kind: 'connecting' });
      if (connectWaiter?.promise === promise) beginAttempt(token);
      return promise;
    },
    createRoom: stage => command('createRoom', stage, status.kind === 'lobby' && !inRoom),
    joinRoom: code => command('joinRoom', code, status.kind === 'lobby' && !inRoom),
    setStage: stage => command('setStage', stage, status.kind === 'lobby' && inRoom && slot === 0),
    start: () => command('start', undefined, status.kind === 'lobby' && inRoom && slot === 0),
    togglePause: () => command('togglePause', undefined, ready
      && (['playing', 'paused'].includes(status.kind) || (status.kind === 'cleared' && status.paused === true))),
    continueSolo: () => command('continueSolo', undefined, status.kind === 'peer-gone'),
    tick,
    view: (time = now()) => state?.view(time) ?? null,
    advanceRender: (time = now()) => state?.advanceRender(time),
    drainSounds: () => state?.drainSounds() ?? [],
    status: () => ({ ...status }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    leave() {
      const attempt = current;
      stopAttempt(attempt, false); clearReconnect(); clearSchedule();
      settle('ANULOWANO POLACZENIE'); clearToken(); token = null; slot = null;
      inRoom = false; restoring = false; ready = false; state?.dispose(); state = null;
      publish({ kind: 'idle' });
      if (!attempt) return Promise.resolve();
      if (!attempt.handshaken) { attempt.transport.close(); return Promise.resolve(); }
      // Stare zakończenie zamyka wyłącznie swój transport, także po nowym connect.
      return new Promise(resolve => {
        let done = false;
        const finish = () => { if (done) return; done = true; clearTimer(timer); attempt.transport.close(); resolve(); };
        const timer = setTimer(finish, 2000);
        try { Promise.resolve(attempt.transport.sendReliable(attempt.codec.leave())).then(finish, finish); }
        catch { finish(); }
      });
    },
  };
}
