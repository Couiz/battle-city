import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetworkState } from '../js/net/state.js';

const GRID = 26;

/** Czołg w kształcie, jaki oddaje `NetCodec.decodeSnapshot` — pozycje w pikselach. */
function tank(id, x, over = {}) {
  return {
    id,
    x,
    y: 0,
    kind: id === 1 ? 0 : 1,
    dir: 0,
    moving: false,
    tier: 0,
    armorHits: 1,
    shielded: false,
    frozen: false,
    blinking: false,
    flashing: false,
    ...over,
  };
}

const bullet = (x, ownerId, over = {}) => ({
  x, y: 8, dir: 0, power: 1, enemy: false, ownerId, ...over,
});

function snapshot({ tick, tanks = [], bullets = [], powerups = [], remainingEnemies = 5 }) {
  return { tick, remainingEnemies, dynamic: { tanks, bullets, powerups } };
}

function fullMessage({ localTankId = 1, tanks, stats } = {}) {
  return {
    type: 'full',
    state: {
      tick: 10,
      stageIndex: 0,
      cells: new Uint8Array(GRID * GRID),
      eagleAlive: true,
      freezeMs: 0,
      shovelMs: 0,
      pendingPowerup: false,
      spawnedCount: 2,
      remainingKinds: [0, 0, 1],
      stats: stats ?? [
        { slot: 0, tankId: localTankId, score: 0, lives: 2, tier: 0, connected: true },
      ],
      dynamic: {
        tanks: tanks ?? [tank(localTankId, 0), tank(2, 40)],
        bullets: [],
        powerups: [],
      },
    },
  };
}

/** Atrapa kontrolera predykcji z Zadania 3 — nagrywa wywołania, oddaje sterowany widok. */
function createFakePrediction(localTankId = 1) {
  return {
    startCalls: [],
    tickCalls: [],
    reconcileCalls: [],
    terrainCalls: [],
    clearCalls: 0,
    viewResult: {
      tank: tank(localTankId, 0),
      bullets: [],
      visualCorrection: { x: 0, y: 0 },
    },
    confirmCalls: [],
    start(tick, startTank) { this.startCalls.push({ tick, tank: startTank }); },
    tick(tick, frame, remoteTanks) { this.tickCalls.push({ tick, frame, remoteTanks }); },
    reconcile(snap) { this.reconcileCalls.push(snap); return { corrected: false }; },
    // Atrapa powtarza kontrakt rdzenia: potwierdzony bliźniak (ten sam
    // kierunek, nie ZA pozycją serwera wzdłuż lotu, najbliższy w promieniu
    // 48 px) znika z widoku predykcji na zawsze.
    confirmBullets(serverBullets) {
      this.confirmCalls.push(serverBullets);
      const DIR_VECTORS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
      const RADIUS2 = 48 ** 2;
      for (const server of serverBullets) {
        let best = -1;
        let bestDistance2 = Infinity;
        this.viewResult.bullets.forEach((item, index) => {
          if (item.dir !== server.dir) return;
          const [vx, vy] = DIR_VECTORS[item.dir];
          const [dx, dy] = [item.x - server.x, item.y - server.y];
          if (dx * vx + dy * vy < 0) return;
          const distance2 = dx * dx + dy * dy;
          if (distance2 > RADIUS2) return;
          if (distance2 < bestDistance2) { best = index; bestDistance2 = distance2; }
        });
        if (best >= 0) this.viewResult.bullets.splice(best, 1);
      }
    },
    applyTerrain(cells) { this.terrainCalls.push(cells); },
    view() { return this.viewResult; },
    clear() { this.clearCalls += 1; },
  };
}

function stateFixture({ slot = 0, localTankId = 1, ...rest } = {}) {
  const prediction = createFakePrediction(localTankId);
  const state = createNetworkState({ slot, prediction });
  state.applyReliable(fullMessage({ localTankId, ...rest }), 1000);
  return { state, prediction };
}

const stateAfterFull = () => stateFixture().state;

test('full ustawia poziom, statystyki i startuje predykcję lokalnego czołgu', () => {
  const { state, prediction } = stateFixture();
  const view = state.view(1000);
  assert.equal(view.level.cells.length, GRID * GRID);
  assert.equal(view.stageNumber, 1);
  assert.equal(view.phase, 'playing');
  assert.equal(view.eagleAlive, true);
  assert.equal(view.localSlot, 0);
  // Trzy czołgi w kolejce plus jeden wróg już na planszy.
  assert.equal(view.remainingEnemies, 4);
  assert.equal(prediction.startCalls.length, 1);
  assert.deepEqual(prediction.startCalls[0].tick, 10);
  assert.equal(prediction.startCalls[0].tank.id, 1);
  assert.equal(prediction.terrainCalls.length, 1);
});

