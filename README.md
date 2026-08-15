# Tank 1990

Reimplementacja klasycznej gry Tank 1990 (Battle City, NES 1985) działająca w przeglądarce.
Deterministyczna logika rozgrywki jest napisana w Rust i kompilowana do WebAssembly, a warstwa
prezentacji używa modułów ES. Grafika powstaje programowo z bitmap zapisanych w kodzie,
a dźwięki są syntezowane przez Web Audio. Repozytorium nie zawiera plików binarnych — katalog
`pkg/` z modułem WASM jest generowany lokalnie i ignorowany przez Git.

Gra ma tryb solo oraz dwuosobową kooperację przez sieć: autorytatywny serwer w Rust
(`crates/tank-server`) i klient WebTransport z predykcją ruchu po stronie przeglądarki.

## Uruchomienie

Wymagania:

- stabilny toolchain Rust — rdzeń WASM i serwer gry;
- `wasm-pack` — budowa paczki `pkg/`;
- Python 3 albo dowolny inny serwer statyczny — wystawienie plików klienta;
- przeglądarka z WebTransport — wymagana wyłącznie do trybu kooperacji; solo działa
  wszędzie tam, gdzie działają moduły ES i WebAssembly.

Przed pierwszym uruchomieniem oraz po każdej zmianie kodu Rust wykonaj:

```bash
npm run build:wasm
```

Następnie wystaw katalog projektu dowolnym serwerem statycznym. Skrót w repozytorium używa
serwera wbudowanego w Pythona:

```bash
npm run serve:client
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

## Tryb kooperacji

Dwóch graczy gra na jednej planszy przez sieć. Rozgrywkę rozstrzyga autorytatywny serwer
w Rust: on prowadzi AI, trafienia, teren, bonusy i wynik. Klient przewiduje wyłącznie ruch
własnego czołgu i własny pocisk, żeby sterowanie nie czekało na rundę po sieci, a resztę
świata pokazuje z opóźnieniem około 100 ms interpolowaną między migawkami serwera.

### Uruchomienie serwera i klienta

Terminal 1 — serwer gry:

```bash
npm run server
```

W logu pojawia się `tank-server nasłuchuje` z adresem (domyślnie `127.0.0.1:4433`, QUIC/UDP)
i ścieżką zapisanego hasha certyfikatu.

Terminal 2 — statyczny klient:

```bash
npm run serve:client
# potem otwórz http://localhost:8000/
```

Przy każdym starcie serwer generuje nowy certyfikat self-signed i zapisuje jego odcisk
SHA-256 do `dev-cert-hash.json` w katalogu projektu. Klient pobiera ten plik i przekazuje
odcisk do `serverCertificateHashes` w konstruktorze `WebTransport` — bez tego przeglądarka
odrzuciłaby połączenie z certyfikatem, którego nie podpisało żadne zaufane CA. Stąd wymóg,
by klient był wystawiony z tego samego katalogu, w którym serwer zapisuje plik. Po restarcie
serwera trzeba odświeżyć stronę, bo w pamięci karty siedzi hash starego certyfikatu. Brak
pliku nie jest błędem: wtedy klient łączy się bez odcisku, co wystarcza, gdy serwer ma
certyfikat zaufany w systemie.

Domyślnie klient łączy się z `https://<host strony>:4433`. Inny adres podaje się w URL-u:

```
http://localhost:8000/?server=https://192.168.0.10:4433
```

Konfiguracja serwera przez zmienne środowiskowe:

- `TANK_BIND` — adres UDP, domyślnie `127.0.0.1:4433`;
- `TANK_ROOM_TTL_MS` — czas sprzątania pustych pokoi, domyślnie 10 minut;
- `TANK_RECONNECT_GRACE_MS` — czas na powrót rozłączonego gracza, domyślnie 60 sekund;
- `TANK_CERT_HASH_PATH` — ścieżka pliku z hashem, domyślnie `dev-cert-hash.json`.

