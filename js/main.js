import {
  CANVAS_W, CANVAS_H, FIELD_X, FIELD_Y, FIELD_PX,
  TICK_MS, MAX_CATCHUP_TICKS, CURTAIN_MS, GAMEOVER_MS,
} from './constants.js';
import { buildSpriteSheet } from './sprites.js';
import { createRenderer } from './renderer.js';
import { createApp, createScreenRenderer } from './screens.js';
import { createStorage } from './storage.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createAudio } from './audio.js';
import { initCore } from './core.js';
import { PredictionCore } from '../pkg/tank_core.js';
import { createCodec } from './net/codec.js';
import { createTransport } from './net/transport.js';
import { createPredictionController } from './net/prediction.js';
import { createNetworkState } from './net/state.js';
import { createMultiplayerSession } from './net/session.js';

await initCore();

// Skaluje canvas całkowitą wielokrotnością, żeby piksele pozostały ostre.
export function scaleCanvas(canvas, viewport = window) {
  const scale = Math.max(1, Math.floor(Math.min(
    viewport.innerWidth / CANVAS_W,
    viewport.innerHeight / CANVAS_H,
  )));
  canvas.style.width = `${CANVAS_W * scale}px`;
  canvas.style.height = `${CANVAS_H * scale}px`;
  return scale;
}

/**
 * Ile dźwięków trybu online wolno odtworzyć w jednej klatce. Karta w tle nie
 * dostaje `requestAnimationFrame`, ale datagramy i reliable lecą dalej, więc
 * bufor dźwięków modelu rośnie przez cały czas nieaktywności.
 */
const MAX_SOUNDS_PER_FRAME = 4;

