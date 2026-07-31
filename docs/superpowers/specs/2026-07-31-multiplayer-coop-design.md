# Multiplayer co-op online — projekt (etap 1)

Data: 2026-07-31
Status: zatwierdzony w dialogu, oczekuje na przegląd speca

## Cel

Dodanie do gry Tank 1990 trybu kooperacji dwóch graczy przez internet: wspólna obrona bazy
przeciwko czołgom AI na istniejących 35 planszach. Wymagania nadrzędne: **niskie odczuwalne
latency** i **malutkie pakiety**.

Docelowo powstaną dwa tryby sieciowe (co-op i versus). Projekt jest zdekomponowany na etapy;
ten spec obejmuje **wyłącznie etap 1: fundament sieciowy + co-op**. Versus (deathmatch graczy,
własne zasady i mapy) będzie osobnym specem na sprawdzonym już fundamencie. Architektura
etapu 1 nie może blokować etapu 2, ale nie implementujemy niczego „na zapas" pod versus.

## Decyzje podjęte w brainstormingu

| Decyzja | Wybór | Odrzucone alternatywy |
|---|---|---|
| Tryb (etap 1) | Co-op 2 graczy online, plansze 1–35 | Versus najpierw; sam fundament bez trybu |
| Model autorytetu | Serwer autorytatywny | Lockstep P2P (relay); host-authoritative |
| Język serwera | Rust | C++ (toolchain Emscripten bardziej kłopotliwy) |
| Transport | WebTransport (QUIC) | WebRTC DataChannel (złożona sygnalizacja); WebSocket (head-of-line blocking) |
| Logika klienta | Wspólny rdzeń Rust→WASM z predykcją | Cienki klient (reakcja z opóźnieniem RTT, podwójna logika) |
| Kojarzenie graczy | Kod pokoju (4 znaki) | Publiczna lista pokoi; automatyczny matchmaking |

Kontekst decyzji o transporcie: od Safari 26.4 (marzec 2026) WebTransport ma status Baseline
we wszystkich głównych przeglądarkach. Użytkownicy starszego Safari nie zagrają w multiplayer —
akceptujemy to; gra solo działa dla nich bez zmian.

## Architektura komponentów

```
hyperpowers_test/
├── crates/
│   ├── tank-core/      # deterministyczna symulacja gry (bez sieci, bez I/O)
│   └── tank-server/    # serwer: WebTransport, pokoje, autorytatywna pętla
├── js/                 # klient: renderer, input, audio, ekrany (bez logiki gry)
├── pkg/                # tank-core skompilowany do WASM (wynik wasm-pack)
└── index.html
```

### tank-core

Serce projektu: czysta funkcja `tick(stan, wejścia) → stan`.

- Deterministyczna: seedowany RNG (istniejący JS już wstrzykuje RNG w `createGameState`,
  wzorzec przenosi się wprost). Pozycje i prędkości na f64 z wiernym odwzorowaniem semantyki
  liczbowej JS (w tym `Math.round`). Logika używa wyłącznie operacji dokładnie zdefiniowanych
  przez IEEE 754 (`+ − × ÷ floor ceil round min max`), które dają bitowo identyczne wyniki
  w natywnym Rust i w WASM — determinizm serwer↔klient bez konwersji na arytmetykę
  stałoprzecinkową, a złote replaye JS↔Rust mogą wymagać identycznych hashy.
- Krokowa: stały tick 60 Hz (zgodny z obecnym `TICK_MS`), zero zależności od czasu
  systemowego, sieci i renderowania.
- Zakres: ruch czołgów, kolizje, pociski, AI wrogów, power-upy, stan planszy i terenu,
  warunki wygranej/przegranej, cykl planszy. Dane 35 plansz z `levels-data.js` jako dane
  statyczne crate'a.
- Kompilowany dwukrotnie: natywnie (serwer) i przez wasm-pack do WASM (klient).

### tank-server

Tokio + wtransport. Przyjmuje połączenia, zarządza pokojami (kod pokoju → maks. 2 graczy),
dla każdego pokoju prowadzi pętlę autorytatywną: zbiera wejścia graczy, wykonuje `tick`
rdzenia, rozsyła migawki stanu. Wejścia traktuje jak niezaufane (walidacja — patrz Obsługa
błędów).

### Klient JS

Zostaje rendererem: `renderer.js`, `sprites.js`, `audio.js`, `input.js`, `hud.js`,
`screens.js` niemal bez zmian. `game.js`, `collision.js`, `enemy-ai.js`, `level.js`,
`kill.js`, `entities/*` i `levels-data.js` zostają zastąpione wywołaniami rdzenia WASM
(`storage.js` — rekordy w localStorage — zostaje po stronie klienta). Single-player działa na tym
samym WASM lokalnie — bez serwera i sieci. Gra solo nadal działa ze statycznego serwera
plików; tylko multiplayer wymaga uruchomionego `tank-server`.