Serwer nasłuchujący na `127.0.0.1` przyjmie tylko połączenia z tej samej maszyny. Żeby
zagrać po sieci lokalnej, uruchom go z `TANK_BIND=0.0.0.0:4433`, a drugiemu graczowi podaj
adres klienta razem z parametrem `?server=`.

### Gra w dwóch oknach

1. Otwórz dwa okna (lub dwie przeglądarki) pod `http://localhost:8000/`.
2. W pierwszym oknie na ekranie tytułowym przesuń kursor w prawo do pozycji `MULTIPLAYER`
   (pion nadal wybiera planszę startową) i potwierdź Enterem, potem wybierz `ZALOZ POKOJ`.
   Ekran lobby pokaże czteroznakowy kod pokoju.
3. W drugim oknie wybierz `MULTIPLAYER` → `DOLACZ`, wpisz kod i potwierdź Enterem. Kod
   używa alfabetu bez znaków mylących: `A`–`Z` bez `I` i `O` oraz cyfry `2`–`9`;
   Backspace kasuje ostatni znak, Escape wraca.
4. Gdy w lobby są obaj gracze, host wybiera planszę strzałkami góra/dół i startuje Enterem.
   Obie strony widzą żółty czołg gracza 1, zielony gracza 2 i dwa liczniki w pasku HUD.
5. Enter w trakcie gry pauzuje i wznawia — dowolny gracz, a obie strony widzą numer slotu
   tego, kto pauzował.
6. Escape na pauzie opuszcza grę; w ogniu walki Escape nic nie robi, żeby przypadkowe
   wciśnięcie nie porzuciło rozgrywki.

Solo działa bez serwera — pozycja `MULTIPLAYER` jest jedynym dodatkiem na ekranie tytułowym.

### Ręczny smoke test kooperacji

Automaty nie ocenią płynności obrazu ani prawdziwego WebTransportu, więc po każdej zmianie
w netcode przejdź tę listę w dwóch oknach uruchomionych jak wyżej:

1. Ruch własnego czołgu i własny pocisk reagują natychmiast, bez czekania na serwer.
2. Drugi gracz i wrogowie płyną równo, bez skoków i cofania.
3. Cegły znikają dopiero po potwierdzeniu z serwera, ale bez odczuwalnej zwłoki; eksplozje
   i bonusy widać po obu stronach tak samo.
4. Pauza dowolnym graczem i wznowienie drugim; obie strony widzą numer slotu tego, kto
   pauzował.
5. Odśwież (albo odetnij sieć) drugie okno na mniej niż 60 sekund — po powrocie wracają
   stan gry i ten sam slot, a pierwsze okno grało bez przerwy.
6. Powtórz i odczekaj ponad 60 sekund — pozostający gracz dostaje `GRACZ ODSZEDL` i może
   wrócić do menu albo dokończyć planszę solo.
7. Zalicz co najmniej jedną planszę: podsumowanie ma dwie kolumny, po jednej na gracza,
   a kolejna plansza startuje u obu graczy.
8. Na koniec uruchom grę solo i sprawdź ruch, strzał, pauzę i przejście planszy — netcode
   nie ma prawa niczego zmienić w trybie jednoosobowym.

### Rozłączenia i komunikaty

Po zerwaniu połączenia klient przez 60 sekund próbuje wrócić na to samo miejsce (token
rejoin trzymany w `sessionStorage`, próby co 0,25 / 0,5 / 1 / 2 s). Przez ten czas widać
ekran `UTRACONO POLACZENIE` / `PROBA POWROTU`, a po powrocie wracają stan gry, slot i wynik.
Odświeżenie strony w tym oknie też jest dopuszczalne — token przeżywa przeładowanie karty.
Drugi gracz przez cały ten czas gra dalej: pokój liczy planszę bez przerwy, a o powrocie
kolegi dowiaduje się z odświeżonego HUD-u. Dopiero po upływie 60 sekund miejsce przepada
i pozostający gracz widzi ekran `GRACZ ODSZEDL`, gdzie Enter dokańcza planszę solo,
a Escape wraca do menu.

