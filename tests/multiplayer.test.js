import test from 'node:test';
import assert from 'node:assert/strict';

const multiplayerModule = await import('../js/multiplayer.js').catch(() => ({}));
const {
  loadMultiplayerConfig, createLazyMultiplayer, createBrowserMultiplayer, safeSessionStore,
} = multiplayerModule;

const hash = Array.from({ length: 32 }, (_, index) => index);
const hex = hash.map(byte => byte.toString(16).padStart(2, '0')).join('');
const published = (url = 'https://localhost:64070') => ({
  algorithm: 'sha-256', value: hash, hex, url,
});
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test('moduł bootstrapu udostępnia jawne, testowalne granice', () => {
  assert.equal(typeof loadMultiplayerConfig, 'function');
  assert.equal(typeof createLazyMultiplayer, 'function');
  assert.equal(typeof createBrowserMultiplayer, 'function');
  assert.equal(typeof safeSessionStore, 'function');
});

test('domyślna konfiguracja bierze endpoint i pełny hash z pliku serwera', async () => {
  if (!loadMultiplayerConfig) return;
  const calls = [];
  const result = await loadMultiplayerConfig({
    pageHref: 'http://localhost:42368/game/index.html',
    loadHash: async url => { calls.push(url.href); return published(); },
  });
  assert.deepEqual(calls, ['http://localhost:42368/game/dev-cert-hash.json']);
  assert.equal(result.endpoint, 'https://localhost:64070/');
  assert.deepEqual(result.certificateHash, Uint8Array.from(hash));
});

test('jawny server ma pierwszeństwo i dostaje pin tylko przy zgodnym endpointcie', async () => {
  if (!loadMultiplayerConfig) return;
  const matching = await loadMultiplayerConfig({
    pageHref: 'http://localhost:42368/?server=https%3A%2F%2FLOCALHOST%3A64070',
    loadHash: async () => published(),
  });
  assert.equal(matching.endpoint, 'https://localhost:64070/');
  assert.deepEqual(matching.certificateHash, Uint8Array.from(hash));

  const foreign = await loadMultiplayerConfig({
    pageHref: 'http://localhost:42368/?server=https%3A%2F%2Fgame.example%3A4433',
    loadHash: async () => published(),
  });
  assert.equal(foreign.endpoint, 'https://game.example:4433/');
  assert.equal(foreign.certificateHash, undefined, 'hash localhost nie może przypiąć obcego serwera');
});

test('jawny server działa bez pliku developerskiego, a domyślny waliduje cały format', async () => {
  if (!loadMultiplayerConfig) return;
  const explicit = await loadMultiplayerConfig({
    pageHref: 'https://client.example/?server=https%3A%2F%2Fgame.example',
    loadHash: async () => { throw new Error('404'); },
  });
  assert.deepEqual(explicit, { endpoint: 'https://game.example/' });

  for (const invalid of [
    { ...published(), algorithm: 'sha-1' },
    { ...published(), value: hash.slice(1) },
    { ...published(), hex: '00'.repeat(32) },
    { ...published(), url: '' },
  ]) {
    await assert.rejects(
      loadMultiplayerConfig({ pageHref: 'https://client.example/', loadHash: async () => invalid }),
      /konfiguracja certyfikatu/i,
    );
  }
});

