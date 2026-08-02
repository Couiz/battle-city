# Tank 1990

Reimplementacja klasycznej gry Tank 1990 (Battle City, NES 1985) działająca w przeglądarce.
Deterministyczna logika rozgrywki jest napisana w Rust i kompilowana do WebAssembly, a warstwa
prezentacji używa modułów ES. Grafika powstaje programowo z bitmap zapisanych w kodzie,
a dźwięki są syntezowane przez Web Audio. Repozytorium nie zawiera plików binarnych — katalog
`pkg/` z modułem WASM jest generowany lokalnie i ignorowany przez Git.

## Uruchomienie

Do zbudowania rdzenia WASM są potrzebne stabilny toolchain Rust i `wasm-pack`; ten sam
toolchain Rust jest także wymagany do uruchomienia opcjonalnego backendu multiplayer. Przed
pierwszym uruchomieniem oraz po każdej zmianie kodu Rust wykonaj:

```bash
npm run build:wasm
```

Następnie wystaw katalog projektu dowolnym serwerem statycznym, na przykład wbudowanym
w Pythona:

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
wystarczy taki, który poda pliki `.js` z typem `text/javascript` i pliki `.wasm` z typem
`application/wasm`.

### Backend multiplayer (przygotowanie do integracji)

Obecny frontend udostępnia wyłącznie grę solo. Klient WebTransport i interfejs trybu
kooperacji powstaną w Stage C. Poniższe polecenie uruchamia developerski backend Stage B,
używany przez testy E2E i przygotowany do przyszłej integracji z przeglądarką:

```bash
npm run server
```

Samo `npm run server` nie włącza multiplayera w obecnym interfejsie. Backend nasłuchuje
domyślnie na `127.0.0.1:4433` przez QUIC/UDP. Przy każdym starcie generuje nowy certyfikat
self-signed i publikuje jego odcisk SHA-256 w `dev-cert-hash.json` w katalogu projektu. Plik
jest przeznaczony dla przyszłego klienta przeglądarkowego, który przekaże odcisk do
`serverCertificateHashes`; obecny frontend go nie pobiera ani nie używa. Po restarcie
backendu przyszły klient będzie musiał odświeżyć stronę, aby wczytać hash nowego certyfikatu.

Konfigurację można zmienić przez zmienne środowiskowe:

- `TANK_BIND` — adres UDP, domyślnie `127.0.0.1:4433`;
- `TANK_ROOM_TTL_MS` — czas sprzątania pustych pokoi, domyślnie 10 minut;
- `TANK_RECONNECT_GRACE_MS` — czas na powrót rozłączonego gracza, domyślnie 60 sekund;
- `TANK_CERT_HASH_PATH` — ścieżka pliku z hashem, domyślnie `dev-cert-hash.json`.

Przyszły klient multiplayer będzie wymagał WebTransport, dostępnego w najnowszych wersjach
głównych przeglądarek (MDN klasyfikuje go jako Baseline 2026 od marca 2026, a Safari obsługuje
go od wersji 26.4). Starsze wersje mogą wymagać wykrywania funkcji i pozostawienia
użytkownikowi trybu solo.

Testy Rust uruchamia `npm run test:rust` albo bezpośrednio `cargo test --workspace`.

## Sterowanie

| Klawisze | Działanie |
|---|---|
| Strzałki lub `W` `S` `A` `D` | ruch czołgu; przy dwóch wciśniętych kierunkach wygrywa ostatnio wciśnięty |
| `Spacja` | pojedynczy strzał; kolejny jest możliwy, gdy zwolni się limit pocisków w locie |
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

Ekran tytułowy odtwarza układ oryginału: górną linię `I- 00  HI- <rekord>` (pierwsza kolumna to
osobny kafel rzymskiej jedynki — numeru gracza — a nie litera `I`), ceglane logo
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
Obok map leży `STAGE_ENEMY_MIX`, czyli skład dwudziestu wrogów każdej planszy. Plik pozostaje
źródłem prawdy: po jego zmianie generator `tools/gen-levels-rs.mjs` aktualizuje dane w rdzeniu
Rust. Walidacja formatu i grywalności map działa w testach `tank-core`.