| Komunikat | Znaczenie |
|---|---|
| `MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI` | brak `WebTransport` w przeglądarce |
| `NIE UDALO SIE POLACZYC Z SERWEREM` | serwer nie odpowiada albo odrzucił certyfikat |
| `UTRACONO POLACZENIE Z SERWEREM` | minęło 60 sekund bez powrotu do gry |
| `POKOJ NIE ISTNIEJE` | zły kod albo pokój już posprzątany |
| `POKOJ JEST PELNY` | w pokoju są już dwie osoby |
| `ZAKTUALIZUJ GRE ODSWIEZ STRONE` | klient i serwer mówią różnymi wersjami protokołu |
| `TYLKO ZALOZYCIEL MOZE TO ZROBIC` | wybór planszy i start należą do hosta |
| `POKOJ ZOSTAL ZAMKNIETY` | host wyszedł przed startem |
| `GRA JUZ TRWA` | próba dołączenia do rozpoczętej rozgrywki |
| `NIEPOPRAWNE ZADANIE` | komenda nie na miejscu — np. start bez drugiego gracza |

### Wsparcie przeglądarek

Kooperacja wymaga WebTransport (MDN klasyfikuje go jako Baseline 2026 od marca 2026).
Działa w aktualnych wersjach Chrome, Edge i Firefoksa oraz w Safari od wersji 26.4.
Starsze Safari nie ma WebTransportu i nie jest wspierane: gra wykrywa jego brak i zamiast
łączyć się na ślepo, pokazuje `MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI`. Tryb solo pozostaje
tam w pełni sprawny.

## Sterowanie

| Klawisze | Działanie |
|---|---|
| Strzałki lub `W` `S` `A` `D` | ruch czołgu; przy dwóch wciśniętych kierunkach wygrywa ostatnio wciśnięty |
| `Spacja` | pojedynczy strzał; kolejny jest możliwy, gdy zwolni się limit pocisków w locie |
| `Enter` | start gry na ekranie tytułowym oraz pauza i wznowienie w trakcie rozgrywki |
| `↑` `↓` (albo `W` `S`) na ekranie tytułowym | wybór planszy startowej z zakresu 1–35 |
| `←` `→` (albo `A` `D`) na ekranie tytułowym | przejście między `START` a `MULTIPLAYER` |
| `Esc` | wyjście o ekran wstecz w menu sieciowych oraz z pauzy do menu |
| `Backspace` | kasowanie ostatniego znaku wpisywanego kodu pokoju |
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

Ekrany trybu sieciowego — menu `MULTIPLAYER`, wpisywanie kodu pokoju, łączenie, lobby,
powrót po zerwaniu połączenia, odejście drugiego gracza i błąd — rysuje ten sam canvas i ta
sama czcionka 8×8; nie ma tu żadnych formularzy DOM. W kooperacji podsumowanie planszy
i pasek HUD mają dwie kolumny, po jednej na gracza.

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

Całą macierz jednym poleceniem:

```bash
npm run test:all
```

Skrót odpala po kolei to samo, co można wywołać osobno — od najtańszego:

| Polecenie | Zakres |
|---|---|
| `npm run build:wasm` | budowa `pkg/`, bez której testy JS nie mają czego ładować |
| `npm test` | wszystkie testy JS (`tests/*.test.js`) |
| `npm run test:netcode` | sam netcode klienta (`tests/net-*.test.js`) |
| `npm run test:wasm` | rdzeń Rust z włączoną cechą `wasm`, czyli kontrakt eksportu do przeglądarki |
| `npm run test:rust` | cały workspace Rust: rdzeń, serwer i testy E2E po WebTransporcie |
| `npm run test:replays` | deterministyczne replaye rdzenia, w tym replay co-opu |
| `npm run test:core` | sam crate `tank-core`, przydatny przy pracy nad logiką gry |

Projekt nie ma zależności npm, więc `npm install` nie jest potrzebne. Testy JS wymagają
wcześniej wygenerowanego `pkg/` i Node.js z wbudowanym runnerem `node --test`; testy natywnego
rdzenia wymagają Cargo.

