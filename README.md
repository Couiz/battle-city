# Tank 1990

Reimplementacja klasycznej gry Tank 1990 (Battle City, NES 1985) działająca w przeglądarce.
Zero zależności i zero kroku budowania: czysty JavaScript w modułach ES, cała grafika rysowana
programowo z bitmap zapisanych w kodzie, wszystkie dźwięki syntezowane przez Web Audio.
W repozytorium nie ma ani jednego pliku binarnego.

## Uruchomienie

Wystaw katalog projektu dowolnym serwerem statycznym, na przykład wbudowanym w Pythona:

```bash
python3 -m http.server 8000
# potem otwórz http://localhost:8000/
```

Serwer jest ścieżką zalecaną. `index.html` ładuje `js/main.js` jako moduł ES
(`<script type="module">`), a moduły pobierane są z regułami CORS — przy otwarciu pliku wprost
z dysku (`file://`) przeglądarki oparte na Chromium i Firefox odmawiają ich wczytania i strona
zostaje czarna z błędem CORS w konsoli. Otwarcie `index.html` podwójnym kliknięciem zadziała
tylko w przeglądarce, która na to pozwala (np. Safari po włączeniu w menu Develop opcji
wyłączającej ograniczenia dla plików lokalnych). Nie jest potrzebny żaden konkretny serwer —
wystarczy taki, który poda pliki `.js` z typem `text/javascript`.

## Sterowanie

| Klawisze | Działanie |
|---|---|
| Strzałki lub `W` `S` `A` `D` | ruch czołgu; przy dwóch wciśniętych kierunkach wygrywa ostatnio wciśnięty |
| `Spacja` | strzał; trzymanie strzela dalej, gdy tylko zwolni się limit pocisków w locie |
| `Enter` | start gry na ekranie tytułowym oraz pauza i wznowienie w trakcie rozgrywki |
| `↑` `↓` (albo `W` `S`) na ekranie tytułowym | wybór planszy startowej z zakresu 1–35 |
| `M` | wyciszenie i włączenie dźwięku; działa na każdym ekranie |

Dźwięk włącza się dopiero po pierwszym naciśnięciu klawisza — przeglądarki blokują `AudioContext`
przed interakcją użytkownika.

## Zasady

Broń bazy (orła) i zniszcz 20 czołgów wroga na każdej z 35 plansz. Gra zaczyna się z trzema
życiami. Trafienie bazy kończy grę natychmiast, niezależnie od liczby pozostałych żyć.

Wrogowie są czterech typów — zwykły (100 pkt), szybki (200 pkt), mocny (300 pkt) i pancerny
(400 pkt, cztery trafienia). Na planszy jest ich naraz najwyżej czterech, wchodzą w trzech
punktach przy górnej krawędzi.

Czwarty, jedenasty i osiemnasty wróg planszy błyska — jego zestrzelenie wystawia bonus (500 pkt
za podniesienie): gwiazdka ulepsza broń (cztery stopnie: szybszy pocisk, dwa pociski naraz,
przebijanie stali), granat niszczy wszystkich wrogów na ekranie, hełm daje tarczę, zegar zamraża
wrogów, łopata zamienia osłonę bazy w stal na jakiś czas, czołg dodaje życie.

Po zaliczeniu planszy 35 gra wraca na planszę 1, zachowując wynik i życia. Najlepszy wynik
zapisuje się w `localStorage` przeglądarki (klucz `tank1990.hiscore`) i widać go na ekranie
tytułowym; brak dostępu do `localStorage` (tryb prywatny) nie psuje gry, rekord żyje wtedy
tylko do końca sesji.

## Ekrany

Ekran tytułowy odtwarza układ oryginału: górną linię `I- 00  HI- <rekord>`, ceglane logo
`BATTLE CITY` (bitmapa 188×68 px w `js/sprites/title.js`, zdjęta piksel po pikselu z referencji)
i menu z kursorem w kształcie czołgu gracza. W miejscu oryginalnych pozycji
`1 PLAYER / 2 PLAYERS / CONSTRUCTION` — trybu dwuosobowego ani edytora plansz tu nie ma — stoją
tą samą czcionką i w tym samym rytmie start gry, wybór planszy startowej i przypomnienie
o wyciszeniu. Trzech dolnych linii oryginału (logo i nota prawna Namco) świadomie nie
odtwarzamy: to cudzy znak towarowy.

Kurtyna między planszami zasuwa się dwiema szarymi zasłonami skokami po 8 px i pokazuje
`STAGE N` czarną czcionką. Podsumowanie planszy trzyma kolumny oryginału: `HI-SCORE`
z wartością, numer planszy, `I-PLAYER` z wynikiem, cztery wiersze zestrzeleń z ikonami czołgów
i sumę pod kreską. `PAUSE` i `GAME OVER` są czerwone, jak w oryginale.

## Plansze

