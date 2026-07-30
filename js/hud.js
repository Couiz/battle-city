import { FIELD_PX, HUD_W, ENEMIES_PER_STAGE } from './constants.js';
import { remainingEnemies } from './enemy-ai.js';
import { stageNumber } from './game.js';

const ICON_W = 12;
const ICON_H = 8;
const ICON_GAP = 2;
const ICONS_PER_ROW = 2;
const ICONS_ORIGIN = { x: 8, y: 16 };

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
      ctx.fillStyle = '#6b6b6b';
      ctx.fillRect(ox, 0, HUD_W, FIELD_PX);

      const left = remainingEnemies(state.spawner, state.tanks);
      for (const icon of enemyIconLayout(left)) {
        sheet.draw(ctx, 'hud-enemy', ox + icon.x, icon.y);
      }

      const bottom = 140;
      sheet.text(ctx, 'IP', ox + 8, bottom);
      sheet.draw(ctx, 'player-0-a', ox + 8, bottom + 10);
      sheet.text(ctx, String(Math.max(0, state.lives)), ox + 28, bottom + 12);

      sheet.text(ctx, 'STAGE', ox + 8, bottom + 34);
      sheet.text(ctx, String(stageNumber(state)), ox + 8, bottom + 44);
    },
  };
}
