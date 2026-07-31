import { INK } from './palette.js';

// Czcionka HUD/ekranów Battle City (NES): glify 8×8, rysunek zajmuje 7 górnych
// wierszy, ósmy jest pusty (odstęp międzywierszowy w siatce kafli NES).
// Kreski mają grubość 2 px; kolumna 0 zawsze pusta, żeby sąsiednie kafle się nie zlewały.
//
// EKSTRAKCJA — wzory odczytane piksel po pikselu z referencji, nie projektowane.
// Cztery niezależne źródła (dwie różne konwersje NTSC→RGB + rip arkusza) dają
// dla wspólnych znaków IDENTYCZNE bitmapy, co potwierdza poprawność siatki 8×8:
//   $REF/sheet.png            — blok czcionki w prawym dolnym rogu arkusza:
//                               czerwone „PAUSE/GAME/OVER" w (288,176/184/192),
//                               czarne na szarym pasku „STAGE/01234/56789" w (328,176/184/192)
//   $REF/title.png            — ekran tytułowy FC: (16,24) „I-  00 HI- 20000",
//                               (88,136) „1 PLAYER", (88,152) „2 PLAYERS",
//                               (88,168) „CONSTRUCTION", (32,200) „© 1980 1985 NAMCO LTD.",
//                               (48,216) „ALL RIGHTS RESERVED"
//   $REF/hg101-easteregg.png  — ekran easter-egga: (64,56) „THIS PROGRAM WAS",
//                               (64,72) „WRITTEN BY", (64,88) „OPEN-REACH",
//                               (64,104) „WHO LOVES NORIKO"
// Tak zdjęto 32 z 37 znaków: A-E, G-I, K-P, R-W, Y, 0-9 oraz '-'.
//
// UWAGA, „ósemka": kształt cyfry 8 jest w oryginale wyraźnie zniekształcony
// (przekrzywiona, niesymetryczna). Nie jest to błąd odczytu — potwierdzają go
// trzy niezależne źródła (arkusz oraz „1980" i „1985" na ekranie tytułowym).
// TCRF podaje, że część kafli czcionki w CHR nadpisano innymi danymi i „niektóre
// cyfry wyświetlają się niepoprawnie". Wierne odwzorowanie = zachowujemy ten kształt.
//
// ZŁOŻONE (5 znaków): F, J, Q, X, Z nie występują w ŻADNYM napisie oryginału
// (gra nigdy ich nie renderuje), więc nie ma ich w żadnej dostępnej referencji.
// Ułożono je wyłącznie z fragmentów kresek wyekstrahowanych glifów, żeby trzymały
// tę samą metrykę i grubość:
//   F ← E bez dolnej belki
//   J ← pionowa kreska z T + dolny haczyk zbudowany jak dolna pętla S
//   Q ← O + wewnętrzny ukośnik z M + ogonek w prawym dolnym rogu
//   X ← ukośniki z A ('..##.##.', '...###..') odbite względem środka
//   Z ← górna/dolna belka z 7 i 2 + przekątna z 7
// Z tej piątki gra faktycznie wyświetla tylko X (ekran punktacji: „PTS n X 100").
const GLYPHS = {
  A: ['...###..', '..##.##.', '.##...##', '.##...##', '.#######', '.##...##', '.##...##', '........'],
  B: ['.######.', '.##...##', '.##...##', '.######.', '.##...##', '.##...##', '.######.', '........'],
  C: ['...####.', '..##..##', '.##.....', '.##.....', '.##.....', '..##..##', '...####.', '........'],
  D: ['.#####..', '.##..##.', '.##...##', '.##...##', '.##...##', '.##..##.', '.#####..', '........'],
  E: ['..######', '..##....', '..##....', '..#####.', '..##....', '..##....', '..######', '........'],
  F: ['..######', '..##....', '..##....', '..#####.', '..##....', '..##....', '..##....', '........'],
  G: ['...#####', '..##....', '.##.....', '.##..###', '.##...##', '..##..##', '...#####', '........'],
  H: ['.##...##', '.##...##', '.##...##', '.#######', '.##...##', '.##...##', '.##...##', '........'],
  I: ['..######', '....##..', '....##..', '....##..', '....##..', '....##..', '..######', '........'],
  J: ['....####', '.....##.', '.....##.', '.....##.', '.....##.', '.##..##.', '..####..', '........'],
  K: ['.##...##', '.##..##.', '.##.##..', '.####...', '.#####..', '.##.###.', '.##..###', '........'],
  L: ['..##....', '..##....', '..##....', '..##....', '..##....', '..##....', '..######', '........'],
  M: ['.##...##', '.###.###', '.#######', '.#######', '.##.#.##', '.##...##', '.##...##', '........'],
  N: ['.##...##', '.###..##', '.####.##', '.#######', '.##.####', '.##..###', '.##...##', '........'],
  O: ['..#####.', '.##...##', '.##...##', '.##...##', '.##...##', '.##...##', '..#####.', '........'],
  P: ['.######.', '.##...##', '.##...##', '.##...##', '.######.', '.##.....', '.##.....', '........'],
  Q: ['..#####.', '.##...##', '.##...##', '.##...##', '.##.#.##', '..#####.', '.....###', '........'],
  R: ['.######.', '.##...##', '.##...##', '.##..###', '.#####..', '.##.###.', '.##..###', '........'],
  S: ['..####..', '.##..##.', '.##.....', '..#####.', '......##', '.##...##', '..#####.', '........'],
  T: ['..######', '....##..', '....##..', '....##..', '....##..', '....##..', '....##..', '........'],
  U: ['.##...##', '.##...##', '.##...##', '.##...##', '.##...##', '.##...##', '..#####.', '........'],
  V: ['.##...##', '.##...##', '.##...##', '.###.###', '..#####.', '...###..', '....#...', '........'],
  W: ['.##...##', '.##...##', '.##.#.##', '.#######', '.#######', '.###.###', '.##...##', '........'],
  X: ['.##...##', '.##...##', '..##.##.', '...###..', '..##.##.', '.##...##', '.##...##', '........'],
  Y: ['..##..##', '..##..##', '..##..##', '...####.', '....##..', '....##..', '....##..', '........'],
  Z: ['.#######', '.....##.', '....##..', '...##...', '..##....', '.##.....', '.#######', '........'],
  0: ['...###..', '..#..##.', '.##...##', '.##...##', '.##...##', '..##..#.', '...###..', '........'],
  1: ['....##..', '...###..', '....##..', '....##..', '....##..', '....##..', '..######', '........'],
  2: ['..#####.', '.##...##', '.....###', '...####.', '..####..', '.###....', '.#######', '........'],
  3: ['..######', '.....##.', '....##..', '...####.', '......##', '.##...##', '..#####.', '........'],
  4: ['....###.', '...####.', '..##.##.', '.##..##.', '.#######', '.....##.', '.....##.', '........'],
  5: ['.######.', '.##.....', '.######.', '......##', '......##', '.##...##', '..#####.', '........'],
  6: ['...###..', '..##....', '.##.....', '.######.', '.##...##', '.##...##', '..#####.', '........'],
  7: ['.#######', '.##...##', '.....##.', '....##..', '...##...', '...##...', '...##...', '........'],
  8: ['..####..', '.##...#.', '.###..#.', '..####..', '.#..####', '.#....##', '..#####.', '........'],
  9: ['..#####.', '.##...##', '.##...##', '..######', '......##', '.....##.', '..####..', '........'],
  '-': ['........', '........', '........', '.######.', '.######.', '........', '........', '........'],
};

