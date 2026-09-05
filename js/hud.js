import {
  FIELD_X, FIELD_Y, FIELD_PX, GLYPH_PX, ENEMIES_PER_STAGE,
} from './constants.js';

// Pasek boczny rysuje się w układzie absolutnym ekranu (main.js woła `hud.draw`
// już po `ctx.restore()`), więc wszystkie liczby poniżej to współrzędne canvasu.
//
// Układ zdjęty piksel po pikselu z $REF/hg101-nes03.png (256×224, skala 1)
// i potwierdzony na nes02/04/05/06:
//   ikony wrogów 8×8 w kolumnach x=232 i x=240, wiersze co 8 px od y=16,
//   etykieta „I P" w (232,128), ikona czołgu gracza w (232,136), liczba żyć w (240,136),
//   flaga 16×16 w (232,176), numer planszy POD flagą, w wierszu y=192.
const SIDEBAR_X = FIELD_X + FIELD_PX + 8;   // 232
const ICON_PX = 8;
const ICONS_PER_ROW = 2;
const ICONS_Y = 16;
const LABEL_Y = 128;                        // „I P"
const LIVES_Y = LABEL_Y + ICON_PX;          // 136 — ikona czołgu i liczba żyć
const FLAG_Y = 176;
const STAGE_Y = FLAG_Y + 16;                // 192 — tuż pod flagą 16×16
const ONLINE_LABEL_Y = [120, 144];
const ONLINE_SCORE_X = [FIELD_X, FIELD_X + 112];

// Liczby w pasku są dosunięte do prawej krawędzi pola szerokiego na dwa kafle:
// „13" zaczyna się w x=232, samo „9" dopiero w x=240 (nes03 vs nes02). Ta sama
// reguła trzyma dwucyfrową liczbę żyć w pasku, zamiast wypychać ją poza ekran.
const NUMBERS_RIGHT = SIDEBAR_X + 2 * GLYPH_PX;   // 248

function numberX(text) {
  return NUMBERS_RIGHT - text.length * GLYPH_PX;
}

export function enemyIconLayout(count) {
  const total = Math.min(count, ENEMIES_PER_STAGE);
  return Array.from({ length: total }, (_, index) => ({
    x: SIDEBAR_X + (index % ICONS_PER_ROW) * ICON_PX,
    y: ICONS_Y + Math.floor(index / ICONS_PER_ROW) * ICON_PX,
  }));
}

export function createHud(ctx, sheet) {
  return {
    draw(state, { multiplayer = false } = {}) {
      // Tła nie malujemy: `renderer.clear()` pokrywa szarością cały ekran,
      // a pole gry przycina się klipem w main.js.
      for (const icon of enemyIconLayout(state.remainingEnemies)) {
        sheet.draw(ctx, 'hud-enemy', icon.x, icon.y);
      }

      if (multiplayer) {
        const stats = [...(state.stats ?? [])].sort((a, b) => a.slot - b.slot);
        for (const stat of stats) {
          if (stat.slot !== 0 && stat.slot !== 1) continue;
          const y = ONLINE_LABEL_Y[stat.slot];
          const lives = String(Math.max(0, stat.lives));
          const score = String(Math.max(0, stat.score)).slice(-6);
          sheet.text(ctx, `${stat.slot + 1}P`, SIDEBAR_X, y, { color: 'black' });
          if (lives.length === 1) {
            sheet.draw(ctx, stat.slot === 0 ? 'hud-player' : 'hud-player-green', SIDEBAR_X, y + 8);
          }
          sheet.text(ctx, lives, numberX(lives), y + 8, { color: 'black' });
          sheet.text(ctx, `${stat.slot + 1}P ${score}`, ONLINE_SCORE_X[stat.slot], 0, { color: 'black' });
        }
      } else {
        sheet.draw(ctx, 'roman-1-black', SIDEBAR_X, LABEL_Y);
        sheet.text(ctx, 'P', SIDEBAR_X + GLYPH_PX, LABEL_Y, { color: 'black' });
        sheet.draw(ctx, 'hud-player', SIDEBAR_X, LIVES_Y);
        const lives = String(Math.max(0, state.lives));
        sheet.text(ctx, lives, numberX(lives), LIVES_Y, { color: 'black' });
      }

      sheet.draw(ctx, 'hud-flag', SIDEBAR_X, FLAG_Y);
      const stage = String(state.stageNumber);
      sheet.text(ctx, stage, numberX(stage), STAGE_Y, { color: 'black' });
    },
  };
}