### Przepływ danych (co-op)

Klawisze gracza → pakiet wejścia do serwera → serwer tickuje autorytatywnie → migawka stanu
do obu graczy → klient uzgadnia ją ze swoją predykcją → render.

## Protokół sieciowy

Binarny, z ręcznym pakowaniem bitów (bez JSON-a, bez serde w ścieżce gorącej). Wersja
protokołu w pierwszym bajcie handshake'u; niezgodne wersje odrzucane z czytelnym komunikatem.

### Datagramy (unreliable, unordered) — stan szybko się dezaktualizujący

- **Wejście gracza → serwer** (60 Hz): numer ticku (u32), bitmaska klawiszy — 4 kierunki
  + strzał (u8), plus 2–3 ostatnie wejścia jako redundancja na wypadek zgubionego datagramu.
  Razem ~12 bajtów.
- **Migawka stanu → klienci** (30 Hz, co drugi tick): numer ticku, pozycje/kierunki/stany
  czołgów (pozycje kwantowane do u16 na oś; plansza 208×208 px), aktywne pociski, zmiany
  power-upów. Pełny stan (2 graczy, 4 wrogów, kilka pocisków) ~60–100 bajtów. Zmiany terenu
  nie wchodzą do migawek — idą strumieniem niezawodnym.

Klient, który zgubi migawki, używa następnej — stan dynamiczny w migawce jest
samowystarczalny. Klient interpoluje pozycje między migawkami 30 Hz, żeby ruch był płynny.

### Strumień niezawodny (reliable, ordered) — zdarzenia rzadkie i trwałe

Utworzenie/dołączenie do pokoju, start planszy, zniszczenie fragmentu terenu, przyznanie
power-upu, śmierć czołgu, koniec planszy, wyniki, pauza/wznowienie, pełny stan przy
reconnect.

## Predykcja i uzgadnianie

- **Własny czołg — predykcja natychmiastowa.** Klient trzyma lokalną kopię symulacji WASM,
  po wciśnięciu klawisza tickuje lokalnie i zapamiętuje wejście w buforze historii. Migawka
  serwera dla ticku N porównywana z zapamiętanym stanem klienta dla ticku N: zgodna → nic;
  niezgodna → klient przyjmuje stan serwera i odtwarza wszystkie swoje wejścia z bufora od
  N do teraz. Korekty (zwykle 1–2 px) wygładzane wizualnie w ciągu kilku klatek.
- **Własne pociski — przewidywane.** Strzał odtwarza dźwięk i pokazuje pocisk od razu;
  serwer weryfikuje limit pocisków w locie.
- **Wszystko pozostałe — interpolacja z opóźnieniem.** Drugi gracz, wrogowie AI i ich pociski
  rysowane ~100 ms w przeszłości (dwie migawki wstecz), interpolowane między znanymi
  pozycjami. AI wrogów świadomie nie jest przewidywane lokalnie — bufor interpolacji jest
  prostszy i stabilniejszy, a wejścia drugiego gracza i tak są nieznane.
- **Rozstrzyganie trafień — zawsze serwer.** Klient pokazuje eksplozję dopiero po zdarzeniu
  ze strumienia niezawodnego; unika fantomowych trafień.

## Pokoje i przepływ rozgrywki

- Ekran tytułowy dostaje pozycję „Multiplayer" (stylistyka spójna z obecnymi ekranami
  canvasowymi), a pod nią dwie akcje:
  - **Załóż pokój**: klient łączy się z serwerem, dostaje 4-znakowy kod (alfabet bez
    mylących znaków typu `0/O`, `1/I`), wyświetla go i czeka. Założyciel wybiera planszę
    startową 1–35 jak w solo.
  - **Dołącz**: gracz wpisuje kod, klient dołącza do pokoju.
- Start zatwierdza założyciel Enterem, gdy obaj gracze są w pokoju. Serwer ładuje planszę,
  odlicza „STAGE X", rusza pętla gry.
- Gracz 1 (założyciel) — żółty czołg, gracz 2 — zielony; punkty startowe po obu stronach
  orła jak w oryginalnym Battle City. Punkty i życia liczone osobno (osobne liczniki w HUD);
  power-up zbiera ten, kto pierwszy dojedzie.
- Między planszami ekran podsumowania z dwiema kolumnami wyników; gra prowadzi wspólnie
  przez wszystkie 35 plansz. Koniec gry: orzeł zniszczony albo obaj gracze bez żyć.
- **Pauza**: Enter wysyła żądanie do serwera — serwer zatrzymuje tick, obaj gracze widzą,
  kto spauzował; każdy może wznowić.
