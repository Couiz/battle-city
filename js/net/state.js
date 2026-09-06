import { TREAD_MS, TICK_MS, BULLET_SPEED, BULLET_SPEED_FAST } from '../constants.js';
import { createSnapshotBuffer } from './interpolation.js';

const TANK_KINDS = Object.freeze(['player', 'basic', 'fast', 'power', 'armor']);
const POWERUP_KINDS = Object.freeze(['star', 'grenade', 'helmet', 'clock', 'shovel', 'tank']);
const EFFECT_MS = Object.freeze({ boom: 150, bigboom: 400, score: 600 });
const MAX_PENDING_SHOT_SOUNDS = 64;
const shotKey = (ownerId, tick) => `${ownerId}:${tick}`;
const emptyDynamic = () => ({ tanks: [], bullets: [], powerups: [] });
const rect = (item, size) => ({ x: item.x, y: item.y, w: size, h: size });
function projectBullet(bullet, ms) {
  const distance = ms * (bullet.power >= 1 ? BULLET_SPEED_FAST : BULLET_SPEED);
  return { ...bullet,
    x: bullet.x + (bullet.dir === 1 ? distance : bullet.dir === 3 ? -distance : 0),
    y: bullet.y + (bullet.dir === 2 ? distance : bullet.dir === 0 ? -distance : 0) };
}
const tankView = (tank, statsByTank, nowMs) => ({
  id: tank.id, slot: statsByTank.get(tank.id)?.slot ?? null,
  side: tank.kind === 0 ? 'player' : 'enemy', kind: TANK_KINDS[tank.kind],
  rect: rect(tank, 16), dir: tank.dir, moving: tank.moving,
  treadPhase: tank.moving ? Math.floor(Math.max(0, nowMs) / TREAD_MS) % 2 : 0, tier: tank.tier, armorHits: tank.armorHits,
  shieldMs: tank.shielded ? 1 : 0, frozenMs: tank.frozen ? 1 : 0,
  // Dodatnia wartość wybiera klatkę gwiazdki; tylko serwer kończy blinking.
  spawnBlinkMs: tank.blinking ? 1 + Math.max(0, nowMs) % 400 : 0, flashing: tank.flashing, dead: false,
  renderOffsetX: tank.renderOffsetX ?? 0, renderOffsetY: tank.renderOffsetY ?? 0,
});

