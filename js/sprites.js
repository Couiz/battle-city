import { GLYPH_PX } from './constants.js';
import { PALETTE } from './sprites/palette.js';
import { FONT_BITMAPS } from './sprites/font.js';
import { TANK_DIRECTIONAL } from './sprites/tanks.js';
import { TERRAIN_BITMAPS } from './sprites/terrain.js';
import { EFFECT_BITMAPS, BULLET_DIRECTIONAL } from './sprites/effects.js';
import { POWERUP_BITMAPS } from './sprites/powerups.js';
import { TITLE_BITMAPS } from './sprites/title.js';

export { PALETTE };

export function bitmapSize(bitmap) {
  return { w: bitmap[0].length, h: bitmap.length };
}

// Obrót o wielokrotność 90° zgodnie z ruchem wskazówek zegara.
export function rotateBitmap(bitmap, quarterTurns) {
  let result = bitmap;
  const turns = ((quarterTurns % 4) + 4) % 4;
  for (let i = 0; i < turns; i += 1) {
    const { w, h } = bitmapSize(result);
    const next = [];
    for (let x = 0; x < w; x += 1) {
      let row = '';
      for (let y = h - 1; y >= 0; y -= 1) row += result[y][x];
      next.push(row);
    }
    result = next;
  }
  return result;
}

export function drawBitmap(ctx, bitmap, ox, oy) {
  bitmap.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      const char = row[x];
      if (char === '.') continue;
      ctx.fillStyle = PALETTE[parseInt(char, 36)];
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  });
}

export const BITMAPS = {
  ...TERRAIN_BITMAPS,
  ...EFFECT_BITMAPS,
  ...POWERUP_BITMAPS,
  ...FONT_BITMAPS,
  ...TITLE_BITMAPS,
};

// Bitmapy, których nie obracamy. Cała reszta arkusza to kwadraty 8/16/32 px, więc
// cztery obroty kosztują tyle co nic — ale logo tytułowe ma 188×68 i jego obroty
// dołożyłyby 512 px szerokości arkusza i podniosły jego wysokość z 68 do 188 px,
// czyli trzykrotnie więcej pikseli do narysowania przy starcie. Logo stoi na
// ekranie tytułowym w jednej pozycji i nigdy nie jest obracane.
export const UNROTATED = new Set(Object.keys(TITLE_BITMAPS));

// Sprite'y, dla których cztery kierunki to osobne rysunki z arkusza, a nie obroty
// jednej klatki: nazwa → [góra, prawo, dół, lewo] (indeks = DIR / quarterTurns).
export const DIRECTIONAL = { ...TANK_DIRECTIONAL, ...BULLET_DIRECTIONAL };

// Renderuje wszystkie bitmapy (w czterech obrotach) na jeden offscreen canvas,
// żeby w pętli gry rysować gotowe piksele zamiast pojedynczych fillRect.
export function buildSpriteSheet(createCanvas) {
  const frames = new Map();
  let x = 0;
  let height = 0;
  const layout = [];
  for (const [name, bitmap] of Object.entries(BITMAPS)) {
    const turnCount = UNROTATED.has(name) ? 1 : 4;
    for (let turns = 0; turns < turnCount; turns += 1) {
      const rotated = rotateBitmap(bitmap, turns);
      const { w, h } = bitmapSize(rotated);
      layout.push({ key: `${name}#${turns}`, bitmap: rotated, x, w, h });
      frames.set(`${name}#${turns}`, { x, y: 0, w, h });
      x += w;
      height = Math.max(height, h);
    }
  }
  for (const [name, variants] of Object.entries(DIRECTIONAL)) {
    for (let turns = 0; turns < 4; turns += 1) {
      const bitmap = variants[turns];
      const { w, h } = bitmapSize(bitmap);
      layout.push({ key: `${name}#${turns}`, bitmap, x, w, h });
      frames.set(`${name}#${turns}`, { x, y: 0, w, h });
      x += w;
      height = Math.max(height, h);
    }
  }
  const canvas = createCanvas(x, height);
  const ctx = canvas.getContext('2d');
  for (const entry of layout) drawBitmap(ctx, entry.bitmap, entry.x, 0);
  return {
    canvas,
    frames,
    draw(target, name, dx, dy, quarterTurns = 0) {
      const frame = frames.get(`${name}#${((quarterTurns % 4) + 4) % 4}`);
      if (!frame) throw new Error(`nieznany sprite: ${name}`);
      target.drawImage(canvas, frame.x, frame.y, frame.w, frame.h, dx, dy, frame.w, frame.h);
    },
    // Kursor idzie co GLYPH_PX (+ opcjonalny odstęp), bo w oryginale glify to
    // sąsiadujące kafle 8×8 — odstęp jest już wbudowany w bitmapę znaku.
    text(target, string, dx, dy, { spacing = 0, color = 'white' } = {}) {
      let cursor = dx;
      for (const char of string.toUpperCase()) {
        if (char !== ' ') this.draw(target, `glyph-${color}-${char}`, cursor, dy);
        cursor += GLYPH_PX + spacing;
      }
    },
  };
}