test('full bez lokalnego czołgu nie startuje predykcji', () => {
  const prediction = createFakePrediction();
  // Bez `start` rdzeń nie ma własnego czołgu, więc widok predykcji jest pusty.
  prediction.viewResult.tank = null;
  const state = createNetworkState({ slot: 1, prediction });
  state.applyReliable(fullMessage(), 1000);
  assert.equal(prediction.startCalls.length, 0);
  assert.deepEqual(state.view(1000).tanks.map((item) => item.id), [1, 2]);
});

test('full bez naszego czołgu nie zostawia ducha z predykcji', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.bullets = [bullet(30, 1)];
  assert.ok(state.view(1000).tanks.some((item) => item.id === 1));

  // Śmierć, respawn albo dołączenie do trwającej gry: statystyki wciąż znają
  // nasz `tankId`, ale czołgu nie ma na planszy, więc predykcja nie startuje.
  state.applyReliable(fullMessage({ tanks: [tank(2, 40)] }), 1010);
  const view = state.view(1010);
  assert.deepEqual(view.tanks.map((item) => item.id), [2]);
  assert.deepEqual(view.bullets, []);
});

test('kolejny full z naszym czołgiem wraca do predykcji', () => {
  const { state, prediction } = stateFixture();
  state.applyReliable(fullMessage({ tanks: [tank(2, 40)] }), 1010);
  state.applyReliable(fullMessage(), 1020);
  prediction.viewResult.bullets = [bullet(30, 1)];
  const view = state.view(1020);
  assert.equal(view.tanks.find((item) => item.id === 1).rect.x, 0);
  assert.deepEqual(view.bullets.map((item) => item.x), [30]);
});

for (const [name, message, assertState] of [
  ['teren', { type: 'terrain', changes: [{ index: 9, tile: 2 }] },
    (view) => assert.equal(view.level.cells[9], 2)],
  ['orzeł', { type: 'eagle' }, (view) => assert.equal(view.eagleAlive, false)],
  ['pauza', { type: 'pause', paused: true, bySlot: 1 },
    (view) => assert.equal(view.phase, 'paused')],
  ['game over', { type: 'gameOver' }, (view) => assert.equal(view.phase, 'gameover')],
  ['statystyki', { type: 'stats', stats: [{ slot: 0, tankId: 7, lives: 2, score: 500 }] },
    (view) => assert.equal(view.stats[0].tankId, 7)],
  ['koniec planszy', { type: 'stageCleared', stageIndex: 0, rows: [] },
    (view) => assert.equal(view.phase, 'cleared')],
  ['start planszy', { type: 'stageStart', stageIndex: 4, tick: 900 },
    (view) => assert.equal(view.stageNumber, 5)],
]) {
  test(`reliable aktualizuje ${name}`, () => {
    const state = stateAfterFull();
    state.applyReliable(message, 1000);
    assertState(state.view(1000));
  });
}

test('zdjęcie pauzy wraca do gry', () => {
  const state = stateAfterFull();
  state.applyReliable({ type: 'pause', paused: true, bySlot: 1 }, 1000);
  state.applyReliable({ type: 'pause', paused: false, bySlot: 1 }, 1010);
  assert.equal(state.view(1010).phase, 'playing');
});

test('teren trafia też do rdzenia predykcji', () => {
  const { state, prediction } = stateFixture();
  state.applyReliable({ type: 'terrain', changes: [{ index: 9, tile: 2 }] }, 1000);
  assert.equal(prediction.terrainCalls.length, 2);
  assert.equal(prediction.terrainCalls.at(-1)[9], 2);
});

test('wiersze podsumowania planszy trafiają do widoku', () => {
  const state = stateAfterFull();
  const rows = [{ slot: 0, tally: [{ kind: 1, count: 7, points: 700 }], total: 700 }];
  state.applyReliable({ type: 'stageCleared', stageIndex: 0, rows }, 1000);
  assert.deepEqual(state.view(1000).tally, rows);
});