Układy wszystkich 35 plansz są odwzorowaniem komórka po komórce map oryginału — `tests/fidelity.test.js`
zamraża je sumami SHA-256 w `tests/fidelity-manifest.json`, a osobny test pilnuje, że rodzaje terenu
debiutują na tych samych planszach co w oryginale (las na 2, woda na 4, lód na 17). Sam
`STAGE_ENEMY_MIX` takiej wierności nie deklaruje: to autorski, monotoniczny łuk trudności.

## Testy

```bash
npm run build:wasm
npm test
npm run test:core
```

Projekt nie ma zależności npm, więc `npm install` nie jest potrzebne. Testy JS wymagają
wcześniej wygenerowanego `pkg/` i Node.js z wbudowanym runnerem `node --test`; testy natywnego
rdzenia wymagają Cargo.

Testy Rust pokrywają logikę gry, deterministyczne replaye i kontrakt snapshotu eksportowanego
do WASM. Testy JS pokrywają adapter rdzenia, maszynę stanów ekranów, rekord w `localStorage`
oraz — na atrapach kontekstu 2D i `AudioContext` — to, co rysują renderer, HUD i ekrany oraz
jakie węzły buduje warstwa dźwięku. Poza zasięgiem automatycznych testów pozostają wygląd,
brzmienie i płynność oceniane w przeglądarce.

## Architektura

- Logika gry działa w crate `crates/tank-core`; `js/core.js` inicjalizuje moduł WASM i udostępnia
  prezentacji mutowalną fasadę odświeżaną ze snapshotu po każdym kroku.
- Moduły warstwy przeglądarki (`sprites.js`, `renderer.js`, `hud.js`, `audio.js`, `screens.js`)
  dostają obiekty przeglądarki przez wstrzyknięcie: kontekst 2D, fabrykę canvasów, `AudioContext`.
  Dzięki temu również je testujemy w Node, na atrapach nagrywających wywołania.
- `js/main.js` czeka na inicjalizację WASM, a potem tworzy canvas, pętlę klatek i obsługę
  klawiatury. Testy analizują bootstrap jako tekst źródłowy, zamiast importować DOM w Node.
- Obraz ma stałe 256×224 px — pełną widoczną klatkę NES: szara ramka, w niej pole gry 208×208
  w punkcie (16, 8) i pasek HUD po prawej. Jest skalowany całkowitą
  wielokrotnością, żeby piksele zostały ostre. Logika chodzi stałym krokiem 60 Hz z limitem
  nadrabiania zaległych kroków, więc powrót do karty zostawionej w tle nie powoduje przeskoku
  czołgów.
- Grafika: bitmapy w `js/sprites/` w palecie NES (20 kolorów w `js/sprites/palette.js`, zdjętych
  z referencyjnych obrazów oryginału), arkusz sprite'ów budowany w pamięci
  przy starcie. Dźwięk: `js/audio.js` syntezuje fale prostokątne i szum przez Web Audio. Żadnych
  plików graficznych ani audio.

## Struktura

- `index.html`, `css/style.css` — jedyny canvas i skalowanie strony
- `crates/tank-core/` — deterministyczna logika gry, dane plansz, replaye i eksport WASM
- `js/core.js` — adapter `GameCore` i fasada snapshotu dla prezentacji
- `js/constants.js` — wymiary, enumeracje i stałe używane przez prezentację
- `js/level.js`, `js/levels-data.js` — pomocniki widoku i źródłowe dane 35 plansz
- `js/screens.js` — maszyna stanów i ekrany
- `js/sprites.js`, `js/renderer.js`, `js/hud.js` — grafika
- `js/sprites/` — dane graficzne: `palette.js` (paleta NES), `font.js` (czcionka 8×8),
  `tanks.js`, `terrain.js`, `effects.js`, `powerups.js`, `title.js` (logo `BATTLE CITY`)
- `js/audio.js` — synteza dźwięku
- `js/input.js`, `js/main.js`, `js/storage.js` — wejście, bootstrap, rekord
- `pkg/` — lokalny wynik `npm run build:wasm`; katalog nie jest wersjonowany
- `tests/` — testy adaptera i prezentacji uruchamiane przez `node --test`
