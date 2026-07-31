// Wymiary logiczne. Siatka 26×26 komórek po 8 px — komórka to ćwiartka
// dużego kafla 16×16, w takich jednostkach niszczona jest cegła.
export const CELL = 8;
export const GRID = 26;
export const FIELD_PX = CELL * GRID;   // 208

// Ekran to pełna widoczna klatka NES: 256×224. Pole gry nie zaczyna się w rogu —
// leży w szarej ramce przesunięte o (16, 8), a po prawej zostaje pasek HUD.
// Zdjęte piksel po pikselu z $REF/hg101-nes03.png (256×224, skala 1): czarny
// prostokąt pola zajmuje x=16..223, y=8..215.
export const CANVAS_W = 256;
export const CANVAS_H = 224;
export const FIELD_X = 16;
export const FIELD_Y = 8;

export const TANK_PX = 16;
export const BULLET_PX = 4;

// Kafel czcionki. Glify z oryginału to kafle 8×8 rysowane bez przerw — odstęp
// między literami jest już częścią bitmapy, więc szerokość napisu przy domyślnym
// `spacing = 0` to `string.length * GLYPH_PX`.
export const GLYPH_PX = 8;

// Pętla gry
export const TICK_MS = 1000 / 60;
export const MAX_CATCHUP_TICKS = 5;

// Przeliczniki wierności: stałe fizyki zapisujemy w jednostkach oryginału
// (piksele na klatkę NES, klatki NES), a silnik dalej liczy w px/ms i ms.
// 1 klatka NES = TICK_MS; różnicę 0,16% wobec NTSC (60,0988 Hz) pomijamy.
export const pxPerFrame = (px) => px * 60 / 1000; // px/klatkę → px/ms
export const frames = (n) => n * TICK_MS;         // klatki → ms

// Reguły rozgrywki
export const STAGE_COUNT = 35;
export const ENEMIES_PER_STAGE = 20;
export const MAX_ENEMIES_ON_FIELD = 4;
export const PLAYER_LIVES = 3;

export const TILE = {
  EMPTY: 0,
  BRICK: 1,
  STEEL: 2,
  WATER: 3,
  FOREST: 4,
  ICE: 5,
  EAGLE: 6,
};

export const DIR = { UP: 0, RIGHT: 1, DOWN: 2, LEFT: 3 };

export const DIR_VEC = {
  [DIR.UP]: { x: 0, y: -1 },
  [DIR.RIGHT]: { x: 1, y: 0 },
  [DIR.DOWN]: { x: 0, y: 1 },
  [DIR.LEFT]: { x: -1, y: 0 },
};

// Pozycje startowe są identyczne na każdej planszy, jak w oryginale.
export const PLAYER_SPAWN = { x: 8 * CELL, y: 24 * CELL };
export const ENEMY_SPAWNS = [
  { x: 0, y: 0 },
  { x: 12 * CELL, y: 0 },
  { x: 24 * CELL, y: 0 },
];

export const KILL_POINTS = { basic: 100, fast: 200, power: 300, armor: 400 };
export const POWERUP_POINTS = 500;
// Jak długo nad wrakiem (albo nad podniesionym bonusem) wisi biała liczba punktów.
export const SCORE_POPUP_MS = 600;

// Prędkości z disassembly oryginału (docs/nes-physics-reference.md §2-3):
// gracz rusza się w 3 z 4 klatek po 1 px, zwykli wrogowie co drugą klatkę,
// fast co klatkę — tu wyrażone jako średnie px/klatkę.
export const SPEED = {
  player: pxPerFrame(0.75),
  basic: pxPerFrame(0.5),
  fast: pxPerFrame(1),
  power: pxPerFrame(0.5),
  armor: pxPerFrame(0.5),
};
export const BULLET_SPEED = pxPerFrame(2);      // $E063: 2 px co klatkę
export const BULLET_SPEED_FAST = pxPerFrame(4); // $E051: 2×2 px co klatkę
export const ICE_SLIDE_MS = 250;
// Dociąganie osi prostopadłej do ruchu. Czołg ma 16 px, a korytarze są
// wielokrotnością 8 px, więc snap do 8 px gwarantuje wjazd w każdy korytarz.
export const SNAP_STEP = CELL;
export const TREAD_MS = 60;          // czas jednej fazy animacji gąsienic

// Przerwa między dwoma strzałami tego samego czołgu. Bez niej jedynym
// ogranicznikiem jest limit pocisków w locie, a ten nie hamuje nic, gdy pocisk
// ginie w tej samej klatce, w której powstał (strzał w ścianę tuż przed lufą) —
// trzymana spacja dawała wtedy 60 strzałów na sekundę.
export const SHOOT_COOLDOWN_MS = 250;

export const MAX_TIER = 3;
export const SHIELD_MS = frames(640);        // hełm: 10 × 64 klatki ($E9F0)
export const SPAWN_SHIELD_MS = frames(192);  // po respawnie: 3 × 64 klatki ($E3C1)
export const RESPAWN_DELAY_MS = 1000;
export const ARMOR_HITS = 4;
export const SHIELD_BLINK_MS = 80;
export const CLOCK_FREEZE_MS = frames(640);  // zegar: 10 × 64 klatki ($E9F5)
export const SHOVEL_MS = frames(1280);       // łopata: 20 × 64 klatki ($E9FB)
// Osłony bazy nie ma tu jako stałej listy komórek — wylicza ją `parseLevel`
// z nietkniętej mapy do `level.wallCells`, bo każda plansza rysuje ją po swojemu.

// Numery kolejnych wrogów na planszy, którzy upuszczają bonus (licząc od 1).
export const FLASHING_INDEXES = [4, 11, 18];
export const SPAWN_BLINK_MS = 1000;
// Interwał spawnu wrogów wg oryginału ($C39C-$C3A7): 190 − 4×etap klatek,
// od etapu 36 wzwyż jak dla etapu 35. W trybie 1P bez korekty −20 klatek za 2P.
export function spawnIntervalMs(stageNumber) {
  return frames(190 - 4 * Math.min(stageNumber, 35));
}
export const AI_TURN_MIN_MS = 500;    // minimalny czas jazdy w jednym kierunku
export const AI_TURN_MAX_MS = 2500;
export const AI_SHOOT_CHANCE = 1 / 32;  // $E174: random & $1F == 0, raz na klatkę
// Jak często AI wybiera kierunek ku aktualnemu celowi: ku graczowi, dopóki żyje,
// a ku bazie dopiero po jego śmierci (cel wyznacza `tick` w game.js).
export const AI_TARGET_BIAS = 0.6;

// Ekrany i przejścia między nimi.
export const CURTAIN_MS = 1500;
export const CLEARED_HOLD_MS = 3000;
export const GAMEOVER_MS = 3000;
export const PAUSE_BLINK_MS = 400;