// Rzymska jedynka: WŁASNY kafel oryginału, nie litera „I" z czcionki — ta ma belki
// szerokie na 6 px i inaczej ustawiony trzon (porównaj GLYPHS.I wyżej). Oznacza gracza
// nr 1 w trzech miejscach, w trzech różnych barwach: „I P" na szarym pasku HUD
// (czarna, $REF/hg101-nes03.png, kafel (232,128) — identyczna w nes02/04/05/06),
// „I- 00" na ekranie tytułowym (biała, $REF/hg101-nes01.png, kafel (16,16)) oraz
// „I-PLAYER" na podsumowaniu planszy (czerwona, $REF/score-tally-frame.png).
// Nie jest znakiem, który da się wpisać w `sheet.text` — rysuje się przez `sheet.draw`.
const ROMAN_1 = [
  '..####..',
  '...##...',
  '...##...',
  '...##...',
  '...##...',
  '...##...',
  '..####..',
  '........',
];

// Warianty barwne: w oryginale ten sam kafel czcionki dostaje inną paletę.
// biel — STAGE i cyfry na czarnym tle; czerń — napisy na szarym pasku HUD;
// czerwień — PAUSE i GAME OVER; pomarańcz — punktacja i HI-SCORE.
const COLORS = {
  white: INK.white, black: INK.black, red: INK.red, orange: INK.orange,
};

const paint = (rows, inkChar) => rows.map((row) => row.replaceAll('#', inkChar));

export const FONT_BITMAPS = Object.fromEntries(
  Object.entries(COLORS).flatMap(([color, inkChar]) => [
    ...Object.entries(GLYPHS)
      .map(([char, rows]) => [`glyph-${color}-${char}`, paint(rows, inkChar)]),
    [`roman-1-${color}`, paint(ROMAN_1, inkChar)],
  ]),
);