test('wiadomości sesyjne nie ruszają stanu, nieznana jest błędem', () => {
  const state = stateAfterFull();
  for (const message of [
    { type: 'welcome', version: 1, token: new Uint8Array(16), slot: 0 },
    { type: 'room', code: 'K7XM', stageIndex: 0, slot: 0, peers: 2 },
    { type: 'peer', slot: 1, event: 'gone' },
    { type: 'error', code: 7 },
  ]) state.applyReliable(message, 1000);
  assert.equal(state.view(1000).phase, 'playing');
  assert.throws(() => state.applyReliable({ type: 'nic-takiego' }, 1000),
    /nieobsługiwana wiadomość serwera: nic-takiego/);
});

test('spawn i zniknięcie bonusu zmieniają widok', () => {
  const state = stateAfterFull();
  const event = { type: 'powerup', spawned: true, kind: 0, x: 64, y: 80 };
  state.applyReliable(event, 1000);
  const [powerup] = state.view(1000).powerups;
  assert.equal(powerup.kind, 'star');
  assert.deepEqual(powerup.rect, { x: 64, y: 80, w: 16, h: 16 });
  assert.equal(powerup.taken, false);
  state.applyReliable({ ...event, spawned: false }, 1010);
  assert.equal(state.view(1010).powerups.length, 0);
});

test('model nie mutuje wiadomości full wołającego', () => {
  const prediction = createFakePrediction();
  const state = createNetworkState({ slot: 0, prediction });
  const message = fullMessage();
  const before = structuredClone(message.state.dynamic);
  state.applyReliable(message, 1000);
  state.applyReliable({ type: 'powerup', spawned: true, kind: 0, x: 64, y: 80 }, 1010);
  assert.deepEqual(message.state.dynamic, before);
  assert.equal(state.view(1010).powerups.length, 1);
});

test('powtórzony spawn bonusu nie dubluje pola', () => {
  const state = stateAfterFull();
  const event = { type: 'powerup', spawned: true, kind: 0, x: 64, y: 80 };
  state.applyReliable(event, 1000);
  state.applyReliable(event, 1010);
  assert.equal(state.view(1010).powerups.length, 1);
});

test('FX dostarcza efekt i dźwięk tylko przez reliable', () => {
  const state = stateAfterFull();
  state.applyReliable({
    type: 'fx',
    effects: [{ kind: 'boom', value: 0, x: 10, y: 20 }],
    sounds: ['explode-enemy'],
  }, 1000);
  const view = state.view(1001);
  assert.equal(view.effects[0].kind, 'boom');
  assert.equal(view.effects[0].msLeft, 149);
  assert.equal(view.effects[0].expiresAt, undefined);
  assert.deepEqual(view.sounds, ['explode-enemy']);
});

test('efekt znika po swoim oknie czasu', () => {
  const state = stateAfterFull();
  state.applyReliable({
    type: 'fx',
    effects: [{ kind: 'boom', value: 0, x: 10, y: 20 }, { kind: 'score', value: 500, x: 1, y: 2 }],
    sounds: [],
  }, 1000);
  assert.equal(state.view(1149).effects.length, 2);
  assert.deepEqual(state.view(1151).effects.map((effect) => effect.kind), ['score']);
  assert.equal(state.view(1601).effects.length, 0);
});

test('dźwięki są zużywane przy odczycie widoku', () => {
  const state = stateAfterFull();
  state.applyReliable({ type: 'fx', effects: [], sounds: ['shoot'] }, 1000);
  assert.deepEqual(state.view(1000).sounds, ['shoot']);
  assert.deepEqual(state.view(1001).sounds, []);
});

test('stara migawka nie cofa ostatniego ticku', () => {
  const { state, prediction } = stateFixture({ slot: 0, localTankId: 1 });
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20)] }), 1000);
  state.applySnapshot(snapshot({ tick: 18, tanks: [tank(1, 5)] }), 1010);
  assert.equal(prediction.reconcileCalls.length, 1);
  assert.equal(prediction.reconcileCalls[0].tick, 20);
  assert.equal(prediction.reconcileCalls[0].localTank.x, 20);
});

test('spawn przyniesiony migawkami wraca do widoku bez kolejnego full', () => {
  // Dołączenie do trwającej gry: pełny stan zastaje nas jeszcze bez czołgu.
  const { state, prediction } = stateFixture({ tanks: [tank(2, 40)] });
  assert.deepEqual(state.view(1000).tanks.map((item) => item.id), [2]);
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 8), tank(2, 40)] }), 1000);
  state.applySnapshot(snapshot({ tick: 22, tanks: [tank(1, 12), tank(2, 44)] }), 1100);
  prediction.viewResult.tank = tank(1, 12);
  assert.equal(state.view(1150).tanks.find((item) => item.id === 1).rect.x, 12);
});

