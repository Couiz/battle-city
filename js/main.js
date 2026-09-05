import {
  CANVAS_W, CANVAS_H, FIELD_X, FIELD_Y, FIELD_PX,
  CURTAIN_MS, GAMEOVER_MS,
} from './constants.js';
import { buildSpriteSheet } from './sprites.js';
import { createRenderer } from './renderer.js';
import { createApp, createScreenRenderer } from './screens.js';
import { createStorage } from './storage.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createAudio } from './audio.js';
import { initCore } from './core.js';
import { startLoop, stepClient } from './client-runtime.js';
import { createBrowserMultiplayer, safeSessionStore } from './multiplayer.js';

export { startLoop } from './client-runtime.js';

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
const WebTransportConstructor = window.WebTransport;
const multiplayer = createBrowserMultiplayer({
  pageHref: window.location.href,
  createWebTransport: typeof WebTransportConstructor === 'function'
    ? (url, options) => new WebTransportConstructor(url, options)
    : null,
  sessionStore: safeSessionStore(window),
  loadHash: async url => {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  },
});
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
  (dt, now) => stepClient({ app, input, multiplayer, audio, safeAudio }, dt, now),
  (now) => {
    multiplayer.advanceRender(now);
    const view = app.view(now);
    if (view.screen === 'title') {
      screens.drawTitle(view);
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
    if (view.screen === 'coop-cleared') {
      screens.drawCoopCleared(view);
      return;
    }
    if (view.screen === 'cleared') {
      screens.drawCleared(view);
      return;
    }
    const multiplayerScreen = view.screen.startsWith('coop-');
    const state = view.screen.startsWith('coop-') ? view.coop : app.state;
    // StageStart zeruje świat przed kolejnym Full. Przejściowa klatka nie może
    // wejść do renderera terenu z level=null.
    if (!state?.level) return;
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

    hud.draw(state, { multiplayer: multiplayerScreen });
    // Kurtyna zakrywa cały ekran razem z ramką i paskiem, więc poza translacją.
    if (view.screen === 'curtain') screens.drawCurtain(view, CURTAIN_MS);
  },
);