- Pokój żyje do rozłączenia obu graczy; pokoje, do których nikt nie dołączył w 10 minut,
  są sprzątane.

## Obsługa błędów

- **Zerwanie połączenia gracza**: serwer wykrywa ciszę (~3 s bez datagramów wejścia) lub
  zamknięcie sesji. Gra pauzuje automatycznie, pokój czeka 60 s. Klient przy dołączeniu
  dostał token sesji — reconnect z tokenem przywraca miejsce, serwer dosyła pełny stan
  strumieniem niezawodnym. Po limicie drugi gracz wybiera: menu albo dokończenie planszy
  solo (znika tylko czołg rozłączonego).
- **Desynchronizacja predykcji** nie jest stanem błędu — mechanizm uzgadniania obsługuje ją
  z definicji (klient zawsze przyjmuje stan serwera).
- **Padnięcie serwera**: klient pokazuje „Utracono połączenie z serwerem" i wraca do ekranu
  tytułowego. Bez persystencji pokoi (YAGNI — gra arcade).
- **Błędy dołączania**: zły kod → „Pokój nie istnieje"; pełny → „Pokój jest pełny";
  niezgodna wersja → „Zaktualizuj grę (odśwież stronę)".
- **Walidacja wejść**: serwer odrzuca ticki z przyszłości i starsze niż bufor, ignoruje
  zniekształcone datagramy, limituje tempo pakietów na sesję.

## Strategia migracji i testowanie

Port JS → Rust moduł po module: stałe → plansze → ruch/kolizje → pociski → power-upy →
AI wrogów → cykl planszy. Wierność portu zapewniają:

1. **Port istniejących testów.** 17 plików testów w `tests/` opisuje dzisiejsze zachowanie —
   każdy test logiki przenosimy do testów jednostkowych `tank-core` jako specyfikację
   zgodności.
2. **Złote replaye.** Do wersji JS dodajemy tymczasowy rejestrator: seed RNG + sekwencja
   wejść + hash stanu co N ticków z kilku sesji. Rdzeń Rust odtwarza te same wejścia z tym
   samym seedem i musi wyprodukować identyczne hashe. Wyłapuje subtelne rozjazdy (kolejność
   iteracji, zaokrąglenia) niewidoczne dla testów jednostkowych.

Testy nowego kodu:

- `tank-core`: determinizm (dwie symulacje, ten sam seed i wejścia → identyczne hashe);
  roundtrip serializacji migawek (koduj → dekoduj → identyczny stan).
- `tank-server`: logika pokoi (kody, dołączanie, pełny pokój, timeout) bez prawdziwej sieci;
  jeden test integracyjny z prawdziwym połączeniem WebTransport na localhost.
- Klient: testy renderera/inputu/ekranów zostają; logikowe testy JS usuwane wraz
  z zastępowanymi modułami (treść żyje dalej w testach Rust).
- Predykcja: test ze sztucznym opóźnieniem i gubieniem datagramów — korekta pozycji nigdy
  nie przekracza założonego progu przy RTT do 150 ms.

## Toolchain

Projekt przestaje być „zero kroku budowania" — świadomy koszt wybranej architektury.
`cargo build` dla serwera, `wasm-pack build` dla rdzenia klienta; skrypty npm
(`npm run build:wasm`, `npm run server`) jako jedyne punkty wejścia. README wymaga
aktualizacji o nowe wymagania (Rust toolchain, wasm-pack) i instrukcję uruchomienia
serwera.

## Poza zakresem etapu 1

- Tryb versus (etap 2 — osobny spec).
- Więcej niż 2 graczy w pokoju.
- Publiczna lista pokoi, matchmaking, konta, rankingi.
- Ochrona przed cheatami ponad walidację wejść na serwerze.
- Persystencja stanu gry po padnięciu serwera.
- Wdrożenie produkcyjne serwera (hosting, TLS/certyfikaty dla QUIC) — decyzje wdrożeniowe
  zapadną przy planie implementacji; w developmencie serwer działa na localhost
  z certyfikatem self-signed.

## Kryteria sukcesu

- Dwóch graczy w dwóch przeglądarkach przechodzi wspólnie co najmniej jedną planszę
  z wrogami AI, power-upami i niszczeniem terenu.
- Własny czołg reaguje na wejście w tej samej klatce (predykcja), przy RTT do 150 ms
  korekty pozycji są wizualnie niezauważalne.
- Pakiet wejścia ≤ 16 bajtów, typowa migawka ≤ 120 bajtów.
- Gra solo działa jak dotychczas (na rdzeniu WASM), wszystkie przeniesione testy przechodzą,
  złote replaye dają identyczne hashe w JS i Rust.
- Rozłączenie i powrót gracza w ciągu 60 s przywraca grę bez utraty stanu.
