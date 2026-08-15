import {
  CANVAS_W, CANVAS_H, FIELD_PX, FIELD_X, FIELD_Y, CELL, GRID, TILE, SHIELD_BLINK_MS,
} from './constants.js';
import { tileAt, eagleCells } from './level.js';
import { ink } from './sprites/palette.js';

const TILE_SPRITE = {
  [TILE.BRICK]: () => 'tile-brick',
  [TILE.STEEL]: () => 'tile-steel',
  [TILE.ICE]: () => 'tile-ice',
  [TILE.WATER]: (frame) => `tile-water-${frame}`,
};

export function createRenderer(ctx, sheet) {
  return {
    // Cały ekran to szara ramka oryginału, a czarne jest tylko pole gry w
    // (FIELD_X, FIELD_Y). Rysujemy absolutnie — `clear` woła się przed
    // translacją do układu pola.
    clear() {
      ctx.fillStyle = ink('darkGray');
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.fillStyle = '#000';
      ctx.fillRect(FIELD_X, FIELD_Y, FIELD_PX, FIELD_PX);
    },

    // Las rysujemy osobno, po encjach, żeby maskował czołgi.
    // waterFrame musi być 0 lub 1 (selectuje tile-water-0 lub tile-water-1).
    drawTerrain(level, waterFrame = 0) {
      for (let cy = 0; cy < GRID; cy += 1) {
        for (let cx = 0; cx < GRID; cx += 1) {
          const tile = tileAt(level, cx, cy);
          const pick = TILE_SPRITE[tile];
          if (pick) sheet.draw(ctx, pick(waterFrame), cx * CELL, cy * CELL);
        }
      }
    },

    drawEagle(level, alive) {
      const cells = eagleCells(level);
      if (!cells.length) return;
      const ox = Math.min(...cells.map((c) => c.cx)) * CELL;
      const oy = Math.min(...cells.map((c) => c.cy)) * CELL;
      sheet.draw(ctx, alive ? 'eagle' : 'eagle-dead', ox, oy);
    },

    drawTanks(tanks, elapsedMs = 0) {
      for (const tank of tanks) {
        if (tank.dead) continue;
        // Widok sieciowy dokłada `renderOffsetX/Y` — przesunięcie OBRAZU, którym
        // predykcja dojeżdża do korekty serwera. Fizyka (rect) zostaje na miejscu,
        // a solo (bez tych pól) rysuje się jak dotąd.
        const x = Math.round(tank.rect.x + (tank.renderOffsetX ?? 0));
        const y = Math.round(tank.rect.y + (tank.renderOffsetY ?? 0));
        if (tank.spawnBlinkMs > 0) {
          // W fazie pojawiania się rysujemy tylko gwiazdkę zamiast czołgu —
          // cztery klatki z arkusza po 100 ms, w kółko aż do końca odliczania.
          const frame = Math.floor(tank.spawnBlinkMs / 100) % 4;
          sheet.draw(ctx, `star-${frame}`, x, y);
          continue;
        }
        const frame = tank.treadPhase === 0 ? 'a' : 'b';
        let name;
        if (tank.side === 'player') {
          // Slot 1 (gracz 2 w co-opie) jeździ zielonym czołgiem, jak w oryginale.
          const prefix = tank.slot === 1 ? 'player-green' : 'player';
          name = `${prefix}-${tank.tier ?? 0}-${frame}`;
        } else if (tank.flashing && Math.floor(elapsedMs / 150) % 2 === 1) {
          // Wróg z bonusem miga czerwienią, jak w oryginale.
          name = `enemy-${tank.kind}-flash-${frame}`;
        } else if (tank.kind === 'armor') {
          // Pancerny pokazuje pozostałą wytrzymałość barwą, nie przezroczystością.
          name = `enemy-armor-${tank.armorHits}-${frame}`;
        } else {
          name = `enemy-${tank.kind}-${frame}`;
        }
        sheet.draw(ctx, name, x, y, tank.dir);
      }
    },

    drawBullets(bullets) {
      for (const bullet of bullets) {
        if (bullet.dead) continue;
        sheet.draw(ctx, 'bullet', Math.round(bullet.rect.x), Math.round(bullet.rect.y), bullet.dir);
      }
    },

    drawPowerups(powerups, elapsedMs) {
      for (const powerup of powerups) {
        if (powerup.taken) continue;
        // Bonus miga, żeby był widoczny na tle cegieł. Migotanie zaczyna się od
        // fazy widocznej, więc świeżo upuszczony bonus nie znika na starcie.
        if (Math.floor(elapsedMs / 200) % 2 !== 0) continue;
        sheet.draw(ctx, `powerup-${powerup.kind}`,
          Math.round(powerup.rect.x), Math.round(powerup.rect.y));
      }
    },

    drawEffects(effects) {
      for (const effect of effects) {
        if (effect.kind === 'score') {
          // Punkty nie mają klatek — przez całe okno wisi ta sama liczba.
          sheet.draw(ctx, `points-${effect.value}`,
            Math.round(effect.x), Math.round(effect.y));
          continue;
        }
        const total = effect.kind === 'bigboom' ? 400 : 150;
        const frames = effect.kind === 'bigboom' ? 2 : 3;
        const index = Math.min(frames - 1, Math.floor((1 - effect.msLeft / total) * frames));
        const name = effect.kind === 'bigboom' ? `bigboom-${index}` : `boom-${index}`;
        sheet.draw(ctx, name, Math.round(effect.x), Math.round(effect.y));
      }
    },

    drawShields(tanks, elapsedMs) {
      for (const tank of tanks) {
        if (tank.dead || tank.shieldMs <= 0) continue;
        const frame = Math.floor(elapsedMs / SHIELD_BLINK_MS) % 2;
        // Te same współrzędne co czołg w drawTanks — inaczej tarcza rozjechałaby
        // się z czołgiem podczas wygładzania korekty predykcji.
        sheet.draw(ctx, `shield-${frame}`,
          Math.round(tank.rect.x + (tank.renderOffsetX ?? 0)),
          Math.round(tank.rect.y + (tank.renderOffsetY ?? 0)));
      }
    },

    drawForestOverlay(level) {
      for (let cy = 0; cy < GRID; cy += 1) {
        for (let cx = 0; cx < GRID; cx += 1) {
          if (tileAt(level, cx, cy) === TILE.FOREST) {
            sheet.draw(ctx, 'tile-forest', cx * CELL, cy * CELL);
          }
        }
      }
    },
  };
}