/** Właściciel predykcji. Reliable rozstrzyga świat, migawki korygują ruch. */
export function createNetworkState({ slot, prediction }) {
  if (slot !== 0 && slot !== 1) throw new RangeError('invalid player slot');
  const snapshots = createSnapshotBuffer();
  let level = null;
  let stats = [];
  let dynamic = emptyDynamic();
  let powerups = [];
  let effects = [];
  let sounds = [];
  let eagleAlive = true;
  let remainingEnemies = 0;
  let stageIndex = 0;
  let phase = 'waiting';
  let paused = false;
  let tally = [];
  let lastSnapshotTick = null;
  let lastPredictionAt = null;
  let disposed = false;
  let resolvedShotTick = null;
  const pendingShotSounds = new Map();
  const queuedShotSounds = new Set();

  function requireOpen() {
    if (disposed) throw new Error('network state is disposed');
  }
  function localId() { return stats.find(item => item.slot === slot)?.tankId; }
  function localTank() { return dynamic.tanks.find(tank => tank.id === localId()) ?? null; }
  function ownBullets() { return dynamic.bullets.filter(bullet => bullet.ownerId === localId() && !bullet.enemy); }

  function resetMotion() {
    lastPredictionAt = null;
    snapshots.clear();
    prediction.start(lastSnapshotTick ?? 0, localTank(), ownBullets());
  }
  function resetTimeline() {
    requireOpen();
    resetMotion();
    effects = [];
    sounds = [];
    // Anulowana kolejka nie była słyszana; jej potwierdzenia nadal mają zagrać.
    for (const key of queuedShotSounds) pendingShotSounds.delete(key);
    queuedShotSounds.clear();
    return lastSnapshotTick;
  }
  function reset() {
    requireOpen();
    level = null;
    stats = [];
    dynamic = emptyDynamic();
    powerups = [];
    eagleAlive = true;
    remainingEnemies = 0;
    stageIndex = 0;
    phase = 'waiting';
    paused = false;
    tally = [];
    lastSnapshotTick = null;
    pendingShotSounds.clear();
    queuedShotSounds.clear();
    resolvedShotTick = null;
    resetTimeline();
  }

  function applyReliable(message, nowMs) {
    requireOpen();
    switch (message.type) {
      case 'full':
        level = { stage: message.stageIndex, cells: new Uint8Array(message.cells) };
        stats = structuredClone(message.stats);
        dynamic = structuredClone(message.dynamic);
        powerups = structuredClone(message.dynamic.powerups);
        eagleAlive = message.eagleAlive;
        remainingEnemies = message.remainingKinds.length + dynamic.tanks.filter(tank => tank.kind !== 0).length;
        stageIndex = message.stageIndex;
        phase = 'playing';
        paused = false;
        tally = [];
        lastSnapshotTick = message.tick;
        prediction.applyTerrain(level.cells);
        pendingShotSounds.clear();
        queuedShotSounds.clear();
        resolvedShotTick = null;
        resetTimeline();
        break;
      case 'terrain':
        if (!level) break;
        for (const { index, tile } of message.changes) level.cells[index] = tile;
        prediction.applyTerrain(level.cells);
        break;
      case 'powerup': {
        if (!level) break;
        const same = item => item.kind === message.kind && item.x === message.x && item.y === message.y;
        powerups = powerups.filter(item => !same(item));
        if (message.spawned) powerups.push({ kind: message.kind, x: message.x, y: message.y });
        break;
      }
      case 'fx':
        if (!level) break;
        effects = effects.filter(effect => effect.expiresAt > nowMs);
        effects.push(...message.effects.map(effect => ({ ...effect, expiresAt: nowMs + EFFECT_MS[effect.kind] })));
        sounds.push(...message.sounds);
        for (const ownerId of message.shooterIds) {
          const key = shotKey(ownerId, message.tick);
          if (!pendingShotSounds.delete(key)) sounds.push('shoot');
          queuedShotSounds.delete(key);
        }
        // Dopiero późniejszy tick na reliable dowodzi, że wcześniejsze potwierdzenie
        // już nie przyjdzie. Snapshot może wyprzedzić ten strumień i nie zwalnia kluczy.
        for (const [key, tick] of pendingShotSounds) {
          if (((message.tick - tick) | 0) > 0) {
            pendingShotSounds.delete(key);
            queuedShotSounds.delete(key);
          }
        }
        // Jedna granica zastępuje historię rozliczonych kluczy i przeżywa cofnięcie
        // do starszego checkpointu przy pauzie/resync. Full rozpoczyna nową epokę.
        if (resolvedShotTick === null || ((message.tick - resolvedShotTick) | 0) > 0) {
          resolvedShotTick = message.tick;
        }
        break;
      case 'eagle': if (level) eagleAlive = false; break;
      case 'stats': if (level) stats = structuredClone(message.stats); break;
      case 'stageCleared':
        if (!level) break;
        phase = 'cleared';
        tally = structuredClone(message.rows);
        resetMotion();
        break;
      case 'gameOver':
        if (level) { phase = 'gameover'; resetMotion(); }
        break;
      case 'pause':
        if (level) {
          paused = message.paused;
          // Pauza pokoju nie zmienia podsumowania rozstrzygniętej planszy.
          if (phase !== 'cleared') phase = paused ? 'paused' : 'playing';
          resetTimeline();
        }
        break;
      case 'stageStart':
        reset();
        stageIndex = message.stageIndex;
        break;
      case 'welcome': case 'room': case 'peer': case 'error': case 'pong': break;
      default: throw new Error(`nieobsługiwana wiadomość serwera: ${message.type}`);
    }
  }

  function applySnapshot(snapshot, nowMs) {
    requireOpen();
    if (!level || (lastSnapshotTick !== null && ((snapshot.tick - lastSnapshotTick) | 0) <= 0)) return false;
    snapshots.push(snapshot, nowMs);
    dynamic = structuredClone(snapshot.dynamic);
    lastSnapshotTick = snapshot.tick;
    remainingEnemies = snapshot.remainingEnemies;
    const caughtUp = ((snapshot.tick - prediction.view().tick) | 0) >= 0;
    const result = prediction.reconcile({ tick: snapshot.tick, localTank: localTank(), authoritativeBullets: ownBullets() });
    if (result.hard || caughtUp) lastPredictionAt = nowMs;
    return true;
  }

  function tick({ tick, frame }, nowMs) {
    requireOpen();
    if (!level || phase !== 'playing') return null;
    const result = prediction.tick(tick, frame, dynamic.tanks.filter(tank => tank.id !== localId()));
    lastPredictionAt = nowMs;
    for (const { ownerId, tick } of result.events) {
      const key = shotKey(ownerId, tick);
      if (resolvedShotTick !== null && ((tick - resolvedShotTick) | 0) <= 0) continue;
      // Pełny bufor nie wyrzuca nierozliczonych strzałów. Dalsze audio poczeka
      // na reliable, zachowując pojedyncze odtworzenie przy długiej zaległości.
      if (!pendingShotSounds.has(key) && pendingShotSounds.size < MAX_PENDING_SHOT_SOUNDS) {
        pendingShotSounds.set(key, tick);
        queuedShotSounds.add(key);
        sounds.push('shoot');
      }
    }
    return result;
  }

  function view(nowMs) {
    const sampled = snapshots.sample(nowMs) ?? dynamic;
    const predicted = prediction.view();
    // Własny potwierdzony pocisk musi trafić na ten sam checkpoint co predykcja.
    // Inaczej potwierdzenie cofa go o lead wejścia, a dalszy lot schodkuje w 30Hz.
    // Dodatkowa część klatki jest wspólna dla obu list, ograniczona do jednego ticka.
    // Nie rozstrzyga trafień ani nie utrzymuje pocisku usuniętego przez serwer.
    const active = phase === 'playing' && !paused;
    const fractionalMs = active && lastPredictionAt !== null
      ? Math.min(TICK_MS, Math.max(0, nowMs - lastPredictionAt)) : 0;
    const leadMs = active && lastSnapshotTick !== null
      ? Math.min(64, Math.max(0, (predicted.tick - lastSnapshotTick) | 0)) * TICK_MS : 0;
    const statsByTank = new Map(stats.map(item => [item.tankId, item]));
    const own = predicted.tank ? [{ ...predicted.tank,
      renderOffsetX: predicted.visualCorrection.x, renderOffsetY: predicted.visualCorrection.y }] : [];
    return {
      localSlot: slot, level: level ? { ...level, cells: new Uint8Array(level.cells) } : null,
      eagleAlive, elapsedMs: nowMs, phase, paused, stats: structuredClone(stats), tally: structuredClone(tally),
      stageNumber: stageIndex + 1, remainingEnemies,
      tanks: [...own, ...sampled.tanks.filter(tank => tank.id !== localId())].map(tank => tankView(tank, statsByTank, nowMs)),
      bullets: [...ownBullets().map(bullet => projectBullet(bullet, leadMs + fractionalMs)),
        ...predicted.bullets.map(bullet => projectBullet(bullet, fractionalMs)),
        ...sampled.bullets.filter(bullet => bullet.ownerId !== localId() || bullet.enemy)]
        .map(bullet => ({ ...bullet, rect: rect(bullet, 4), dead: false })),
      // Reliable jest jedynym źródłem zmian bonusów pomiędzy pełnymi stanami.
      powerups: powerups.map(item => ({ ...item, kind: POWERUP_KINDS[item.kind], rect: rect(item, 16), taken: false })),
      // Timestamp rAF może poprzedzać odebranie Fx w tej samej klatce; wiek nie jest ujemny.
      effects: effects.filter(effect => effect.expiresAt > nowMs).map(({ expiresAt, ...effect }) => ({ ...effect, msLeft: Math.min(EFFECT_MS[effect.kind], expiresAt - nowMs) })),
      sounds: [...sounds],
    };
  }

  return {
    applyReliable, applySnapshot, tick, view, resetTimeline, reset,
    get checkpointTick() { return level ? prediction.view().tick : null; },
    // Bootstrap wywołuje raz na klatkę, a nie przy każdym odczycie view.
    advanceRender(nowMs) {
      requireOpen();
      prediction.advanceRender();
      effects = effects.filter(effect => effect.expiresAt > nowMs);
    },
    drainSounds() {
      const result = sounds;
      sounds = [];
      queuedShotSounds.clear();
      return result;
    },
    dispose() {
      if (disposed) return;
      reset();
      disposed = true;
      prediction.clear();
    },
  };
}
