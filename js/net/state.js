// Autorytatywny model rozgrywki po stronie klienta. Trwałe wiadomości aplikuje
// w kolejności strumienia (teren, bonusy, statystyki, faza), migawki trzyma
// osobno w buforze interpolacji, a `view(nowMs)` skleja z tego jeden obiekt w
// kształcie, jakiego oczekuje renderer solo: własny czołg z predykcji, własne
// pociski z najświeższej migawki plus niepotwierdzona predykcja, świat obcych
// sprzed `INTERPOLATION_DELAY_MS`, teren i statystyki wprost z serwera.

import {
  BULLET_SPEED, BULLET_SPEED_FAST, TICK_MS, TREAD_MS,
} from '../constants.js';
import { createSnapshotBuffer } from './interpolation.js';

/** O tyle milisekund cofamy świat obcych, żeby zawsze mieć dwie próbki. */
export const INTERPOLATION_DELAY_MS = 100;

const DIRS = [0, 1, 2, 3];
const TANK_KINDS = ['player', 'basic', 'fast', 'power', 'armor'];
const POWERUP_KINDS = ['star', 'grenade', 'helmet', 'clock', 'shovel', 'tank'];
const EFFECT_KINDS = ['boom', 'bigboom', 'score'];
/** Okna życia efektów zgodne z `drawEffects` renderera. */
const EFFECT_MS = [150, 400, 600];
const TANK_PX = 16;
const BULLET_PX = 4;
const POWERUP_PX = 16;

const effectMs = (kind) => EFFECT_MS[EFFECT_KINDS.indexOf(kind)] ?? 0;

/** Renderer liczy klatkę gwiazdki w oknach po 100 ms — cały cykl to 400 ms. */
const SPAWN_STAR_CYCLE_MS = 400;

/** Wektory kierunków jak `dir_vec` w rdzeniu: góra, prawo, dół, lewo. */
const DIR_VECTORS = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/**
 * Górna granica dosuwania własnych pocisków ponad pozycję z migawki. Migawki
 * idą co dwa ticki — dwa takie odstępy pokrywają jittera dostarczenia, a przy
 * stallu łącza pocisk ma zamarznąć, nie rozpędzać się w nieznane.
 */
const MAX_BULLET_LEAD_MS = 4 * TICK_MS;

/**
 * Pozycja z surowej migawki stałaby w miejscu przez ~33 ms i skakała co dwie
 * klatki renderu — dosuwamy pocisk o wiek migawki. Lot jest prostoliniowy ze
 * stałą prędkością, więc do zderzenia ekstrapolacja jest dokładna; prędkość
 * wynika z `power` tą samą regułą co przy spawnie w rdzeniu (power >= 1 to
 * szybszy pocisk — graczowi nadaje go tier, wrogowi typ Power).
 */
const extrapolatedBullet = (bullet, ageMs) => {
  const [vx, vy] = DIR_VECTORS[bullet.dir] ?? [0, 0];
  const speed = bullet.power >= 1 ? BULLET_SPEED_FAST : BULLET_SPEED;
  const lead = Math.min(Math.max(ageMs, 0), MAX_BULLET_LEAD_MS);
  return { ...bullet, x: bullet.x + vx * speed * lead, y: bullet.y + vy * speed * lead };
};

const emptyDynamic = () => ({ tanks: [], bullets: [], powerups: [] });

/**
 * Migawka nie niesie slotu ani strony — jedno i drugie wyprowadzamy ze
 * statystyk i rodzaju czołgu. Flagi serwera są binarne, renderer chce
 * milisekund, więc zamieniamy je na „świeci / nie świeci”; tam, gdzie
 * renderer liczy z licznika KLATKĘ animacji (gwiazdka spawnu, gąsienice),
 * stała wartość zamroziłaby ją, więc fazę wyprowadzamy z zegara widoku —
 * malejąco jak solowy licznik gwiazdki i co `TREAD_MS` dla gąsienic.
 */
const tankView = (tank, statsByTank, nowMs) => ({
  id: tank.id,
  slot: statsByTank.get(tank.id)?.slot ?? null,
  side: tank.kind === 0 ? 'player' : 'enemy',
  kind: TANK_KINDS[tank.kind],
  rect: { x: tank.x, y: tank.y, w: TANK_PX, h: TANK_PX },
  dir: DIRS[tank.dir],
  moving: tank.moving,
  treadPhase: tank.moving ? Math.floor(nowMs / TREAD_MS) % 2 : 0,
  tier: tank.tier,
  armorHits: tank.armorHits,
  shieldMs: tank.shielded ? 1 : 0,
  frozenMs: tank.frozen ? 1 : 0,
  spawnBlinkMs: tank.blinking ? SPAWN_STAR_CYCLE_MS - (nowMs % SPAWN_STAR_CYCLE_MS) : 0,
  flashing: tank.flashing,
  dead: false,
  renderOffsetX: tank.renderOffsetX ?? 0,
  renderOffsetY: tank.renderOffsetY ?? 0,
});

