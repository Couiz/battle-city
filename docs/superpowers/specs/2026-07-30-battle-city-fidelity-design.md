# Wierne odwzorowanie grafiki i map Battle City (NES, 1985)

Data: 2026-07-30
Status: zatwierdzony w rozmowie, czeka na recenzję pliku

## Cel

Doprowadzić grafikę i mapy gry do pikselowej zgodności z oryginalnym Battle City
(Namco, NES 1985). Wzorcem jest kanoniczny oryginał, nie piracki wariant Tank 1990.
Zakres obejmuje: sprite'y i kafelki, wszystkie 35 map, HUD i układ ekranu, ekrany
(tytułowy, kurtyna, punktacja, GAME OVER) oraz bitmapową czcionkę.

## Zasady nadrzędne

- **Zero binariów w repo** — bez zmian. Cała grafika pozostaje tekstowymi bitmapami
  w kodzie (wiersze znaków base-36, `.` = przezroczystość). Referencyjne obrazy
  z internetu służą wyłącznie jako punkt odniesienia i nie trafiają do repozytorium.
- **Mechanika gry nietknięta.** Zmieniają się dane (bitmapy, mapy, paleta) i warstwa
  rysowania (offsety, HUD, ekrany). Kolizje, AI, sterowanie i reguły pozostają.
- **Weryfikacja piksel w piksel z testami.** Dane graficzne utrwalone testami
  (sumy kontrolne, dokładne hexy palety), nie tylko porównaniem na oko.

## Architektura i pipeline referencji

Runtime bez zmian: moduły ES, zero zależności, rysowanie programowe.

Pipeline pozyskania danych działa **poza repo, w scratchpadzie sesji**:

1. Pobranie referencji: spritesheet NES Battle City (np. The Spriters Resource),
   obrazy wszystkich 35 map (np. StrategyWiki), zrzuty z filmików YouTube do
   weryfikacji ekranów.
2. Jednorazowe skrypty: wykrycie skali obrazka, kwantyzacja RGB → indeks palety NES,
   generacja tekstowych bitmap i 26-znakowych wierszy map w formacie już używanym
   przez projekt.
3. Weryfikacja wzrokowa na podglądzie HTML „referencja obok naszego renderu".
4. Do repo trafiają wyłącznie dane tekstowe i testy. Skrypty ekstrakcji są
   jednorazowym rusztowaniem i nie są commitowane.
5. Rozbieżności i miejsca niepewne (artefakty kompresji, skalowanie) rozstrzygane
   na zrzutach z nagrań YouTube.

## Paleta

Obecna 14-kolorowa paleta zostaje zastąpiona dokładnymi kolorami kanonicznej palety
NES (NTSC) w podzbiorze używanym przez Battle City — m.in. złoto czołgu gracza,
srebrnoszary wrogów, czerwień migającego czołgu bonusowego, kolory cegły, stali,
wody, lasu, lodu, szarość ramki. Paleta może przekroczyć 14 pozycji; format base-36
mieści 36 kolorów, więc format bitmap się nie zmienia. Docelowe wartości hex zostaną
ustalone podczas ekstrakcji i utrwalone testem.

## Sprite'y i kafelki

Wszystkie z oryginału, 16×16 px o ile nie zaznaczono inaczej:

- **Czołg gracza:** 4 poziomy ulepszeń × 4 kierunki × 2 klatki gąsienic.
  W oryginale kierunki to osobne rysunki, nie obroty — `rotateBitmap` przestaje być
  używany dla czołgów; każda klatka wchodzi do kodu wprost z arkusza.
- **Wrogowie:** 4 typy × 4 kierunki × 2 klatki. Pancerny ma warianty kolorystyczne
  zależne od pozostałych trafień. Czołg bonusowy miga na czerwono — ta sama bitmapa
  z drugim zestawem kolorów (mechanizm drugiej palety, jak na NES).
- **Kafelki 8×8:** cegła, stal, woda (2 klatki animacji), las, lód.
- **Pozostałe:** orzeł (żywy i zniszczony), 6 bonusów, pociski (4 kierunki),
  eksplozja mała (3 klatki 16×16), eksplozja duża (2 klatki 32×32), gwiazdka
  spawnu (4 klatki), tarcza (2 klatki), wyskakujące punkty (100–500).

## Mapy

Wszystkie 35 układów w `js/levels-data.js` zostaje zastąpionych danymi
wyekstrahowanymi z referencji, łącznie z półkaflami (ćwiartki cegły/stali).
Obecny format (znak = komórka 8×8, siatka 26×26) w pełni pokrywa granulację
oryginału i pozostaje bez zmian. Pozycja orła i kształt osłony bazy wynikają
z map — `parseLevel` działa bez zmian.

## Układ ekranu i HUD

- Canvas: z 272×208 na oryginalne **256×224**. Pole gry 208×208 bez zmian,
  z oryginalnym przesunięciem (16 px od lewej, 8 px od góry) i szarą ramką.
  Zmieniają się `CANVAS_W/H`, `HUD_W` i offsety w `renderer.js`; współrzędne
  logiki pozostają w układzie pola — zmienia się tylko translacja przy rysowaniu.
- HUD (prawy pasek, przepisany `hud.js`): dwie kolumny ikonek pozostałych wrogów
  (do 20), symbol gracza „IP" z liczbą żyć, flaga z numerem planszy.

## Czcionka i ekrany

- Bitmapowa czcionka 8×8 z oryginału (cyfry, A–Z, znaki używane przez grę)
  w `sprites.js`. Cały tekst gry przechodzi z `ctx.fillText` na tę czcionkę.
- Ekran tytułowy: logo BATTLE CITY z ceglaną fakturą (bitmapa), układ napisów
  i kursor-czołg jak w oryginale.
- Kurtyna „STAGE N" na szarym tle, ekran punktacji po planszy (rozbicie na typy
  wrogów z ikonami i zliczaniem), czerwony napis GAME OVER.
- Rozszerzenia spoza oryginału (wybór planszy 1–35, rekord, pauza, wyciszenie M)
  zostają i są rysowane tą samą czcionką.

## Testy

- Dokładne hexy palety.
- Sumy kontrolne wszystkich bitmap sprite'ów i wszystkich 35 map względem
  zweryfikowanych danych referencyjnych.
- Wymiary sprite'ów (16×16, kafelki 8×8, eksplozja duża 32×32 itd.).
- Geometria ekranu (256×224, offsety pola gry).
- Istniejące testy struktury map (szczelność osłony bazy, przejezdność) muszą
  przejść na nowych danych.

## Ryzyka i mitygacje

- **Jakość referencji** (przeskalowane obrazy, artefakty JPEG): wykrywanie skali
  w skrypcie ekstrakcji, kwantyzacja do palety, krzyżowa weryfikacja na YT.
- **Niejednoznaczność palety NES** (różne konwersje NTSC→RGB): wybieramy jeden
  powszechnie używany wariant palety i dokumentujemy go w kodzie przy definicji.
- **Regresje testów rozgrywki po zmianie map:** uruchomienie pełnego zestawu
  testów po podmianie danych; rozbieżności rozstrzygane na korzyść oryginału,
  chyba że łamią przejezdność (wtedy odnotowujemy odstępstwo w kodzie).

## Poza zakresem

- Zmiany mechaniki, AI, dźwięku, sterowania.
- Tryb dwóch graczy, bonusy i tryby z pirackich wariantów.
- Konstruktor plansz z oryginału.
