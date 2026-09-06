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

### Multiplayer co-op

Klient obsługuje wspólną grę dwóch osób przez WebTransport (QUIC/UDP). Wymagane są Rust
stable, `wasm-pack`, Node.js z `node --test` oraz Python 3 do poniższego serwera statycznego.
Nie ma zależności npm ani kroku `npm install`. Z katalogu repozytorium uruchom:

```bash
npm run build:wasm
npm run server
# w drugim terminalu:
npm run serve:client
```

Otwórz [klienta lokalnego](http://localhost:8000/) w dwóch niezależnych kartach/oknach.
Na title wybierz `MULTIPLAYER` strzałką w prawo i Enterem. Pierwszy gracz zakłada pokój,
a drugi wybiera dołączenie, wpisuje wyświetlony czteroznakowy kod i potwierdza Enterem.
Host wybiera planszę 1–35 góra/dół i startuje Enterem. Slot 1P jest żółty, 2P zielony;
każdy gracz steruje własnym czołgiem i ma osobny wynik oraz życia.

Backend domyślnie nasłuchuje na `127.0.0.1:4433`. Przy każdym starcie generuje nowy
certyfikat self-signed i zapisuje `dev-cert-hash.json` z polami `algorithm`, `value`
(32 bajty SHA-256), `hex` oraz `url`, domyślnie `https://127.0.0.1:4433`. Klient pobiera plik
względem strony dopiero przy wejściu do multiplayera i używa zapisanego URL/portu.
URL zachowuje rzeczywisty adres i port nasłuchu, także IPv6 w nawiasach kwadratowych.
Przy bind `0.0.0.0` lub `[::]` publikuje loopback tej samej rodziny IP do lokalnego testu;
dla klienta na innym komputerze trzeba dostarczyć dostępny adres i pasujący plik pinu.
Nie zastępuj automatycznie adresu IPv4 nazwą `localhost`: przeglądarka może wybrać IPv6,
na którym serwer IPv4 nie nasłuchuje.
Po restarcie backendu odśwież stronę przed ponownym połączeniem. Serwer Rust i WASM buduj
razem: przed wydaniem klienta rozszerzono format protokołu v1.

Jawny parametr, np. [klient z wybranym serwerem](http://localhost:8000/?server=https%3A%2F%2Fhost%3A4433),
ma pierwszeństwo przed URL z pliku. Endpoint musi używać HTTPS. Pin z pliku trafia do
`serverCertificateHashes` tylko przy dokładnej zgodności znormalizowanego endpointu
(łącznie ze ścieżką). Przy innym serwerze klient używa zwykłej weryfikacji certyfikatu;
self-signed wymaga poprawnego pliku z pasującym URL i odciskiem. Samo `?server=` nie
przenosi lokalnego pinu do innego hosta. `TANK_CERT_HASH_PATH` zmienia miejsce zapisu
serwera, ale klient nadal pobiera `dev-cert-hash.json` przy stronie.

Dostępność `window.WebTransport` włącza opcję multiplayer; nie dowodzi jeszcze obsługi
pinowania certyfikatu developerskiego. Ten tryb wymaga SHA-256, certyfikatu ważnego nie
więcej niż 14 dni i obsługi odpowiedniego algorytmu (interoperacyjny ECDSA P-256).
Wymagania opisuje [specyfikacja WebTransport W3C](https://www.w3.org/TR/webtransport/#server-certificate-hashes).
Rzeczywiste zestawienie sesji jest testem zgodności konkretnej przeglądarki z lokalnym
certyfikatem. Starsze Safari bez WebTransport udostępnia solo i czytelny komunikat braku
obsługi multiplayera; nie ma fallbacku WebSocket/WebRTC. Nie trzeba wyłączać zabezpieczeń
przeglądarki. Samo solo działa także bez backendu i bez pliku hasha.

Konfiguracja serwera:

| Zmienna | Domyślnie |
|---|---|
| `TANK_BIND` | `127.0.0.1:4433` (UDP) |
| `TANK_ROOM_TTL_MS` | 600000 ms, sprzątanie pustych pokoi |
| `TANK_RECONNECT_GRACE_MS` | 60000 ms, zachowanie slotu po rozłączeniu |
| `TANK_CERT_HASH_PATH` | `dev-cert-hash.json` |

Klient pokazuje błędy nieistniejącego/pełnego pokoju, wersji protokołu, konfiguracji i
utraty połączenia oraz pozwala wrócić do menu. Po rozłączeniu próbuje odzyskać slot przez
60 s. Token znajduje się wyłącznie w `sessionStorage`, osobno dla znormalizowanego
endpointu; odświeżenie tej samej karty może go zachować. Zablokowane storage nie blokuje
nowej gry, ale uniemożliwia trwały powrót po przeładowaniu. Powrót do multiplayera po
odświeżeniu rozpoczyna handshake przywracania. Zamknięcie karty może usunąć token.
Po utracie drugiego gracza pozostały uczestnik aktywnej gry może wrócić do menu lub
kontynuować sam na serwerze. Restart serwera usuwa pokoje — nie ma ich persystencji.

Trafienie współgracza zatrzymuje pocisk i na około 4,44 s blokuje jego ruch oraz obrót,
bez utraty życia lub ulepszeń. Czołg miga, ale nadal może strzelać. Kolejne trafienia
nie przedłużają blokady; hełm przed nią chroni. Czas odpowiada średniemu przeliczeniu
licznika oryginału na obecny model 60 Hz; nie jest emulacją jego faz klatkowych.

## Sterowanie

| Klawisze | Działanie |
|---|---|
| Strzałki lub `W` `S` `A` `D` | ruch czołgu; przy dwóch wciśniętych kierunkach wygrywa ostatnio wciśnięty |
| `Spacja` | pojedynczy strzał; kolejny jest możliwy, gdy zwolni się limit pocisków w locie |
| `Enter` | start gry na ekranie tytułowym oraz pauza i wznowienie w trakcie rozgrywki |
| `↑` `↓` (albo `W` `S`) na ekranie tytułowym | wybór planszy startowej z zakresu 1–35 |
| `←` `→` na ekranie tytułowym | wybór `START` / `MULTIPLAYER` |
| `M` | wyciszenie i włączenie dźwięku; w polu kodu pokoju wpisuje literę M |
| `Esc`, `Backspace` w polu kodu | powrót, usunięcie ostatniego znaku |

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
`1 PLAYER / 2 PLAYERS / CONSTRUCTION` są `START`, `MULTIPLAYER`, wybór planszy
i przypomnienie o wyciszeniu. Widoczna podpowiedź rozdziela wybór trybu lewo/prawo
od wyboru planszy góra/dół. Edytora plansz nie ma. Trzech dolnych linii oryginału (logo i nota prawna Namco) świadomie nie
odtwarzamy: to cudzy znak towarowy.

Kurtyna między planszami zasuwa się dwiema szarymi zasłonami skokami po 8 px i pokazuje
`STAGE N` czarną czcionką. Podsumowanie planszy trzyma kolumny oryginału: `HI-SCORE`
z wartością, numer planszy, `I-PLAYER` z wynikiem, cztery wiersze zestrzeleń z ikonami czołgów
i sumę pod kreską. `PAUSE` i `GAME OVER` są czerwone, jak w oryginale.

Online dodaje menu założenia/dołączenia, wpisywanie kodu, lobby z obsadą, ekran łączenia,
reconnectu, utraty partnera i błędów. Pauza wskazuje slot autora; dowolny gracz może
wznowić ją Enterem. Podsumowanie online ma dwie kolumny zestrzeleń. Jeżeli reconnect
trafia w spauzowane podsumowanie, Enter wznawia odliczanie następnej planszy; aktywnego
podsumowania nie można od nowa pauzować.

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

Pełna lokalna macierz (Rust i WASM z tego samego checkoutu):

```bash
cargo test --workspace --all-features --locked
cargo test --manifest-path crates/tank-core/Cargo.toml --test replays --locked
cargo fmt --all -- --check
npm run build:wasm
npm test
npm run test:netcode
git diff --check
```

Skupiony pomiar sieci: `node --test tests/net-latency.test.js`. Dwa rzeczywiste rdzenie
WASM oraz produkcyjna sesja i predykcja klienta symulują 600 ticków serwera 60 Hz,
75 ms w każdą stronę i utratę każdego dziesiątego datagramu osobno w obu kierunkach.
Serwer tyka niezależnie od odbioru pakietów. Harness odwzorowuje prywatny Rust InputBuffer
(okno, rangi trzech ramek, podtrzymanie kierunku bez ponawiania shoot); oryginalny bufor
sprawdzają testy Rust. To nie jest uruchomienie `Room` ani rzeczywistego QUIC w Node.
Wejścia są pakowane prawdziwym `codec.input`; routing harnessu zachowuje obok bajtów
ich dane, zamiast implementować drugi dekoder. Snapshoty są obiektami z WASM; ich wire
roundtrip i limity ≤16 B / ≤120 B sprawdzają osobne testy Rust/kodeka.

Asercje wymagają dostarczonych i utraconych pakietów, reconciliation, odzyskania wejść
z redundancji, głównego wejścia w oknie 0..8 i lokalnego pocisku/dźwiękowego zdarzenia
przed dostarczeniem pierwszego wejścia. Dla kontrolowanego ruchu po pustym terenie
sprawdzane są surowa korekta ≤4 px i euklidesowy krok wygaszania korekty ≤1 px.
To krok samej korekty, nie całkowity ruch czołgu w klatce. Normalny przebieg daje 0 px;
osobny test wymusza około 4 px korekty diagonalnej i mierzy rzeczywisty zanik w sześciu
klatkach. Nie jest to gwarancja dla nieprzewidywalnych kolizji z innymi graczami.

Testy JS używają atrap canvasa/audio i rzeczywistego WASM. Harness sieci nie tworzy
`AudioContext`. Repozytorium nie ma obecnie workflow CI; wyniki lokalne nie stanowią
potwierdzenia wyglądu, płynności, brzmienia ani zgodności WebTransport przeglądarki.
`cargo clippy --workspace --all-targets --all-features --locked -- -D warnings` pozostaje
osobną kontrolą: zastany dług ostrzeżeń w `tank-core` nie jest zielonym wynikiem tej macierzy.

Kontrola przeglądarki 2026-09-06 potwierdziła rzeczywiste utworzenie/dołączenie do pokoju,
lobby 2/2, start hosta, dwa canvasy z graczami i osobnym HUD oraz wspólny Game Over po
zniszczeniu bazy. Pierwsza próba używała ręcznie poprawionego URL pinu. Po przebudowie i restarcie
domyślnego serwera kontroler ponownie utworzył pokój z automatycznie opublikowanym
`https://127.0.0.1:4433`, bez ręcznej zmiany konfiguracji.
Po końcowej poprawce klienta dwie świeże, wyciszone karty potwierdziły ponownie create/join
(pokój LPYU), lobby 2/2 i start. Enter gościa pokazał `PAUSE 2P`, a Enter hosta wznowił AI
oraz eksplozje przy działającym HUD. Reload gościa i powrót przed 60 s przywróciły ten sam
świat, teren i sloty (po 3 życia), bez zakładania nowego pokoju; host wznowił grę.
Obie konsole pozostały bez błędów i ostrzeżeń. Nie potwierdzono jeszcze pełnej planszy/tally,
bonusu ani subiektywnej natychmiastowości ruchu/strzału. Próba utraty partnera ponad 60 s
była nierozstrzygająca, bo gra wcześniej przeszła do Game Over.

### Ręczny smoke test dwóch okien

Poniższa lista jest procedurą do wykonania; niezaznaczone kroki nie oznaczają zaliczonego testu.
Przed grą w każdym oknie naciśnij `M` na title, żeby test pozostał cichy.

- [ ] Uruchom backend i serwer statyczny; sprawdź świeży hash oraz dostępność WASM.
- [ ] Otwórz dwa niezależne okna, załóż pokój w pierwszym i dołącz kodem w drugim.
- [ ] Host wybiera Stage 1 i Enter; oba canvasy pokazują żółtego/zielonego gracza i dwa HUD-y.
- [ ] Sprawdź natychmiastowy własny ruch/strzał, płynność partnera/AI, niszczenie cegieł,
  potwierdzone eksplozje i bonus. Dźwięk pozostaje wyciszony.
- [x] Spauzuj jednym graczem, sprawdź autora pauzy, wznów drugim.
- [x] Przerwij sieć/odśwież kartę partnera na mniej niż 60 s; w tej samej karcie wróć
  do multiplayera i sprawdź ten sam slot oraz stan po reconnect.
- [ ] Powtórz na ponad 60 s; sprawdź wybór menu/kontynuacji samemu u pozostałego gracza.
- [ ] Zakończ planszę; sprawdź dwie kolumny podsumowania i wspólny start następnej.
- [ ] Sprawdź solo: ruch, strzał, pauzę i przejście planszy, również bez backendu.

## Architektura

- Autorytatywny `crates/tank-server` utrzymuje pokoje, AI, trafienia, teren, statystyki,
  bonusy i fazy gry. Reliable używa jednego strumienia dwukierunkowego; datagramy niosą
  wejścia 60 Hz i samowystarczalne migawki 30 Hz.
- `js/net/codec.js` deleguje binarny protokół do Rust/WASM; `transport.js` zarządza
  strumieniami i ich czasem życia, `session.js` handshake, RTT, wejściami i reconnectem.
  `prediction.js` uzgadnia własny ruch/pociski z historią 64 ticków, `interpolation.js`
  buforuje pozostały świat o jedną migawkę 30 Hz (około 33 ms), a `state.js` składa widok
  z autorytatywnych zdarzeń. Własne potwierdzone pociski są przesuwane do czasu predykcji
  i płynnie rysowane pomiędzy krokami; autorytatywne usunięcie nadal kończy ich lot.
  Odstępy interpolacji wynikają z ticków serwera, aby nierówne czasy odbioru nie
  zmieniały prędkości animacji. Nie ekstrapolujemy obcego świata: przy braku danych
  pozycja zatrzymuje się na ostatniej migawce. Po przerwie dłuższej niż zapas bufora
  nowa próbka ponownie kotwiczy jego zegar. Margines wejść ponad oszacowany RTT wynosi
  jeden tick (około 17 ms); częstotliwości symulacji i migawek pozostają bez zmian.
  Brak migawki przez ponad 250 ms wstrzymuje nowe wejścia do czasu świeżej kotwicy.
- `js/multiplayer.js` ładuje konfigurację leniwie; `client-runtime.js` łączy stałe kroki
  solo/online z jednym przesunięciem wygładzania na klatkę. Dźwięki online są opróżniane
  przez `drainSounds`; reliable potwierdza strzały po owner/tick bez powtarzania lokalnego.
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
- `crates/tank-server/` — autorytatywny backend WebTransport i pokoje co-op
- `js/net/` — kodek, transport, sesja, predykcja, interpolacja i model sieciowy
- `js/multiplayer.js`, `js/client-runtime.js` — konfiguracja i wspólna pętla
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