export function createNetworkState({ slot, prediction }) {
  const snapshots = createSnapshotBuffer({ delayMs: INTERPOLATION_DELAY_MS });
  let level = null;
  let stats = [];
  let dynamic = emptyDynamic();
  let effects = [];
  let sounds = [];
  let tally = [];
  let eagleAlive = true;
  let remainingEnemies = 0;
  let stageIndex = 0;
  let phase = 'lobby';
  let lastSnapshotTick = -1;
  // Czy predykcja prowadzi w tej chwili nasz czołg. Rdzeń pamięta gracza aż do
  // kolejnego `start`, więc bez tej bramki po pełnym stanie bez naszego czołgu
  // (śmierć, respawn, dołączenie do trwającej gry) widok rysowałby ducha na
  // ostatniej przewidzianej pozycji. Ustawiają ją i `full`, i każda przyjęta
  // migawka — czołg tak samo dobrze znika i wraca jednym, jak i drugim.
  let predictionStarted = false;

  /** Identyfikator naszego czołgu znamy wyłącznie ze statystyk serwera. */
  const localTankId = () => stats.find((item) => item.slot === slot)?.tankId;

  function applyReliable(message, nowMs) {
    switch (message.type) {
      case 'full':
        level = { stage: message.state.stageIndex, cells: new Uint8Array(message.state.cells) };
        stats = message.state.stats;
        // Wiadomość należy do wołającego — może ją zatrzymać na rejoin albo
        // diagnostykę. Bonusy podmieniamy przy każdym `powerup`, więc bierzemy
        // własny obiekt i własną listę bonusów zamiast referencji. `tanks` i
        // `bullets` zostają wspólne, bo są wyłącznie czytane: KAŻDA przyszła
        // mutacja któregoś z pól `dynamic` wymaga dołożenia tu kopii tej listy.
        dynamic = { ...message.state.dynamic, powerups: [...message.state.dynamic.powerups] };
        eagleAlive = message.state.eagleAlive;
        // Do licznika HUD-u liczą się i wrogowie w kolejce, i ci już na planszy.
        remainingEnemies = message.state.remainingKinds.length
          + dynamic.tanks.filter((tank) => tank.kind !== 0).length;
        stageIndex = message.state.stageIndex;
        phase = 'playing';
        lastSnapshotTick = message.state.tick;
        snapshots.clear();
        prediction.applyTerrain(level.cells);
        {
          const localTank = dynamic.tanks.find((tank) => tank.id === localTankId());
          predictionStarted = Boolean(localTank);
          if (localTank) prediction.start(message.state.tick, localTank);
        }
        break;
      case 'terrain':
        // Bez pełnego stanu nie ma czego łatać — mapa i tak przyjdzie w `full`.
        if (!level) break;
        for (const { index, tile } of message.changes) level.cells[index] = tile;
        prediction.applyTerrain(level.cells);
        break;
      case 'powerup': {
        const same = (item) => item.kind === message.kind
          && item.x === message.x && item.y === message.y;
        dynamic.powerups = dynamic.powerups.filter((item) => !same(item));
        if (message.spawned) {
          dynamic.powerups.push({ kind: message.kind, x: message.x, y: message.y });
        }
        break;
      }
      case 'fx':
        effects.push(...message.effects.map((effect) => {
          const total = effectMs(effect.kind);
          return { ...effect, msLeft: total, expiresAt: nowMs + total };
        }));
        sounds.push(...message.sounds);
        break;
      case 'eagle': eagleAlive = false; break;
      case 'stats': stats = message.stats; break;
      case 'stageCleared': phase = 'cleared'; tally = message.rows; break;
      case 'gameOver': phase = 'gameover'; break;
      case 'pause': phase = message.paused ? 'paused' : 'playing'; break;
      case 'stageStart':
        stageIndex = message.stageIndex;
        phase = 'playing';
        snapshots.clear();
        break;
      case 'welcome': case 'room': case 'peer': case 'error':
        break;
      default:
        throw new Error(`nieobsługiwana wiadomość serwera: ${message.type}`);
    }
  }

  function applySnapshot(snapshot, nowMs) {
    // Datagramy przychodzą powtórzone i nie po kolei; strażnik jest tu, a nie
    // tylko w kontrolerze predykcji, żeby bufor interpolacji też nie cofnął
    // świata obcych.
    if (snapshot.tick <= lastSnapshotTick) return false;
    lastSnapshotTick = snapshot.tick;
    snapshots.push(snapshot, nowMs);
    const localId = localTankId();
    const localTank = snapshot.dynamic.tanks.find((tank) => tank.id === localId);
    // Flaga śledzi rzeczywisty stan predykcji, nie historię samych `full`:
    // spawn po dołączeniu do trwającej gry przychodzi migawkami, a śmierć
    // zabiera nam czołg dokładnie tak samo.
    predictionStarted = Boolean(localTank);
    prediction.reconcile({ tick: snapshot.tick, localTank });
    // Własny pocisk widoczny w migawce ma już autorytatywnego bliźniaka —
    // predykcja go zapomina, żeby po zestrzeleniu pocisku serwera nie wracał
    // do widoku jako duch.
    const ownBullets = snapshot.dynamic.bullets.filter((bullet) => bullet.ownerId === localId);
    if (ownBullets.length) prediction.confirmBullets(ownBullets);
    remainingEnemies = snapshot.remainingEnemies;
    return true;
  }

  function tick({ tick: tickNumber, frame }, nowMs) {
    // Do kolizji lokalnych bierzemy najświeższy znany układ obcych, nie ten
    // opóźniony do rysowania: predykcja ma zgadywać teraźniejszość serwera.
    const current = snapshots.sample(nowMs + INTERPOLATION_DELAY_MS) ?? dynamic;
    const localId = localTankId();
    prediction.tick(tickNumber, frame, current.tanks.filter((tank) => tank.id !== localId));
  }

  function view(nowMs) {
    const sampled = snapshots.sample(nowMs) ?? dynamic;
    const predicted = prediction.view();
    const localId = localTankId();
    const statsByTank = new Map(stats.map((item) => [item.tankId, item]));
    const remoteTanks = sampled.tanks.filter((tank) => tank.id !== localId);
    // Własny czołg rysujemy z predykcji; korekta dojeżdża jako przesunięcie
    // obrazu, żeby uzgodnienie nie było widocznym skokiem.
    const localTank = predictionStarted && localId !== undefined && predicted.tank
      ? [{
        ...predicted.tank,
        renderOffsetX: predicted.visualCorrection.x,
        renderOffsetY: predicted.visualCorrection.y,
      }]
      : [];
    // Własne pociski czytamy z NAJŚWIEŻSZEJ migawki: opóźnienie interpolacyjne
    // wygładza świat obcych, a próbka sprzed `INTERPOLATION_DELAY_MS` cofałaby
    // świeżo wystrzelony pocisk o kilkadziesiąt pikseli względem predykcji.
    // Między migawkami (co ~2 ticki) dosuwamy je o wiek migawki, żeby przy
    // renderze 60 Hz nie przycinały się co dwie klatki.
    // Pociski predykcji potwierdzone migawką rdzeń już usunął
    // (`confirmBullets` przy `applySnapshot`), więc reszta listy to wyłącznie
    // strzały, których serwer jeszcze nie ujął — lecą obok serwerowych aż do
    // potwierdzenia albo wygaśnięcia wiekiem.
    // Bez znanego id własnego czołgu nie odróżnimy swoich pocisków od obcych,
    // a bez wystartowanej predykcji jej pociski są równie nieaktualne jak czołg.
    const latest = snapshots.latest();
    const freshest = latest?.snapshot.dynamic ?? dynamic;
    const bulletAgeMs = latest ? nowMs - latest.receivedAtMs : 0;
    const serverOwnBullets = freshest.bullets
      .filter((bullet) => bullet.ownerId === localId)
      .map((bullet) => extrapolatedBullet(bullet, bulletAgeMs));
    const predictedBullets = predictionStarted && localId !== undefined ? predicted.bullets : [];
    const ownBullets = [...serverOwnBullets, ...predictedBullets];
    effects = effects
      .filter((effect) => effect.expiresAt > nowMs)
      .map((effect) => ({ ...effect, msLeft: effect.expiresAt - nowMs }));
    // Dźwięki są jednorazowe: kto odczytał widok, ten je odegrał.
    const pending = sounds;
    sounds = [];
    return {
      localSlot: slot,
      level,
      eagleAlive,
      elapsedMs: nowMs,
      phase,
      stats,
      tally,
      stageNumber: stageIndex + 1,
      remainingEnemies,
      tanks: [...localTank, ...remoteTanks].map((tank) => tankView(tank, statsByTank, nowMs)),
      bullets: [...ownBullets, ...sampled.bullets.filter((bullet) => bullet.ownerId !== localId)]
        .map((bullet) => ({
          ...bullet,
          rect: { x: bullet.x, y: bullet.y, w: BULLET_PX, h: BULLET_PX },
          dead: false,
        })),
      powerups: sampled.powerups.map((item) => ({
        ...item,
        kind: POWERUP_KINDS[item.kind] ?? item.kind,
        rect: { x: item.x, y: item.y, w: POWERUP_PX, h: POWERUP_PX },
        taken: false,
      })),
      effects: effects.map(({ expiresAt, ...effect }) => effect),
      sounds: pending,
    };
  }

  // Zwolnienie rdzenia WASM zostaje u właściciela kontrolera predykcji: `reset`
  // ma czyścić sesję, a nie zamykać rdzeń, bo zaraz po nim może przyjść `full`.
  function reset() {
    snapshots.clear();
    level = null;
    stats = [];
    dynamic = emptyDynamic();
    effects = [];
    sounds = [];
    tally = [];
    eagleAlive = true;
    remainingEnemies = 0;
    stageIndex = 0;
    phase = 'lobby';
    lastSnapshotTick = -1;
    predictionStarted = false;
  }

  return { applyReliable, applySnapshot, tick, view, reset };
}
