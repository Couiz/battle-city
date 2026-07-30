// Paleta w duchu NES. Indeks w bitmapach zapisywany jest w systemie 36:
// 0-9 to indeksy 0-9, 'a' to 10 itd. Kropka oznacza piksel przezroczysty.
export const PALETTE = [
  '#000000', // 0 czarny
  '#e7c25b', // 1 żółty korpus gracza
  '#a67c23', // 2 ciemny żółty
  '#ffffff', // 3 biały
  '#adadad', // 4 szary jasny
  '#6b6b6b', // 5 szary ciemny
  '#b53121', // 6 czerwony
  '#7d1f14', // 7 ciemna czerwień
  '#2c7f2c', // 8 zielony
  '#1c4f1c', // 9 ciemna zieleń
  '#3050c8', // a niebieski
  '#8fd8ff', // b błękit
  '#d8a058', // c cegła jasna
  '#8b4513', // d cegła ciemna
];

// Nazwane indeksy palety. Kod poza bitmapami nie używa surowych znaków base-36 —
// przy wymianie palety wystarczy poprawić to jedno miejsce.
export const INK = { black: '0', white: '3', gray: '4', darkGray: '5', red: '6' };
export function ink(name) { return PALETTE[parseInt(INK[name], 36)]; }
