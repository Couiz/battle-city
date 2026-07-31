import {
  FIELD_PX, HUD_W, ENEMIES_PER_STAGE, HUD_BG_COLOR,
} from './constants.js';
import { remainingEnemies } from './enemy-ai.js';
import { stageNumber } from './game.js';

// Ikona wroga to teraz sprite 8×8 wprost z arkusza, a nie dawny rysunek 12×8,
// więc siatka idzie krok w krok co 8 px — dokładnie jak w oryginale
// (hg101-nes03.png: ikony w kolumnach x=232 i 240, wiersze co 8 px od y=16).
const ICON_W = 8;
const ICON_H = 8;
const ICON_GAP = 0;
const ICONS_PER_ROW = 2;
const ICONS_ORIGIN = { x: 8, y: 16 };

// Dół bloku ikon przy pełnym komplecie wrogów, wraz z odstępem pod ostatnim
// wierszem. Licznik żyć i numer planszy wyliczamy od tej wartości, żeby przy
// zmianie ENEMIES_PER_STAGE albo rozmiaru ikony bloki nie nasunęły się na siebie.
const ICON_ROWS = Math.ceil(ENEMIES_PER_STAGE / ICONS_PER_ROW);
const ICONS_BOTTOM = ICONS_ORIGIN.y + ICON_ROWS * (ICON_H + ICON_GAP);
const BLOCK_GAP = 24;
const LIVES_Y = ICONS_BOTTOM + BLOCK_GAP;

export function enemyIconLayout(count) {
  const total = Math.min(count, ENEMIES_PER_STAGE);
  return Array.from({ length: total }, (_, index) => ({
    x: ICONS_ORIGIN.x + (index % ICONS_PER_ROW) * (ICON_W + ICON_GAP),
    y: ICONS_ORIGIN.y + Math.floor(index / ICONS_PER_ROW) * (ICON_H + ICON_GAP),
  }));
}

export function createHud(ctx, sheet) {
  return {
    draw(state) {
      const ox = FIELD_PX;
      ctx.fillStyle = HUD_BG_COLOR;
      ctx.fillRect(ox, 0, HUD_W, FIELD_PX);

      const left = remainingEnemies(state.spawner, state.tanks);
      for (const icon of enemyIconLayout(left)) {
        sheet.draw(ctx, 'hud-enemy', ox + icon.x, icon.y);
      }

      sheet.text(ctx, '1P', ox + 8, LIVES_Y);
      sheet.draw(ctx, 'player-0-a', ox + 8, LIVES_Y + 10);
      sheet.text(ctx, String(Math.max(0, state.lives)), ox + 28, LIVES_Y + 12);

      sheet.text(ctx, 'STAGE', ox + 8, LIVES_Y + 34);
      sheet.text(ctx, String(stageNumber(state)), ox + 8, LIVES_Y + 44);
    },
  };
}