function fakeSession(result = { restored: false }) {
  const listeners = new Set();
  const calls = [];
  let current = { kind: 'idle' };
  return {
    calls,
    connect: async () => { calls.push(['connect']); return result; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    emit(status) { current = status; for (const listener of listeners) listener(status); },
    status: () => current,
    view: value => ({ value }),
    tick: (...args) => calls.push(['tick', ...args]),
    advanceRender: value => calls.push(['advanceRender', value]),
    drainSounds: () => ['shoot'],
    createRoom: value => Promise.resolve(value === 7),
    joinRoom: value => Promise.resolve(value === 'AB2X'),
    setStage: () => Promise.resolve(true),
    start: () => Promise.resolve(true),
    togglePause: () => Promise.resolve(true),
    continueSolo: () => Promise.resolve(true),
    leave: async () => { calls.push(['leave']); current = { kind: 'idle' }; },
  };
}

test('stabilna fasada ładuje konfigurację dopiero przy connect i przekazuje wynik restore/status', async () => {
  if (!createLazyMultiplayer) return;
  const statuses = [];
  const session = fakeSession({ restored: true });
  let loads = 0;
  const multiplayer = createLazyMultiplayer({
    available: true,
    loadConfig: async () => { loads += 1; return { endpoint: 'https://localhost:64070/' }; },
    createSession: config => { assert.equal(config.endpoint, 'https://localhost:64070/'); return session; },
  });
  multiplayer.subscribe(status => statuses.push(status));
  assert.equal(loads, 0, 'title i solo nie pobierają konfiguracji');
  assert.deepEqual(await multiplayer.connect(), { restored: true });
  assert.equal(loads, 1);
  session.emit({ kind: 'playing' });
  assert.deepEqual(multiplayer.status(), { kind: 'playing' });
  assert.deepEqual(statuses.at(-1), { kind: 'playing' });
  multiplayer.tick({ dir: 1, shoot: false }, 123);
  multiplayer.advanceRender(124);
  assert.deepEqual(session.calls.slice(-2), [
    ['tick', { dir: 1, shoot: false }, 123], ['advanceRender', 124],
  ]);
  assert.deepEqual(multiplayer.drainSounds(), ['shoot']);
  assert.deepEqual(multiplayer.view(125), { value: 125 });
});

test('leave anuluje connect podczas ładowania i nie aktywuje spóźnionej sesji', async () => {
  if (!createLazyMultiplayer) return;
  const loading = deferred();
  let sessions = 0;
  const multiplayer = createLazyMultiplayer({
    available: true,
    loadConfig: () => loading.promise,
    createSession: () => { sessions += 1; return fakeSession(); },
  });
  const connection = multiplayer.connect();
  await multiplayer.leave();
  loading.resolve({ endpoint: 'https://localhost:64070/' });
  await assert.rejects(connection, /anulowano/i);
  assert.equal(sessions, 0);
  assert.deepEqual(multiplayer.status(), { kind: 'idle' });
  assert.equal(multiplayer.view(), null);
});

test('komendy przed utworzeniem sesji bezpiecznie zwracają false', async () => {
  if (!createLazyMultiplayer) return;
  const multiplayer = createLazyMultiplayer({
    available: true,
    loadConfig: async () => ({ endpoint: 'https://localhost:64070/' }),
    createSession: () => fakeSession(),
  });
  assert.equal(await multiplayer.createRoom(0), false);
  assert.equal(await multiplayer.joinRoom('AB2X'), false);
  assert.equal(await multiplayer.start(), false);
});

test('leave odłącza sesję synchronicznie, więc następny connect nie czeka na zamykanie transportu', async () => {
  if (!createLazyMultiplayer) return;
  const closing = deferred();
  let sessions = 0;
  const multiplayer = createLazyMultiplayer({
    available: true,
    loadConfig: async () => ({ endpoint: 'https://localhost:64070/' }),
    createSession: () => {
      sessions += 1;
      const current = fakeSession();
      if (sessions === 1) current.leave = () => closing.promise;
      return current;
    },
  });
  await multiplayer.connect();
  const leaving = multiplayer.leave();
  assert.deepEqual(await multiplayer.connect(), { restored: false });
  assert.equal(sessions, 2);
  closing.resolve();
  await leaving;
});

test('fabryka przeglądarkowa daje transportom świeże kodeki i bezpieczny sessionStorage', async () => {
  if (!createBrowserMultiplayer || !safeSessionStore) return;
  const codecObjects = [];
  let captured;
  const browser = {};
  Object.defineProperty(browser, 'sessionStorage', { get() { throw new Error('security'); } });
  assert.equal(safeSessionStore(browser), null);

  const multiplayer = createBrowserMultiplayer({
    pageHref: 'http://localhost:42368/',
    createWebTransport: () => {},
    sessionStore: null,
    loadHash: async () => published(),
    codecFactory: () => { const codec = {}; codecObjects.push(codec); return codec; },
    transportFactory: options => options,
    predictionFactory: options => options,
    stateFactory: options => options,
    sessionFactory: options => {
      captured = options;
      return fakeSession();
    },
  });
  await multiplayer.connect();
  assert.notEqual(captured.codecFactory(), captured.codecFactory());
  assert.equal(codecObjects.length, 2);
  const codec = {};
  const transport = captured.transportFactory({ codec, url: captured.endpoint });
  assert.equal(transport.codec, codec);
  assert.equal(transport.url, 'https://localhost:64070/');
  assert.deepEqual(transport.certificateHash, Uint8Array.from(hash));
});