Mapy wszystkich 35 plansz to dane tekstowe w `js/levels-data.js` — jeden znak odpowiada jednej
komórce 8×8 px (`#` cegła, `@` stal, `~` woda, `%` las, `-` lód, `E` baza, spacja puste).
Obok map leży `STAGE_ENEMY_MIX`, czyli skład dwudziestu wrogów każdej planszy. Testy w
`tests/level.test.js` pilnują formatu i grywalności każdej mapy: rozmiaru siatki, obecności
dokładnie jednego bloku bazy, szczelnej osłony orła, wolnych punktów startowych oraz przejezdnej
drogi od gracza do każdego punktu startu wrogów.

> **Uwaga o wierności układów plansz** (sekcję do usunięcia, gdy mapy zostaną zastąpione wiernymi):
> układy plansz 2–35 **nie są** odwzorowaniem komórka po komórce oryginalnych map Battle City.
> Powstały jako autorskie kompozycje w słowniku terenu i łuku trudności oryginału, ponieważ na
> etapie budowy nie było wiarygodnego materiału źródłowego z układami map na poziomie komórek.
> Plansza 1 jest wzorowana na układzie pierwszej planszy oryginału. Mechanika, sprite'y, dźwięk
> i struktura gry celują w wierność oryginałowi — układy plansz 2–35 takiej wierności nie
> deklarują. Podmiana danych w `js/levels-data.js` na wierne mapy nie wymaga żadnych zmian
> w kodzie: walidacja formatu, szczelności osłony bazy i grywalności z `tests/level.test.js`
> przenosi się bez zmian. Uwaga jednak — dwa testy w `tests/level.test.js` (ok. wierszy
> 386-426: „trudność rośnie…” i „kolejne plansze wprowadzają nowe rodzaje terenu”) opisują łuk
> trudności i kolejność wprowadzania terenu **tego** zestawu danych, a nie oryginału
> (w oryginale las jest już na planszy 2, lód na 4, a składy wrogów nie są monotoniczne).
> Razem z podmianą danych trzeba je przepisać albo usunąć.

## Testy

```bash
npm test        # albo po prostu: node --test
```

Nie ma czego instalować — projekt nie ma zależności, a `npm install` nie jest do niczego
potrzebny. Wystarczy Node.js z wbudowanym test runnerem `node --test`; zestaw weryfikowano
na Node 22.

Testy pokrywają logikę gry: parser i walidację plansz, kolizje, ruch czołgów, AI i spawner
wrogów, pociski, bonusy, punktację, cykl planszy, maszynę stanów ekranów, rekord w `localStorage`,
a także — na atrapach kontekstu 2D i `AudioContext` — co dokładnie rysuje renderer, HUD i ekrany
oraz jakie węzły buduje warstwa dźwięku. Poza zasięgiem testów zostaje to, co da się ocenić tylko
okiem w przeglądarce: wygląd obrazu, brzmienie dźwięku i płynność pętli klatek.

## Architektura

- Logika gry to zwykłe moduły ES bez jednego odwołania do DOM, więc `node --test` importuje je
  wprost — bez przeglądarki i bez atrapy DOM.
- Moduły warstwy przeglądarki (`sprites.js`, `renderer.js`, `hud.js`, `audio.js`, `screens.js`)
  dostają obiekty przeglądarki przez wstrzyknięcie: kontekst 2D, fabrykę canvasów, `AudioContext`.
  Dzięki temu również je testujemy w Node, na atrapach nagrywających wywołania.
- Jedynym modułem sięgającym do DOM w momencie importu jest `js/main.js` (bootstrap: canvas,
  pętla klatek, podpięcie klawiatury). Testy analizują go jako tekst źródłowy, zamiast importować.
- Obraz ma stałe 256×224 px — pełną widoczną klatkę NES: szara ramka, w niej pole gry 208×208
  w punkcie (16, 8) i pasek HUD po prawej. Jest skalowany całkowitą
  wielokrotnością, żeby piksele zostały ostre. Logika chodzi stałym krokiem 60 Hz z limitem
  nadrabiania zaległych kroków, więc powrót do karty zostawionej w tle nie powoduje przeskoku
  czołgów.
- Grafika: bitmapy w `js/sprites.js` w palecie w duchu NES, arkusz sprite'ów budowany w pamięci
  przy starcie. Dźwięk: `js/audio.js` syntezuje fale prostokątne i szum przez Web Audio. Żadnych
  plików graficznych ani audio.

## Struktura

- `index.html`, `css/style.css` — jedyny canvas i skalowanie strony
- `js/constants.js` — wymiary, enumeracje, stałe rozgrywki
- `js/level.js`, `js/levels-data.js` — siatka kafelków i 35 plansz
- `js/collision.js` — kolizje prostokąt–siatka i prostokąt–prostokąt
- `js/entities/` — czołgi, pociski, bonusy
- `js/enemy-ai.js` — AI wrogów i spawner
- `js/game.js` — stan gry, krok logiki, punktacja
- `js/kill.js` — jedno miejsce, w którym czołg ginie: punkty, życia, zgłoszenie bonusu
- `js/screens.js` — maszyna stanów i ekrany
- `js/sprites.js`, `js/renderer.js`, `js/hud.js` — grafika
- `js/audio.js` — synteza dźwięku
- `js/input.js`, `js/main.js`, `js/storage.js` — wejście, bootstrap, rekord
- `tests/` — zestaw testów uruchamiany przez `node --test`
