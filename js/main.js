import { CANVAS_W, CANVAS_H, TICK_MS, MAX_CATCHUP_TICKS } from './constants.js';
import { buildSpriteSheet } from './sprites.js';
import { createRenderer } from './renderer.js';
import { createGameState, tick } from './game.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createAudio } from './audio.js';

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
const state = createGameState({ stageIndex: 0 });

const input = createInput(window);
input.attach();

// Kontekst audio powstaje dopiero przy pierwszym klawiszu — przeglądarki
// blokują dźwięk przed interakcją użytkownika.
const audio = createAudio({ createContext: () => new (window.AudioContext ?? window.webkitAudioContext)() });
window.addEventListener('keydown', () => audio.unlock(), { once: true });

startLoop(
  (dt) => {
    state.controls.dir = input.direction();
    state.controls.shoot = input.isShooting();
    tick(state, dt);
    if (input.consumeAction('mute')) audio.toggleMute();
    // Osłona jest celowa. `audio.play` świadomie rzuca przy nieznanej nazwie —
    // literówka w `state.sounds` ma wysypać test głośno, zamiast po cichu
    // wyciszyć efekt. W przeglądarce nie wolno jej jednak zabić klatki: awaria
    // dźwięku ma kosztować dźwięk, a nie zatrzymać pętlę renderowania. Błąd
    // ląduje w konsoli, więc pozostaje widoczny przy pracy nad grą.
    for (const name of state.sounds) {
      try {
        audio.play(name);
      } catch (error) {
        console.error('audio:', error);
      }
    }
    audio.setEngine(state.player.dead ? 'off' : (state.player.moving ? 'move' : 'idle'));
  },
  () => {
    const waterFrame = Math.floor(state.elapsedMs / 300) % 2;
    renderer.clear();
    renderer.drawTerrain(state.level, waterFrame);
    renderer.drawPowerups(state.powerups, state.elapsedMs);
    renderer.drawTanks(state.tanks);
    renderer.drawShields(state.tanks, state.elapsedMs);
    renderer.drawBullets(state.bullets);
    renderer.drawEagle(state.level, state.eagleAlive);
    renderer.drawForestOverlay(state.level);
    renderer.drawEffects(state.effects);
    hud.draw(state);
  },
);
