// Kafelki terenu i godło bazy wyekstrahowane z oryginału Battle City (NES).
//
// Źródła (wszystkie skala 1, `$REF` = katalog referencji z Task 1):
//   `sheet.png` (400x256) — blok kafli zaczyna się od x=256, siatka komórek 16x16:
//     (256,0) cegła, (256,16) stal, (256,32) woda kl. „gray", (272,32) las,
//     (288,32) lód, (304,32) orzeł, (320,32) wrak orła,
//     (256,48) i (272,48) — dwie właściwe klatki wody.
//   `maps/map01..35.png` + `map-demo.png` (208x208, samo pole gry) — te same kafle
//     w naturalnym kontekście gry.
//
// WERYFIKACJA POWTARZALNOŚCI: przeliczono wszystkie komórki 8x8 z 36 map
// (36 * 26 * 26 = 24336 komórek) — dają zaledwie 22 różne bitmapy, w tym
// DOKŁADNIE JEDNĄ cegłę, jedną stal, jeden lód, jeden las i jedną klatkę wody.
// Stąd wniosek: blok cegły 16x16 to cztery IDENTYCZNE ćwiartki 8x8, więc
// wystarczy jeden `tile-brick` (nie trzeba wariantów zależnych od parzystości
// komórki). Reszta 22 bitmap to 4 ćwiartki orła (po jednej na mapę) oraz
// 12 kafli nadgryzionej cegły, które występują wyłącznie na planszy demo.
//
// Kafle są w oryginale tłem (BG), nie sprite'ami — czarne piksele lasu i orła
// zapisujemy jako nieprzezroczyste '0', bo w grze też zasłaniają to, co pod nimi
// (las rysowany jest u nas jako warstwa maskująca czołgi).
const TILES = {
  // sheet.png (256,0) == map-demo.png (88,56) — mur ceglany, wiązanie w cegłę
  'tile-brick': [
    'dddd5ddd', 'cccc5dcc', 'cccc5dcc', '55555555',
    '5ddddddd', '5dcccccc', '5dcccccc', '55555555',
  ],
  // sheet.png (256,16) == map-demo.png (0,24) — blok stalowy
  'tile-steel': [
    '44444444', '44444445', '44333355', '44333355',
    '44333355', '44333355', '44555555', '45555555',
  ],
  // sheet.png (256,48) — klatka widoczna na zrzucie gry `hg101-nes06.png` (64,8)
  'tile-water-0': [
    'aaaaabaa', 'aaaaaaaa', 'baaaaaaa', 'abaabaaa',
    'aaababaa', 'aaaaaaaa', 'abaaaaaa', 'aabaaaba',
  ],
  // sheet.png (272,48) == map04.png (0,80) — druga klatka animacji wody.
  // Arkusz ma jeszcze trzecią wariację wody (sheet.png 256,32) z dodatkową
  // szarością #adadad — nie pojawia się na żadnej z 36 map ani na 12 zrzutach
  // pełnoekranowych, a silnik przewiduje dwie klatki, więc jej nie używamy.
  'tile-water-1': [
    'aaaaaaab', 'abaaaaaa', 'aabaaaaa', 'aaabaaba',
    'aaaaaaab', 'aaabaaaa', 'aababaaa', 'baaaaaaa',
  ],
  // sheet.png (272,32) == map-demo.png (0,144) — krzaki (trzy zielenie + czerń w rogach)
  'tile-forest': [
    '0iiijih0', 'iijhihih', 'iiiiihhh', 'jiihhjih',
    'iihjhhhj', 'ijihhhhh', 'hhhhhjhh', '0hhjhhh0',
  ],
  // sheet.png (288,32) == map17.png (112,16) — lód, ukośna kratka
  'tile-ice': [
    '54435443', '44444435', '44444354', '34443544',
    '54435443', '44354435', '43544354', '35443544',
  ],
};

// Orzeł (godło bazy): sheet.png (304,32) 16x16 — identyczny co do piksela
// z blokiem bazy na wszystkich 36 mapach, np. map-demo.png (96,192).
const EAGLE = [
  '0000000000000000',
  '5500000000000055',
  '0550005550000550',
  '55550005d5005555',
  '0555000550005550',
  '5555550550555555',
  '005d55555555d500',
  '0555d555555d5550',
  '005555d55d555500',
  '0055555555555500',
  '0005550550555000',
  '0000000550000000',
  '0000005555000000',
  '0000555555550000',
  '0000550550550000',
  '0000000000000000',
];

// Wrak bazy: sheet.png (320,32) 16x16 — zwalona szara bryła orła i opadająca
// pomarańczowa (#9c4a00) chorągiewka po lewej. Ten sam rysunek potwierdza
// `sheet-mapobjects.png` (194,19), w sekcji z bazą całą i zniszczoną.
const EAGLE_DEAD = [
  '0000000000000000',
  '0000000000000000',
  '00000c0000000000',
  '0000cc0500000000',
  '0000c05550000000',
  '000c055555000000',
  '00cc055555555000',
  '00c0555555555500',
  '0cc0555555555500',
  '0c00555555550550',
  '0c05555550050550',
  '0c00055500000500',
  '0c00000500000500',
  '0c00000000000000',
  '0c00000000000000',
  '0c00000000000000',
];

export const TERRAIN_BITMAPS = {
  ...TILES,
  eagle: EAGLE,
  'eagle-dead': EAGLE_DEAD,
};