test('migawka bez naszego czołgu gasi rysowanie predykcji', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.bullets = [bullet(30, 1)];
  assert.ok(state.view(1000).tanks.some((item) => item.id === 1));
  // Śmierć: `reconcile` bez czołgu czyści gracza w rdzeniu, ale model nie ma
  // się opierać na tym, co zostało w atrapie — flaga ma się zgadzać sama.
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(2, 40)] }), 1000);
  const view = state.view(1000);
  assert.deepEqual(view.tanks.map((item) => item.id), [2]);
  assert.deepEqual(view.bullets, []);
});

test('migawka odświeża licznik pozostałych wrogów', () => {
  const { state } = stateFixture();
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20)], remainingEnemies: 13 }), 1000);
  assert.equal(state.view(1000).remainingEnemies, 13);
});

test('migawka bez lokalnego czołgu uzgadnia brak czołgu', () => {
  const { state, prediction } = stateFixture();
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(2, 40)] }), 1000);
  assert.equal(prediction.reconcileCalls[0].localTank, undefined);
});

test('widok składa lokalną predykcję i obcą interpolację', () => {
  const { state, prediction } = stateFixture({ slot: 0, localTankId: 1 });
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20), tank(2, 40)] }), 1000);
  state.applySnapshot(snapshot({ tick: 22, tanks: [tank(1, 22), tank(2, 44)] }), 1100);
  prediction.viewResult.tank.x = 25;
  const view = state.view(1150);
  assert.equal(view.tanks.find((item) => item.id === 1).rect.x, 25);
  assert.equal(view.tanks.find((item) => item.id === 2).rect.x, 42);
});

test('korekta wizualna trafia do widoku jako renderOffset', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.visualCorrection = { x: -3, y: 2 };
  const localTank = state.view(1000).tanks.find((item) => item.id === 1);
  assert.equal(localTank.renderOffsetX, -3);
  assert.equal(localTank.renderOffsetY, 2);
});

test('widok mapuje czołgi na kształt renderera', () => {
  const { state } = stateFixture({
    tanks: [tank(1, 0), tank(2, 40, { kind: 4, dir: 2, moving: true, armorHits: 3, shielded: true, blinking: true, frozen: true, flashing: true })],
  });
  const enemy = state.view(1000).tanks.find((item) => item.id === 2);
  assert.deepEqual(enemy, {
    id: 2,
    slot: null,
    side: 'enemy',
    kind: 'armor',
    rect: { x: 40, y: 0, w: 16, h: 16 },
    dir: 2,
    moving: true,
    // Fazy animacji pochodzą z zegara widoku: 1000 ms to parzysta faza
    // gąsienic i 200 ms do końca bieżącego cyklu gwiazdki.
    treadPhase: 0,
    tier: 0,
    armorHits: 3,
    shieldMs: 1,
    frozenMs: 1,
    spawnBlinkMs: 200,
    flashing: true,
    dead: false,
    renderOffsetX: 0,
    renderOffsetY: 0,
  });
  const player = state.view(1000).tanks.find((item) => item.id === 1);
  assert.equal(player.side, 'player');
  assert.equal(player.kind, 'player');
  assert.equal(player.slot, 0);
});

test('gwiazdka spawnu i gąsienice animują z upływem czasu widoku', () => {
  const { state } = stateFixture({
    tanks: [tank(1, 0), tank(2, 40, { blinking: true, moving: true })],
  });
  const enemyAt = (ms) => state.view(ms).tanks.find((item) => item.id === 2);
  // Dwa odczyty w różnych oknach 100 ms muszą dać inną klatkę gwiazdki,
  // a licznik nie może spaść do zera, póki flaga świeci.
  const [early, late] = [enemyAt(1000), enemyAt(1100)];
  assert.notEqual(early.spawnBlinkMs, late.spawnBlinkMs);
  assert.notEqual(
    Math.floor(early.spawnBlinkMs / 100) % 4,
    Math.floor(late.spawnBlinkMs / 100) % 4,
  );
  assert.ok(early.spawnBlinkMs > 0 && late.spawnBlinkMs > 0);
  assert.notEqual(enemyAt(1000).treadPhase, enemyAt(1030).treadPhase);
});