Testy Rust pokrywają logikę gry, deterministyczne replaye, kontrakt snapshotu eksportowanego
do WASM oraz serwer pokoi razem z testem E2E po prawdziwym WebTransporcie. Testy JS pokrywają
adapter rdzenia, maszynę stanów ekranów, rekord w `localStorage` oraz — na atrapach kontekstu
2D i `AudioContext` — to, co rysują renderer, HUD i ekrany oraz jakie węzły buduje warstwa
dźwięku. Zestaw netcode sprawdza kodek, transport, predykcję, interpolację i fasadę sesji,
a `tests/net-latency.test.js` przepuszcza dwa prawdziwe rdzenie predykcji przez łącze z RTT
150 ms i utratą co dziesiątej migawki: pilnuje progów planu (surowa korekta do 4 px, krok
wygładzania do 1 px) oraz tego, że numery ticków wejścia trafiają w okno akceptacji serwera
przy RTT od 0 do 300 ms.

Poza zasięgiem automatycznych testów pozostają wygląd, brzmienie i płynność oceniane
w przeglądarce, a w kooperacji także smoke test w dwóch oknach opisany wyżej.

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
- Kooperacja ma jedno źródło prawdy: pokój w `crates/tank-server` liczy całą rozgrywkę i
  rozsyła migawki 30 Hz oraz wiadomości niezawodne. Klient siedzi w `js/net/`: `codec.js`
  (cienki adapter wspólnego kodeka z Rusta), `transport.js` (WebTransport — jeden strumień
  dwukierunkowy na wiadomości niezawodne i datagramy na wejścia i migawki), `prediction.js`
  (historia wejść, uzgodnienie z migawką i wygładzanie korekty), `interpolation.js` (obcy
  świat pokazywany około 100 ms wstecz), `state.js` (model klatki dla renderera) i
  `session.js` (fasada: pokój, wejście 60 Hz z trzema ramkami redundancji, token rejoin,
  tłumaczenie błędów serwera). Cała fizyka predykcji siedzi w tym samym rdzeniu Rust co
  gra solo (`PredictionCore`), więc klient i serwer nie mają jak się rozjechać regułami.
- Trafienia, teren, bonusy i efekty pochodzą wyłącznie z serwera; klient przewiduje jedynie
  ruch własnego czołgu i własny pocisk. Cała warstwa sieciowa jest wstrzykiwana do fasady,
  więc testuje się ją w Node bez WebTransportu — atrapy siedzą w `tests/helpers/`.

## Struktura

- `index.html`, `css/style.css` — jedyny canvas i skalowanie strony
- `crates/tank-core/` — deterministyczna logika gry, dane plansz, replaye, wspólny kodek
  protokołu i eksport WASM
- `crates/tank-server/` — autorytatywny serwer pokoi po WebTransporcie
- `js/core.js` — adapter `GameCore` i fasada snapshotu dla prezentacji
- `js/constants.js` — wymiary, enumeracje i stałe używane przez prezentację
- `js/level.js`, `js/levels-data.js` — pomocniki widoku i źródłowe dane 35 plansz
- `js/screens.js` — maszyna stanów i ekrany
- `js/sprites.js`, `js/renderer.js`, `js/hud.js` — grafika
- `js/sprites/` — dane graficzne: `palette.js` (paleta NES), `font.js` (czcionka 8×8),
  `tanks.js`, `terrain.js`, `effects.js`, `powerups.js`, `title.js` (logo `BATTLE CITY`)
- `js/audio.js` — synteza dźwięku
- `js/net/` — klient sieciowy: `codec.js`, `transport.js`, `prediction.js`,
  `interpolation.js`, `state.js`, `session.js`
- `js/input.js`, `js/main.js`, `js/storage.js` — wejście, bootstrap, rekord
- `pkg/` — lokalny wynik `npm run build:wasm`; katalog nie jest wersjonowany
- `dev-cert-hash.json` — odcisk certyfikatu dev-serwera, tworzony przy każdym starcie
  `npm run server`; nie jest wersjonowany
- `tests/` — testy adaptera i prezentacji uruchamiane przez `node --test`