// Pętla ze stałym krokiem logiki. Limit nadrabiania chroni przed skokiem
// encji po powrocie do karty, która była w tle.
export function startLoop(step, draw) {
  let previous = performance.now();
  let debt = 0;
  function frame(now) {
    debt += now - previous;
    previous = now;
    let ticks = 0;
    while (debt >= TICK_MS && ticks < MAX_CATCHUP_TICKS) {
      step(TICK_MS);
      debt -= TICK_MS;
      ticks += 1;
    }
    if (debt > TICK_MS * MAX_CATCHUP_TICKS) debt = 0;
    draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

// --- kompozycja trybu sieciowego --------------------------------------------
// Jedyne miejsce, gdzie netcode spotyka przeglądarkę: prawdziwy WebTransport,
// sessionStorage i hash certyfikatu dev-serwera. Wszystko poniżej musi przeżyć
// start bez serwera i bez wsparcia przeglądarki — solo nie ma prawa ucierpieć.

/**
 * Hash certyfikatu self-signed z dev-serwera. Statyczny serwer bez tego pliku
 * (albo bez serwera gry w ogóle) to normalny scenariusz — wtedy łączymy się
 * bez `serverCertificateHashes`, co wystarcza przy zaufanym certyfikacie.
 */
async function loadCertHash() {
  try {
    const response = await fetch('dev-cert-hash.json', { cache: 'no-store' });
    if (!response.ok) return undefined;
    const data = await response.json();
    return Array.isArray(data?.value) ? Uint8Array.from(data.value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Fasada dla przeglądarki bez WebTransportu: maszyna ekranów pokazuje pozycję
 * MULTIPLAYER, a próba wejścia kończy się komunikatem o starej przeglądarce.
 */
function createUnavailableMultiplayer() {
  return {
    available: false,
    status: () => ({ kind: 'idle' }),
    subscribe: () => () => {},
    view: () => null,
    tick: () => {},
    leave: () => {},
  };
}

async function createMultiplayer() {
  if (!window.WebTransport) return createUnavailableMultiplayer();
  const url = new URLSearchParams(window.location.search).get('server')
    ?? `https://${window.location.hostname}:4433`;
  const certificateHash = await loadCertHash();
  const codec = createCodec();
  const session = createMultiplayerSession({
    transportFactory: () => createTransport({
      url,
      certificateHash,
      codec,
      createWebTransport: (target, options) => new window.WebTransport(target, options),
    }),
    codec,
    // Fasada przekazuje też tick i dynamic, ale rdzeń predykcji startuje z
    // samego terenu i identyfikatora czołgu — reszta przychodzi przez `start`.
    predictionFactory: ({ cells, tankId }) => createPredictionController({
      core: new PredictionCore(cells, tankId),
    }),
    stateFactory: ({ slot, prediction }) => createNetworkState({ slot, prediction }),
    sessionStore: window.sessionStorage,
  });
  return { available: true, ...session };
}

const multiplayer = await createMultiplayer();

const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;
scaleCanvas(canvas);
window.addEventListener('resize', () => scaleCanvas(canvas));

const sheet = buildSpriteSheet((w, h) => {
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  return off;
});
const renderer = createRenderer(ctx, sheet);
const hud = createHud(ctx, sheet);
const app = createApp({ storage: createStorage(), multiplayer });
const screens = createScreenRenderer(ctx, sheet);

const input = createInput(window);
input.attach();

// Kontekst audio powstaje dopiero przy pierwszym klawiszu — przeglądarki
// blokują dźwięk przed interakcją użytkownika. Bez `{ once: true }`, bo
// `unlock()` jest idempotentne i wznawia uśpiony kontekst: iOS przełącza
// `AudioContext` w stan `suspended` po przerwaniu (np. rozmowie), a pierwsze
// utworzenie kontekstu może się nie udać. Każdy kolejny klawisz jest więc
// szansą na powrót dźwięku zamiast ciszy do końca sesji.
const audio = createAudio({ createContext: () => new (window.AudioContext ?? window.webkitAudioContext)() });
window.addEventListener('keydown', () => audio.unlock());

// Awaria dźwięku ma kosztować dźwięk, a nie zatrzymać pętlę renderowania.
// Osłaniamy wszystkie wywołania warstwy audio, każde osobno, żeby jeden
// błąd nie uciszył reszty kroku:
//   - `play` świadomie rzuca przy nieznanej nazwie (literówka w `state.sounds`
//     ma wysypać test głośno, zamiast po cichu wyciszyć efekt),
//   - `toggleMute` woła `setEngine('off')`, czyli `osc.stop()`/`disconnect()`,
//   - `setEngine` woła `createOscillator()`/`start()` przy każdej zmianie stanu.
// Dwa ostatnie sięgają do Web Audio wprost, więc zamknięty `AudioContext`
// rzuci `InvalidStateError`. Błąd ląduje w konsoli i pozostaje widoczny
// przy pracy nad grą.
function safeAudio(action) {
  try {
    action();
  } catch (error) {
    console.error('audio:', error);
  }
}

startLoop(
  (dt) => {
    // `mute` czytamy przed `app.step`, bo KeyM nie jest akcją menu i nie ma z nią
    // konfliktu; `start`, `up` i `down` konsumuje wyłącznie maszyna stanów.
    if (input.consumeAction('mute')) safeAudio(() => audio.toggleMute());
    // Jedna ramka wejścia na krok: w grze online idzie do fasady sesji (a przez
    // nią datagramem na serwer i do predykcji), w solo — do lokalnego rdzenia.
    const frame = { dir: input.direction(), shoot: input.consumeAction('shoot') };
    if (app.screen === 'coop-playing') {
      multiplayer.tick(frame, performance.now());
    } else if (app.state) {
      app.state.controls.dir = frame.dir;
      app.state.controls.shoot = frame.shoot;
    }
    app.step(dt, input);
    if (app.state) {
      for (const name of app.state.sounds) safeAudio(() => audio.play(name));
      // Czyścimy po odtworzeniu — na pauzie tick nie działa i dźwięk
      // powtarzałby się w każdej klatce.
      app.state.sounds.length = 0;
      safeAudio(() => audio.setEngine(
        app.screen !== 'playing' || app.state.player.dead
          ? 'off'
          : (app.state.player.moving ? 'move' : 'idle'),
      ));
    } else if (!app.screen.startsWith('coop-')) {
      // O silniku na ekranach coop-* decyduje krok rysowania — tam żyje widok
      // fasady; tutaj zdusilibyśmy go z powrotem w każdym kroku logiki.
      safeAudio(() => audio.setEngine('off'));
    }
  },
  () => {
    const view = app.view();
    if (view.screen === 'title') {
      screens.drawTitle(view);
      return;
    }
    if (view.screen === 'cleared') {
      screens.drawCleared(view);
      return;
    }
    if (view.screen === 'multiplayer') {
      screens.drawMultiplayer(view);
      return;
    }
    if (view.screen === 'room-code') {
      screens.drawRoomCode(view);
      return;
    }
    if (view.screen === 'connecting') {
      screens.drawConnecting(view);
      return;
    }
    if (view.screen === 'lobby') {
      screens.drawLobby(view);
      return;
    }
    if (view.screen === 'reconnecting') {
      screens.drawReconnecting(view);
      return;
    }
    if (view.screen === 'peer-gone') {
      screens.drawPeerGone(view);
      return;
    }
    if (view.screen === 'multiplayer-error') {
      screens.drawMultiplayerError(view);
      return;
    }

    // Ekrany coop-* rysują się z widoku fasady sesji, reszta ze stanu solo.
    // Widok fasady wolno pobrać DOKŁADNIE raz na klatkę — zużywa dźwięki
    // i krok wygładzania korekty — więc wynik rozdajemy dalej (renderer,
    // HUD, podsumowanie planszy).
    const coop = view.screen.startsWith('coop-');
    const state = coop ? multiplayer.view() : app.state;
    // Poniżej rysujemy z tego stanu, więc musi istnieć. Solo bez stanu ma tylko
    // `title` (obsłużony wyżej); online potrafi jeszcze nie mieć stanu w oknie
    // między statusem a pierwszym Full — wtedy klatka zostaje pusta, bez
    // TypeError co klatkę.
    if (!state) return;

    if (coop) {
      // Widok jest jedynym nośnikiem dźwięków online; czyścimy po odtworzeniu
      // tak samo jak solo, żeby pauza ich nie powtarzała. Po powrocie karty
      // z tła bufor potrafi mieć zdarzenia z wielu sekund — odtwarzamy tylko
      // kilka NAJNOWSZYCH, a resztę porzucamy razem z buforem: kaskada
      // wybuchów sprzed chwili to hałas, nie informacja o bieżącej klatce.
      for (const name of state.sounds.slice(-MAX_SOUNDS_PER_FRAME)) safeAudio(() => audio.play(name));
      state.sounds.length = 0;
      // Wrogie czołgi mają `slot === null`, więc przy nieznanym własnym slocie
      // `find` łapałby pierwszego wroga i buczał jego silnikiem.
      const moving = state.localSlot == null
        ? undefined
        : state.tanks.find((tank) => tank.slot === state.localSlot)?.moving;
      safeAudio(() => audio.setEngine(
        view.screen === 'coop-playing' && moving !== undefined
          ? (moving ? 'move' : 'idle')
          : 'off',
      ));
    }

    if (view.screen === 'coop-cleared') {
      screens.drawCoopCleared(state);
      return;
    }

    const waterFrame = Math.floor(state.elapsedMs / 300) % 2;
    renderer.clear();
    // Renderer i nakładki rozgrywki liczą w układzie pola (0,0 = lewy górny róg
    // planszy), więc przesuwamy tu cały układ. `clip` przejmuje rolę dawnego
    // podwójnego malowania paska HUD: wybuch 32×32 przy krawędzi planszy nie
    // ma prawa wyjechać na ramkę.
    ctx.save();
    ctx.translate(FIELD_X, FIELD_Y);
    ctx.beginPath();
    ctx.rect(0, 0, FIELD_PX, FIELD_PX);
    ctx.clip();
    renderer.drawTerrain(state.level, waterFrame);
    renderer.drawPowerups(state.powerups, state.elapsedMs);
    renderer.drawTanks(state.tanks, state.elapsedMs);
    renderer.drawShields(state.tanks, state.elapsedMs);
    renderer.drawBullets(state.bullets);
    renderer.drawEagle(state.level, state.eagleAlive);
    renderer.drawForestOverlay(state.level);
    renderer.drawEffects(state.effects);
    if (view.screen === 'paused' || view.screen === 'coop-paused') screens.drawPause(view);
    if (view.screen === 'gameover' || view.screen === 'coop-gameover') {
      screens.drawGameOver(view, GAMEOVER_MS);
    }
    ctx.restore();

    hud.draw(state, { multiplayer: coop });
    // Kurtyna zakrywa cały ekran razem z ramką i paskiem, więc poza translacją.
    if (view.screen === 'curtain') screens.drawCurtain(view, CURTAIN_MS);
  },
);