test('własny czołg z predykcji animuje gąsienice tak samo jak zdalne', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.tank = tank(1, 0, { moving: true });
  const ownAt = (ms) => state.view(ms).tanks.find((item) => item.id === 1);
  assert.notEqual(ownAt(1000).treadPhase, ownAt(1030).treadPhase);
});

test('czołg stojący trzyma stałą fazę gąsienic', () => {
  const { state } = stateFixture({ tanks: [tank(1, 0), tank(2, 40)] });
  const enemyAt = (ms) => state.view(ms).tanks.find((item) => item.id === 2);
  assert.equal(enemyAt(1000).treadPhase, 0);
  assert.equal(enemyAt(1030).treadPhase, 0);
});

test('przed pierwszą migawką rysujemy przewidywane pociski', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.bullets = [bullet(30, 1)];
  const view = state.view(1000);
  assert.equal(view.bullets.length, 1);
  assert.deepEqual(view.bullets[0].rect, { x: 30, y: 8, w: 4, h: 4 });
  assert.equal(view.bullets[0].dead, false);
});

test('autorytatywny pocisk własny zastępuje przewidywany, obce zostają', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.bullets = [bullet(30, 1)];
  state.applySnapshot(snapshot({
    tick: 20,
    tanks: [tank(1, 0), tank(2, 40)],
    bullets: [bullet(50, 1), bullet(80, 2, { enemy: true })],
  }), 1000);
  const view = state.view(1000);
  assert.deepEqual(view.bullets.map((item) => item.x), [50, 80]);
});

test('migawka bez własnego pocisku wraca do predykcji', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.bullets = [bullet(30, 1)];
  state.applySnapshot(snapshot({
    tick: 20,
    tanks: [tank(1, 0)],
    bullets: [bullet(80, 2, { enemy: true })],
  }), 1000);
  assert.deepEqual(state.view(1000).bullets.map((item) => item.x), [30, 80]);
});

test('własne pociski idą z najświeższej migawki, obce z próbki opóźnionej', () => {
  const { state } = stateFixture();
  state.applySnapshot(snapshot({
    tick: 20, tanks: [tank(1, 0)], bullets: [bullet(10, 1), bullet(80, 2, { enemy: true })],
  }), 1000);
  state.applySnapshot(snapshot({
    tick: 22, tanks: [tank(1, 0)], bullets: [bullet(30, 1), bullet(90, 2, { enemy: true })],
  }), 1100);
  // Cel interpolacji (1150 - 100 ms) leży w połowie między migawkami: obcy
  // pocisk jest zlepiony, własny bierze pozycję prosto z nowszej migawki.
  assert.deepEqual(state.view(1150).bullets.map((item) => item.x), [30, 85]);
});

test('własny pocisk płynie między migawkami zamiast stać w miejscu', () => {
  const { state } = stateFixture();
  // Pocisk serwera leci w prawo (dir 1); migawki idą co ~33 ms, ale render
  // 60 Hz czyta widok częściej — pozycja ma się dosuwać o wiek migawki.
  state.applySnapshot(snapshot({
    tick: 20, tanks: [tank(1, 0)], bullets: [bullet(50, 1, { dir: 1 })],
  }), 1000);
  const xAt = (ms) => state.view(ms).bullets[0].x;
  assert.equal(xAt(1000), 50);
  const early = xAt(1016);
  const late = xAt(1032);
  assert.ok(early > 50, `pocisk ma się dosunąć: ${early}`);
  assert.ok(late > early, `i płynąć dalej w kolejnej klatce: ${late}`);
  // Prędkość zgodna z rdzeniem: power 1 to szybki pocisk, 0.24 px/ms.
  assert.ok(Math.abs(early - (50 + 0.24 * 16)) < 1e-9);
});

test('stall łącza zamraża własny pocisk po dwóch odstępach migawek', () => {
  const { state } = stateFixture();
  state.applySnapshot(snapshot({
    tick: 20, tanks: [tank(1, 0)], bullets: [bullet(50, 1, { dir: 1 })],
  }), 1000);
  const xAt = (ms) => state.view(ms).bullets[0].x;
  // Limit dosuwu to 4 ticki (~67 ms) — dalszy brak migawek nie rozpędza
  // pocisku w nieznane, tylko go zatrzymuje.
  const frozen = xAt(1100);
  assert.equal(xAt(1300), frozen);
  assert.ok(frozen <= 50 + 0.24 * (4 * (1000 / 60)) + 1e-9, `zamrożony na ${frozen}`);
});

