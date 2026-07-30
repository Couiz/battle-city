import { CANVAS_W, CANVAS_H, TICK_MS, MAX_CATCHUP_TICKS } from './constants.js';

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
scaleCanvas(canvas);
window.addEventListener('resize', () => scaleCanvas(canvas));

// Tymczasowy rysunek — zastąpiony rendererem w zadaniu 5.
ctx.fillStyle = '#000';
ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
ctx.fillStyle = '#e7c25b';
ctx.fillRect(4, 4, 8, 8);
