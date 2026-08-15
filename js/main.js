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
const app = createApp({ storage: createStorage() });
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
    if (app.state) {
      app.state.controls.dir = input.direction();
      app.state.controls.shoot = input.consumeAction('shoot');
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
    } else {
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
    // Poniżej rysujemy pole gry, więc stan musi istnieć. Dziś jedynym ekranem
    // bez stanu jest `title`, obsłużony wyżej — ta osłona pilnuje, żeby kolejny
    // taki ekran skończył się pustą klatką, a nie TypeError co klatkę.
    if (!app.state) return;

    const state = app.state;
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
    if (view.screen === 'paused') screens.drawPause(view);
    if (view.screen === 'gameover') screens.drawGameOver(view, GAMEOVER_MS);
    ctx.restore();

    hud.draw(state);
    // Kurtyna zakrywa cały ekran razem z ramką i paskiem, więc poza translacją.
    if (view.screen === 'curtain') screens.drawCurtain(view, CURTAIN_MS);
  },
);