test('pocisk potwierdzony migawką nie cofa się do pozycji serwera z opóźnieniem', () => {
  const { state, prediction } = stateFixture();
  // Predykcja zdążyła dowieźć pocisk do 50, serwer widzi go jeszcze na 44.
  prediction.viewResult.bullets = [bullet(50, 1)];
  state.applySnapshot(snapshot({
    tick: 20, tanks: [tank(1, 0)], bullets: [bullet(44, 1)],
  }), 1000);
  assert.equal(prediction.confirmCalls.length, 1);
  assert.deepEqual(prediction.confirmCalls[0].map((item) => item.x), [44]);
  // Jeden pocisk w widoku — serwerowy z najświeższej migawki, bez duplikatu
  // i bez skoku do próbki sprzed `INTERPOLATION_DELAY_MS`.
  assert.deepEqual(state.view(1000).bullets.map((item) => item.x), [44]);
});

test('po śmierci pocisku serwera bliźniak z predykcji nie wraca jako duch', () => {
  const { state, prediction } = stateFixture();
  prediction.viewResult.bullets = [bullet(50, 1)];
  state.applySnapshot(snapshot({
    tick: 20, tanks: [tank(1, 0)], bullets: [bullet(44, 1)],
  }), 1000);
  // Pocisk serwera w coś trafił i zniknął z migawki — potwierdzony bliźniak
  // został już zapomniany, więc widok nie ma czego wskrzeszać.
  state.applySnapshot(snapshot({ tick: 22, tanks: [tank(1, 0)], bullets: [] }), 1033);
  assert.deepEqual(state.view(1033).bullets, []);
});

test('dwa pociski w locie: potwierdzony serwerowy obok świeżej predykcji', () => {
  const { state, prediction } = stateFixture();
  // Tier 2: pierwszy strzał doleciał do 60, drugi dopiero opuścił lufę.
  prediction.viewResult.bullets = [bullet(60, 1), bullet(20, 1)];
  state.applySnapshot(snapshot({
    tick: 20, tanks: [tank(1, 0)], bullets: [bullet(55, 1)],
  }), 1000);
  // Serwer zna na razie tylko pierwszy pocisk — parowanie zdejmuje jego
  // bliźniaka, drugi zostaje widoczny bez zamiany miejscami.
  assert.deepEqual(state.view(1000).bullets.map((item) => item.x), [55, 20]);
});

test('tick oddaje predykcji świeżą listę obcych czołgów bez lokalnego', () => {
  const { state, prediction } = stateFixture();
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20), tank(2, 40)] }), 1000);
  state.tick({ tick: 21, frame: { dir: 1, shoot: false } }, 1000);
  const [call] = prediction.tickCalls;
  assert.equal(call.tick, 21);
  assert.deepEqual(call.remoteTanks.map((item) => item.id), [2]);
  state.tick({ tick: 22, frame: { dir: 1, shoot: false } }, 1000);
  assert.notEqual(prediction.tickCalls[0].remoteTanks, prediction.tickCalls[1].remoteTanks);
});

test('tick przed pierwszą migawką korzysta z pełnego stanu', () => {
  const { state, prediction } = stateFixture();
  state.tick({ tick: 11, frame: { dir: null, shoot: false } }, 1000);
  assert.deepEqual(prediction.tickCalls[0].remoteTanks.map((item) => item.id), [2]);
});

test('start planszy czyści bufor migawek', () => {
  const { state } = stateFixture();
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20), tank(2, 99)] }), 1000);
  assert.equal(state.view(1000).tanks.find((item) => item.id === 2).rect.x, 99);
  state.applyReliable({ type: 'stageStart', stageIndex: 1, tick: 900 }, 1010);
  // Bufor pusty — widok wraca do ostatniego pełnego stanu.
  assert.equal(state.view(1010).tanks.find((item) => item.id === 2).rect.x, 40);
});

test('reset czyści stan sesji, ale nie zamyka rdzenia predykcji', () => {
  const { state, prediction } = stateFixture();
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20)] }), 1000);
  state.reset();
  assert.equal(prediction.clearCalls, 0);
  const view = state.view(1000);
  assert.deepEqual(view.tanks, []);
  assert.deepEqual(view.bullets, []);
  assert.deepEqual(view.powerups, []);
  assert.deepEqual(view.stats, []);
  assert.equal(view.level, null);
  // Po resecie ten sam tick migawki wolno zastosować od nowa.
  state.applyReliable(fullMessage(), 1100);
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20)] }), 1100);
  assert.equal(prediction.reconcileCalls.length, 2);
});
