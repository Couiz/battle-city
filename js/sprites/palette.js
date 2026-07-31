// Paleta NES odczytana z referencji Battle City (Famicom/NES).
// Indeks w bitmapach zapisywany jest w systemie 36: 0-9 to indeksy 0-9, 'a' to 10 itd.
// Kropka oznacza piksel przezroczysty.
//
// Źródło kolorów: `$REF/sheet.png` (arkusz "General Sprites", 400x256, skala 1) —
// histogramy regionów zdjęte skryptem `$REF/dump-colors.mjs`.
// Kolory ramki/HUD potwierdzone na pełnoekranowych zrzutach `$REF/hg101-nes*.png` (256x224).
//
// ROZJAZD KONWERSJI NTSC: oba źródła zawierają ten sam ZESTAW barw NES, ale w nieco
// innej konwersji sygnału na RGB, np. szarość ramki #636363 (sheet) vs #666666 (hg101),
// cegła #9c4a00 vs #994f00, biel #ffffff vs #fefefe, zieleń lasu #8cd600 vs #89d900.
// Zgodnie z ustaleniem zadania wybrano zawsze wariant ze spritesheetu (`sheet.png`).
// Z tego samego powodu odrzucono kolory z `title.png` (emulator o mocno nasyconej
// palecie: #e05000 zamiast czerwieni #b53121) oraz ze `score-tally-frame.png`
// (klatka wideo h264 — służy wyłącznie za referencję układu ekranu, nie kolorów).
//
// Odrzucono też #f15b3e (łososiowa kratka przy prawej krawędzi arkusza, x>=368) —
// to dekoracyjna ramka ripa, a nie barwa występująca w grze (brak jej na zrzutach hg101).
// Barwy różniące się o 1 na kanale (#000001 tła arkusza, #fffffe iskier) scalono
// odpowiednio z czernią i bielą — to ta sama barwa NES.
export const PALETTE = [
  // --- indeksy 0-13: role zachowane ze starej palety, hexy podmienione na referencyjne ---
  '#000000', // 0 czerń — tło planszy (sheet.png, pełne kafle x=288..336 y=48)
  '#e79c21', // 1 pomarańcz/żółć — korpus czołgu gracza 1 (sheet 0,0,128x128); też liczby HI-SCORE
  '#6b6b00', // 2 oliwka — cień czołgu gracza 1 (sheet 0,0,128x128)
  '#ffffff', // 3 biel — czołg wroga, stal, lód, iskry, teksty (sheet 128,0 i 256,16)
  '#adadad', // 4 szary jasny — korpus czołgu wroga, stal, lód (sheet 128,0 / 256,16 / 288,32)
  '#636363', // 5 szary ciemny — ramka i HUD ekranu, zaprawa cegły, orzeł
  //         (sheet 256,0 / 304,32; w hg101-nes03 margines 0,0,16x224 to #666666 — inna konwersja)
  '#b53121', // 6 czerwień — czołg z bonusem, teksty PAUSE/GAME OVER (sheet 128,128 / 256,176)
  '#5a007b', // 7 fiolet — cień czerwieni: czołg z bonusem i duża eksplozja (sheet 128,128 / 256,128)
  '#008c31', // 8 zieleń — korpus czołgu gracza 2 (sheet 0,128,128x128)
  '#005200', // 9 ciemna zieleń — cień czołgu gracza 2 (sheet 0,128,128x128)
  '#4242ff', // a niebieski — woda (sheet 256,32,16x16)
  '#b5efef', // b błękit — refleks na wodzie (sheet 256,32,16x16)
  '#9c4a00', // c cegła jasna — mur ceglany, trójkąt flagi w HUD (sheet 256,0 / 368,168)
  '#6b0800', // d cegła ciemna — cień muru, dziób orła (sheet 256,0 / 304,32)
  // --- indeksy 14-19: kolory dodane w Task 3, nieobecne w starej palecie ---
  '#e7e794', // e jasna żółć — rozjaśnienie czołgu gracza 1 (sheet 0,0,128x128)
  '#b5f7ce', // f jasna mięta — rozjaśnienie czołgu gracza 2 (sheet 0,128,128x128)
  '#00424a', // g ciemny turkus — cień czołgu wroga i ramki ikon bonusów (sheet 128,0 / 256,112)
  '#8cd600', // h zieleń lasu jasna — krzaki (sheet 272,32,16x16)
  '#005208', // i zieleń lasu średnia — krzaki (sheet 272,32,16x16)
  '#084a00', // j zieleń lasu ciemna — krzaki (sheet 272,32,16x16)
];

// Nazwane indeksy palety. Kod poza bitmapami nie używa surowych znaków base-36 —
// przy wymianie palety wystarczy poprawić to jedno miejsce.
// Czcionka HUD/ekranów korzysta z: white (STAGE, cyfry), red (PAUSE, GAME OVER, I-PLAYER),
// orange (liczby punktów i HI-SCORE), black (napisy na szarym pasku HUD).
export const INK = {
  black: '0',
  white: '3',
  gray: '4',
  darkGray: '5',
  red: '6',
  orange: '1',
};
export function ink(name) { return PALETTE[parseInt(INK[name], 36)]; }
