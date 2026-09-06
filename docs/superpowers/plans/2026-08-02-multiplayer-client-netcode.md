# Netcode klienta multiplayer — Implementation Plan (etap C)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Podłączyć przeglądarkowego klienta Tank 1990 do `tank-server`, zapewnić natychmiastową predykcję własnego czołgu i pocisków, interpolację pozostałego świata, pełny przepływ pokoju/reconnect oraz dwuosobowy HUD i ekrany co-opu.

**Architecture:** JavaScript odpowiada za WebTransport, zegar klienta, kolejki zdarzeń i maszynę ekranów; ręczne kodowanie/odkodowanie protokołu oraz dokładny ruch przewidywanego gracza pozostają we wspólnym `tank-core` skompilowanym do WASM. `MultiplayerSession` składa transport, model autorytatywny, bufor migawek i `PredictionController`; renderer zawsze dostaje zwykły snapshot widoku zgodny z interfejsem gry solo. Klient przewiduje wyłącznie własny czołg i pociski, natomiast drugiego gracza, AI i ich pociski rysuje około 33 ms w przeszłości (jedna migawka 30 Hz).

**Tech Stack:** Rust stable (edition 2021), wasm-bindgen + serde-wasm-bindgen z etapu A, czysty JavaScript ES modules, WebTransport API, Node.js `node:test`, `wasm-pack`; bez nowych zależności npm.

**Spec:** `docs/superpowers/specs/2026-07-31-multiplayer-coop-design.md`

**Stan 2026-09-05:** Etapy A/B są zaimplementowane. Etap C startuje z `5e16730`, zawierającego poprawkę obsady lobby z PR #2. Poniższe korekty wynikają z porównania przykładów planu z działającym backendem i są wiążące także tam, gdzie historyczny przykład kodu poniżej wymaga dostosowania.

## Poprawki po próbach dwóch graczy 2026-09-06

- Stałe dodatkowe 100 ms bufora powodowało widoczny lag nawet na localhost. Domyślny
  bufor skrócono do jednej migawki 30 Hz (około 33 ms). Przy utracie migawki obcy świat
  może zatrzymać się na brzegu bufora; nie ekstrapolujemy cudzych trafień ani ruchu.
  Historyczne przykłady z 100 ms poniżej opisują poprzedni wariant.
- Potwierdzony własny pocisk był rysowany tylko z ostatniej migawki, więc cofał się
  względem predykcji i poruszał schodkowo w 30 Hz. Widok przesuwa go do checkpointu
  predykcji; obie listy własnych pocisków dostają tę samą część klatki, najwyżej jeden
  dodatkowy tick. Usunięcie przez serwer jest natychmiastowe; pauza zeruje ten czas.
- Współgracz zatrzymuje pocisk i otrzymuje blokadę ruchu/obrotu bez utraty życia,
  z zachowanym strzelaniem. Czas to średnie 200 / 0,75 klatek NES (około 4,44 s)
  w obecnym modelu timerów, nie emulacja fazy każdej klatki NES. Kolejne trafienia nie
  przedłużają blokady; hełm chroni, a pojawiający się czołg nie jest celem.
  Istniejąca flaga frozen przenosi blokadę do predykcji i sygnalizuje ją miganiem.

Po decyzji użytkownika o niewprowadzaniu ekstrapolacji obcego świata pozostaje bufor
około 33 ms oraz istniejące częstotliwości 60 Hz / 30 Hz. Interpolacja wyznacza odstępy
według ticków serwera; czas odbioru kotwiczy pierwszą próbkę i odbudowę bufora po
przerwie przekraczającej jego zapas. Poprzednie próbki nie są przepisywane, odczyt jest
czysty, a brak przyszłej próbki zatrzymuje pozycję bez zgadywania ruchu. Dodatkowy margines
wejść zmniejszono z dwóch do jednego ticka; część zależna od RTT pozostaje.

## Global Constraints

- Transport multiplayer to wyłącznie WebTransport (QUIC); nie dodajemy fallbacku WebSocket/WebRTC. Starsze Safari bez WebTransport zachowuje działające solo i pokazuje czytelny brak obsługi multiplayer.
- Serwer pozostaje autorytatywny: klient nigdy nie rozstrzyga trafienia, wyniku, życia, bonusu, zniszczenia terenu ani końca planszy.
- Tick wejścia klienta: stałe 60 Hz (`TICK_MS = 1000 / 60`); migawki serwera: 30 Hz; render: `requestAnimationFrame`.
- Datagram wejścia musi mieć **≤ 16 bajtów**, typowa migawka po rozszerzeniu tego planu musi mieć **≤ 120 bajtów**; oba limity mają pozostać testami Rust.
- Interpolacja obcego świata używa opóźnienia `INTERPOLATION_MS = 1000 / 30`; przy RTT do 150 ms surowa korekta własnej pozycji ma pozostać poniżej `MAX_RAW_CORRECTION_PX = 4`, a pojedynczy krok wygładzania poniżej `MAX_VISUAL_STEP_PX = 1`.
- Historia predykcji przechowuje `HISTORY_TICKS = 64`; starsza migawka jest ignorowana, a luka większa niż bufor kończy się twardym przyjęciem stanu serwera.
- Protokół pozostaje binarny i ręcznie pakowany; serde nie koduje danych sieciowych. Serde-wasm-bindgen może mapować już odkodowane struktury Rust na obiekty JS na granicy WASM.
- Maksymalnie 2 graczy, slot 0 to założyciel/żółty czołg, slot 1 to dołączający/zielony czołg.
- Cisza wejściowa około 3 s pauzuje grę po stronie serwera; token sesji pozwala na reconnect przez 60 s. Token żyje tylko w `sessionStorage`, nie w `localStorage`.
- Solo nadal używa `GameCore` z etapu A i musi przejść bez zmian: `cargo test --manifest-path crates/tank-core/Cargo.toml --test replays`, `npm run build:wasm`, `npm test`.
- Komentarze w kodzie i komunikaty commitów po polsku; identyfikatory po angielsku.
- Poza zakresem: versus, matchmaking, konta, ranking, persystencja pokoju po padnięciu serwera, wdrożenie TLS/QUIC produkcyjne i obsługa więcej niż dwóch graczy.

## Korekty wykonawcze po przeglądzie 2026-09-05

1. **T1/T2/T6 — zegar sieci.** Dodaj `C_PING = 0x18`, `S_PONG = 0x8E` i wiadomości `{nonce: u32}` kodowane ręcznie. Hub odpowiada po Hello także poza pokojem. `NetCodec.ping(nonce)` i `{type:'pong',nonce}` pozwalają mierzyć RTT bez zależności od opcjonalnego API przeglądarki. Pomiar rozpoczyna się w lobby, ponawiany nie częściej niż co 500 ms; sesja ma najwyżej jedną oczekującą sondę i skończony timeout. Sondy kończą się wraz z transportem. Wersja protokołu pozostaje 1 przed wydaniem pierwszego klienta; serwer i WASM trzeba budować razem.
2. **T1/T2/T3 — pełny stan ruchu.** `SnapTank` otrzymuje też `slide_dir: u8` (2 bity) i `slide_ticks: u8` (4 bity, 0 oznacza brak poślizgu; 1–15 oznacza pozostałe kroki 60 Hz). Konwersja serwera zaokrągla pozostały czas do najbliższego ticku. Uzupełnij wszystkie konstruktory i camelCase DTO. Pozwala to resetować poślizg bez zgadywania. Migawka 6 czołgów/8 pocisków/1 bonusu nadal musi zmieścić się w 120 B. Timery predykcji aktualizuj PO ruchu, jak `game::tick`; blokery odwzorowują migotanie i zasady `move_tank`.
3. **T3/T5/T6/T9 — jedna semantyka ticka.** `Full.tick` i `Snapshot.tick` to stan PRZED wejściem o tym numerze. Wejście N prowadzi do checkpointu N+1. Wszystkie porównania u32 używają arytmetyki modularnej (różnica poniżej 2^31), także sortowanie i odrzucanie starych migawek. Reconciliation odtwarza wejścia od N włącznie. Restart planszy, pauza/wznowienie, reconnect i resync czyszczą stare wejścia oraz próbki. Zastąp błędne `Math.max` i `entry.tick > snapshot.tick` w przykładach.
4. **T6/T9 — wejścia mieszczą się w oknie.** Zastąp stały lead=4 estymacją `ceil(RTT/TICK_MS)+1` względem ticka ostatniej migawki i czasu od jej odebrania. Nie pozwalaj lokalnemu licznikowi dryfować po stallu serwera. Numeruj redundantne ramki według rzeczywistych ticków, wypełniaj luki neutralnym wejściem i nie odtwarzaj strzału z luki. Mierzone RTT wraz z opóźnioną migawką ma dać wejście w oknie serwera `[tick,tick+8]`. Test 150 ms musi egzekwować to okno i rzeczywistą semantykę serwera, a nie przesuwać serwer dopiero po odebraniu wejścia. Próg korekty dotyczy scenariusza testowego; nie jest gwarancją dla nieprzewidywalnych kolizji z obcym graczem.
5. **T2/T4 — framing i lifetime.** Reader oddaje kompletną ramkę od razu: test dzieli przykład po 2 bajtach, nie po 3. Zmień błędne polecenie cargo z dwoma filtrami na `cargo test -p tank-core proto::`. Transport jest jednorazowy, ma skończone timeouty połączenia/zapisu, sprząta readery/writery/codec oraz emituje pojedyncze zakończenie także przy EOF/błędzie. Zdarzenia po close są ignorowane; kolejka datagramów nie narasta przy wolnym writerze. Reliable ma ograniczone backpressure, odrzucenia Promise są obsługiwane.
6. **T3/T5 — reconciliation obejmuje także właściwości czołgu.** Zgodna pozycja nie zwalnia z aktualizacji tier/shield/slide i zniknięcia/respawnu. Twardy reset zeruje korektę. Powtórzenie wejść nie duplikuje przewidywanych pocisków. Potwierdzone własne pociski pochodzą z najnowszego stanu, obce z interpolacji. Przewidywany pocisk usunięty po potwierdzeniu nie może wrócić po autorytatywnym trafieniu. Bonusy i teren z reliable muszą być widoczne także gdy bufor zawiera starsze migawki. `Full` resetuje efekty, kolejki i predykcję także przy braku lokalnego czołgu. Krok wygładzania liczony jest raz na klatkę renderowania, nie przy wielokrotnym odczycie widoku. Słyszalność własnego strzału jest natychmiastowa, bez ponownego odtwarzania przy replayu.
7. **T6/T7 — handshake i cykl sesji.** `connect()` kończy się dopiero po Welcome (i ustaleniu czy token przywrócił slot); `Room.slot` jest źródłem przypisania nowego gracza. Zapis/odczyt sessionStorage może się nie udać. Reconnect obejmuje lobby i wszystkie aktywne fazy pokoju, ma absolutny deadline 60 s; świeży token zamiast żądanego oznacza utratę poprzedniej sesji. Nowy transport ma nowy reader kodeka. Leave wysyła `C_LEAVE` przed zamknięciem z ograniczonym czasem, unieważnia stare callbacki/timery i zeruje stan. Błędy oraz anulowanie connect nie mogą później utworzyć pokoju. Guard przed Full dotyczy także pause/stageCleared/gameOver. Gone jest dostępne wyłącznie gdy da się kontynuować grę.
8. **T7/T8 — kompatybilne sterowanie i layout.** Na title strzałki góra/dół nadal wybierają planszę solo; lewo/prawo wybiera START/MULTIPLAYER, Enter zatwierdza. Menu multiplayer używa góra/dół. Podpowiedź wyboru jest widoczna. Ekran kodu ignoruje akcje W/S/M jako nawigację/wyciszenie podczas wpisywania liter. Tekst jest opróżniany w każdym kroku i ograniczony pojemnością. Tally używa mapy rodzajów wrogów 0=BASIC,1=FAST,2=POWER,3=ARMOR (sprawdź protokół). Komunikaty są zawijane do 256 px, HUD oraz dwie kolumny mieszczą się w ekranie. Dodaj rzeczywisty sprite `hud-player-green`.
9. **T8/T9 — start solo bez backendu i ciche testy.** Konfigurację multiplayer pobieraj dopiero przy wejściu do tego trybu. Niedostępny hash/serwer nie może blokować solo. Jawny `?server=` ma pierwszeństwo; hash domyślnego serwera nie może być bezwarunkowo stosowany do innego endpointu. Przed każdym testem przeglądarkowym wycisz audio na title; automatyczny harness nie tworzy AudioContext. W README rozróżnij wsparcie WebTransport od wsparcia pinowania certyfikatu developerskiego, opierając się na wykrywaniu funkcji i rzeczywistych testach.

## Kontrakty końcowej implementacji (2026-09-06)

Lokalna macierz po poprawce publikowanego URL: Rust 357/357, replaye 2/2,
JS 373/373, netcode 121/121; formatowanie i whitespace czyste. WASM zbudowany
po zgodzie na zapis cache poza sandboxem, z zastanymi ostrzeżeniami narzędzi.
Clippy `-D warnings` nie przechodzi z powodu wcześniejszego długu `tank-core`.

Poniższe rozstrzygnięcia uzupełniają korekty wykonawcze i mają pierwszeństwo przed
historycznymi próbkami kodu w zadaniach. Próbki pokazują pierwotny zamiar, nie aktualne
sygnatury API ani kompletny kod do ponownego wdrożenia.

- Rzeczywista prędkość gracza to 0,75 px/tick. Przykładowe 0,8 jest błędem opisu;
  nie zmieniono fizyki solo/serwera. Flagi shield/frozen/blinking pozostają do kolejnej
  aktualizacji autorytatywnej; boolean wire nie daje czasu wygaśnięcia. Poślizg ma
  jawne `slideDir/slideTicks`, a timery zmieniają się po ruchu.
- Spekulacyjne pociski mają TTL 64 ticki, z wcześniejszym usunięciem po potwierdzeniu
  lub wyjściu poza pole. Przykładowe 12 ticków nie pokrywa RTT150 i utraty migawki.
  Obowiązuje limit tier i najnowsza liczba własnych autorytatywnych pocisków.
- `PredictionController.start(tick,tank,authoritativeBullets)` rozpoczyna epokę;
  `tick(tick,frame,remoteTanks)` konsumuje dokładnie bieżący checkpoint i tylko tutaj
  emituje zdarzenie przewidzianego strzału. `reconcile({tick,localTank,authoritativeBullets})`
  odtwarza wejścia od N włącznie bez zdarzeń audio. `view()` jest odczytem, a
  `advanceRender()` przesuwa korektę raz na render. `clear()` zwalnia rdzeń.
- `NetworkState` rozdziela najnowszy własny stan i opóźniony świat obcy. `checkpointTick`
  jest źródłem numeracji dla sesji. `resetTimeline()` zwraca autorytatywny checkpoint;
  `reset()` czyści stan, `dispose()` zwalnia predykcję. Reliable teren/bonusy zachowują
  pierwszeństwo przed starymi migawkami. Full resetuje epokę także bez lokalnego czołgu.
- Reliable Fx ma `{type:'fx',tick,shooterIds,effects,sounds}`; `sounds` nie zawiera shoot.
  Faktycznie wykonane strzały serwera są identyfikowane po owner/tick wejścia, więc
  lokalny natychmiastowy dźwięk nie jest powtarzany po potwierdzeniu. Najwyżej 64
  nierozliczone tożsamości pozostają w pamięci; po nasyceniu nowy dźwięk czeka na reliable.
  Późniejszy tick uporządkowanego Fx zamyka starsze przewidywania; snapshot tego nie robi.
  Modularna granica rozliczonych strzałów przeżywa pause/resync i znika przy Full/reset/dispose.
  Syntetyczny Fx startu planszy ma tick N-1, Full/StageStart checkpoint N. Kolejność
  startu zapewnia Full przed Fx, aby nie zgubić zdarzenia rozpoczęcia planszy.
- Transport jest jednorazowy i posiada świeży reader/kodek. `sendInput`/`sendReliable`
  zwracają `Promise<boolean>`; `false` oznacza niedostarczony zapis. Zamknięcie oraz
  błędy writerów kończą transport raz i sprzątają oczekiwania, także przy powolnym I/O.
- Sesja mierzy RTT przez Ping/Pong i po ponad 250 ms bez świeżej migawki wstrzymuje
  ekstrapolację i wejścia do nowej kotwicy. Nie zmienia przez to fazy autorytatywnej na pause.
  Resync usuwa zaległe shoot; rzeczywisty tick steruje neutralnym catch-up i redundancją.
  `connect()` czeka na Welcome i zwraca `{restored}`; Room.slot przypisuje nowego gracza.
  Token jest przechowywany wyłącznie w sessionStorage pod znormalizowanym endpointem,
  bez fallbacku do wcześniejszego wspólnego klucza. Reconnect ma absolutny deadline 60 s.
- Pause jest niezależne od fazy cleared: status podsumowania ma `rows,paused,bySlot`.
  Enter może wznowić istniejącą pauzę tally, ale nie może rozpocząć nowej pauzy podczas
  aktywnego odliczania. Po Pause(false) tally pozostaje do StageStart; dotyczy to także
  powrotu po reconnect i ContinueSolo po utracie partnera.
- Tally ma osobne enum 0=BASIC,1=FAST,2=POWER,3=ARMOR, sprawdzane wspólnym fixture
  rzeczywistego Room/Rust/WASM/UI. Enum rodzaju czołgu nadal ma 0=Player i 1..4=wrogowie.
  HUD online mieści liczby do 255, pomijając dekoracyjną ikonę przy wielu cyfrach.
  To zakres prezentacji: obecny wire `PlayerStats.lives` jest signed i8, a producent
  ogranicza wartość do [-128,127]; test HUD z 255 nie dowodzi roundtripu 255 żyć.
  Wynik może pokazywać ostatnich sześć cyfr. Gałąź HUD solo pozostaje bez zmian.
- Końcowa poprawka klienta: `connect()` wymaga zarówno Welcome, jak i zakończenia
  zapisu Hello przez transport. Ping, wejścia i komendy czekają na oba warunki;
  anulowanie/błąd/timeout unieważniają późne zakończenie. GameOver/StageCleared
  zerują harmonogram i predykcję, ale zachowują poprzedzające reliable Fx do drain/renderu.
  Wiek efektu jest nieujemny także przy receipt późniejszym od timestampu rAF;
  renderer ogranicza indeks do istniejących klatek, a wyjątek draw pozostaje widoczny
  i nadal planuje następny rAF. Gąsienice/spawn używają czasu prezentacji bez wygaszania
  autorytatywnych flag. Pauza online pokazuje autora 1P/2P.
  Ekrany odbierają `input.consumeTextEdits()` (uporządkowane znaki i `Backspace`,
  najwyżej 32 zdarzenia na krok, nadmiar odrzucany); edycja nadal ogranicza kod do 4 znaków.
  Historyczne `consumeText()` pozostaje odczytem maksymalnie 4 liter bez operacji edycji.
- Bootstrap używa leniwej konfiguracji z `js/multiplayer.js` i wspólnej pętli z
  `js/client-runtime.js`. Jawny `?server=` ma pierwszeństwo, pin jest używany tylko
  dla dokładnie pasującego znormalizowanego URL z dev-cert-hash.json. Solo nie wymaga
  backendu/hashu. Main odtwarza wyłącznie `drainSounds()` online, bez dodatkowych zdarzeń
  z tick/view, i konsumuje mute jako literę podczas wpisywania kodu.
- Test RTT korzysta z rzeczywistej sesji, kodeka wejść i dwóch rdzeni WASM oraz jawnego
  modelu kontraktu prywatnego Rust InputBuffer; nie uruchamia Room ani przeglądarki.
  Serwer wykonuje 600 niezależnych kroków 60 Hz, straty dotyczą co dziesiątego datagramu
  osobno w obu kierunkach. Progi ≤4/≤1 px dotyczą kontrolowanego ruchu własnego gracza;
  nie gwarantują zachowania przy arbitralnych kolizjach z obcym światem. Gdy normalna
  korekta wynosi zero, osobny test diagonalny rzeczywiście ćwiczy jej wygaszanie.

- Rzeczywista kontrola przeglądarki wykazała, że `localhost` może rozwiązać się do IPv6
  mimo serwera zbindownanego wyłącznie na IPv4. `write_cert_hash` publikuje zatem rzeczywisty
  SocketAddr/port (IPv6 w nawiasach), a wildcard zamienia na loopback tej samej rodziny.
  Nie zmienia to pinu, weryfikacji TLS ani domyślnego bind 127.0.0.1.

Status wykonania: zadania 1–8 zaimplementowane i po przeglądach poszczególnych zadań.
Task 9 domyka test deterministyczny, lokalną macierz i dokumentację. Ręczny smoke dwóch
okien jest osobną bramką; niezaznaczony krok 4 nie jest potwierdzony testami Node/Rust.
Końcowy przegląd całej gałęzi i PR pozostają zadaniem kontrolera. Brak workflow CI.

## Struktura plików

```text
crates/tank-core/src/
  proto/messages.rs          MODYFIKOWANY — tank_id w PlayerStats
  proto/snapshot.rs          MODYFIKOWANY — armor_hits, owner_id i remaining_enemies
  client_prediction.rs       NOWY — ruch własnego czołgu/pocisków na wspólnej fizyce
  wasm_api.rs                MODYFIKOWANY — NetCodec i PredictionCore dla JS
  lib.rs                     MODYFIKOWANY — eksport client_prediction

js/net/
  codec.js                   NOWY — cienki adapter funkcji WASM protokołu
  transport.js               NOWY — jedna sesja WebTransport i jeden strumień bi
  interpolation.js           NOWY — bufor migawek i próbkowanie t-33 ms
  prediction.js              NOWY — historia wejść, uzgadnianie i smoothing korekty
  state.js                   NOWY — autorytatywny model klienta i view dla renderera
  session.js                 NOWY — orkiestracja pokoju, wejść, zdarzeń i reconnect

js/
  input.js                   MODYFIKOWANY — cyfry/Backspace/Escape dla kodu pokoju
  screens.js                 MODYFIKOWANY — title/multiplayer/lobby/reconnecting/coop
  sprites/tanks.js           MODYFIKOWANY — zielony wariant gracza 2
  renderer.js                MODYFIKOWANY — kolor gracza wg slotu i korekta wizualna
  hud.js                     MODYFIKOWANY — dwa liczniki graczy
  main.js                    MODYFIKOWANY — bootstrap sesji i wspólna pętla solo/online

tests/
  net-codec.test.js          NOWY
  net-transport.test.js      NOWY
  net-interpolation.test.js  NOWY
  net-prediction.test.js     NOWY
  net-state.test.js          NOWY
  net-session.test.js        NOWY
  helpers/fake-webtransport.mjs NOWY
  input.test.js              MODYFIKOWANY
  screens.test.js            MODYFIKOWANY
  renderer.test.js           MODYFIKOWANY
  hud.test.js                MODYFIKOWANY

package.json                 MODYFIKOWANY — test:netcode i serve:client
README.md                    MODYFIKOWANY — uruchomienie dwóch klientów i cert hash
```

---

### Task 1: Domknij protokół o dane potrzebne rendererowi i predykcji

Migawka etapu B nie niesie czterech informacji, których klient nie może bezpiecznie odgadnąć: identyfikatora aktualnego czołgu danego slotu, liczby trafień pancernego wroga, właściciela pocisku i liczby wszystkich pozostałych wrogów (aktywnych plus kolejka). Dodajemy je przed wystawieniem protokołu do WASM; nadal mieścimy się w 120 B.

**Files:**
- Modify: `crates/tank-core/src/proto/messages.rs` (`PlayerStats`, `write_stats`, `read_stats`)
- Modify: `crates/tank-core/src/proto/snapshot.rs` (`SnapTank`, `SnapBullet`, `dynamic_from_state`, bit packing)
- Modify: `crates/tank-server/src/room.rs` (`stats_now`/`full_state_for`)

**Interfaces:**
- Consumes: `game::PlayerSlot.tank_id`, `tank::Tank.armor_hits`, `bullet::Bullet.owner_id` z etapów A/B.
- Produces:
  - `PlayerStats { slot: u8, tank_id: u16, score: u32, lives: i8, tier: u8, connected: bool }`
  - `SnapTank.armor_hits: u8`
  - `SnapBullet.owner_id: u16`
  - `Snapshot.remaining_enemies: u8` pakowane na 5 bitach
  - niezmienione `MAX_SNAPSHOT_BYTES = 120` i `PROTOCOL_VERSION = 1` — zmiana trafia przed pierwszym klientem produkcyjnym.

- [x] **Step 1: Napisz failujące testy roundtripu i budżetu**

W testach `proto::messages` uzupełnij konstruktor statystyk i dodaj asercję:

```rust
#[test]
fn statystyki_najpierw_mapuja_slot_na_biezacy_czolg() {
    let msg = ServerMessage::Stats(vec![PlayerStats {
        slot: 1,
        tank_id: 0xBEEF,
        score: 1200,
        lives: 2,
        tier: 1,
        connected: true,
    }]);
    assert_eq!(decode_server(&encode_server(&msg)).unwrap(), msg);
}
```

W `proto::snapshot` uzupełnij fixture i dodaj:

```rust
#[test]
fn snapshot_zachowuje_pancerz_i_wlasciciela_pocisku() {
    let dynamic = Dynamic {
        tanks: vec![SnapTank {
            id: 9, x: 10.0, y: 20.0, kind: 4, dir: 0, moving: true,
            tier: 0, armor_hits: 3, shielded: false, frozen: false,
            blinking: false, flashing: false,
        }],
        bullets: vec![SnapBullet {
            x: 12.0, y: 16.0, dir: 0, power: 2, enemy: false, owner_id: 9,
        }],
        powerups: vec![],
    };
    let out = decode_snapshot(&encode_snapshot(&Snapshot {
        tick: 7, remaining_enemies: 20, dynamic,
    })).unwrap();
    assert_eq!(out.dynamic.tanks[0].armor_hits, 3);
    assert_eq!(out.dynamic.bullets[0].owner_id, 9);
}

#[test]
fn snapshot_zachowuje_liczbe_pozostalych_wrogow() {
    let snapshot = Snapshot { tick: 7, remaining_enemies: 20, dynamic: Dynamic::default() };
    assert_eq!(decode_snapshot(&encode_snapshot(&snapshot)).unwrap().remaining_enemies, 20);
}

#[test]
fn rozszerzona_typowa_migawka_nadal_miesci_sie_w_120_bajtach() {
    let dynamic = fixture_dynamic(6, 8, 1);
    let bytes = encode_snapshot(&Snapshot {
        tick: u32::MAX, remaining_enemies: 20, dynamic,
    });
    assert!(bytes.len() <= MAX_SNAPSHOT_BYTES, "migawka ma {} B", bytes.len());
}
```

- [x] **Step 2: Uruchom testy i potwierdź czerwony stan**

Run: `cargo test -p tank-core proto::`
Expected: FAIL kompilacji — brak pól `tank_id`, `armor_hits`, `owner_id`, `remaining_enemies`.

- [x] **Step 3: Rozszerz struktury i pakowanie bitów**

W `messages.rs`:

```rust
pub struct PlayerStats {
    pub slot: u8,
    pub tank_id: u16,
    pub score: u32,
    pub lives: i8,
    pub tier: u8,
    pub connected: bool,
}

fn write_stats(w: &mut BitWriter, stats: &[PlayerStats]) {
    w.write(stats.len() as u32, 4);
    for s in stats {
        w.write(u32::from(s.slot), 4);
        w.write(u32::from(s.tank_id), 16);
        w.write(s.score, 32);
        w.write((s.lives as i32 as u32) & 0xFF, 8);
        w.write(u32::from(s.tier), 2);
        w.write_bool(s.connected);
    }
}

fn read_stats(r: &mut BitReader<'_>) -> Result<Vec<PlayerStats>, ProtoError> {
    let n = r.read(4)? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(PlayerStats {
            slot: r.read(4)? as u8,
            tank_id: r.read(16)? as u16,
            score: r.read(32)?,
            lives: r.read(8)? as u8 as i8,
            tier: r.read(2)? as u8,
            connected: r.read_bool()?,
        });
    }
    Ok(out)
}
```

Wszystkie konstruktory `Snapshot` w etapie B uzupełnij o `remaining_enemies: enemy_ai::remaining_enemies(&state.spawner, &state.tanks) as u8`. W `snapshot.rs` dopisz pola i zapis/odczyt w tej samej kolejności:

```rust
#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub tick: u32,
    pub remaining_enemies: u8,
    pub dynamic: Dynamic,
}

// po tier
w.write(u32::from(t.armor_hits.min(4)), 3);
// po enemy w pocisku
w.write(u32::from(b.owner_id), 16);

// po ticku Snapshot, przed Dynamic
w.write(u32::from(snap.remaining_enemies.min(31)), 5);

// odczyt czołgu
let tier = r.read(2)? as u8;
let armor_hits = r.read(3)? as u8;

// odczyt pocisku
let enemy = r.read_bool()?;
let owner_id = r.read(16)? as u16;

// po ticku Snapshot, przed read_dynamic
let remaining_enemies = r.read(5)? as u8;
```

`dynamic_from_state` mapuje `armor_hits: t.armor_hits.clamp(0, 4) as u8` i `owner_id: b.owner_id as u16`. `Room::stats_now` mapuje `tank_id: p.tank_id as u16`; zmiana `tank_id` po respawnie musi wyprodukować nowe `S_STATS`.

- [x] **Step 4: Uruchom pełną regresję protokołu, serwera i solo**

Run: `cargo test --workspace && cargo test --manifest-path crates/tank-core/Cargo.toml --test replays`
Expected: PASS; test budżetu raportuje co najwyżej 120 B.

- [x] **Step 5: Commit**

```bash
git add crates/tank-core/src/proto crates/tank-server/src/room.rs
git commit -m "feat(proto): dane renderera i właściciela pocisku w migawce"
```

---

### Task 2: Wystaw protokół Rust do JavaScriptu przez WASM

JS nie implementuje drugiego kodeka. Cienkie API WASM koduje komendy i datagramy, składa ramki niezawodne oraz zwraca odkodowane obiekty z polem `type`.

**Files:**
- Modify: `crates/tank-core/src/wasm_api.rs`
- Create: `js/net/codec.js`
- Create: `tests/net-codec.test.js`
- Modify: `tests/helpers/wasm.mjs`

**Interfaces:**
- Consumes: `proto::input::{InputDatagram, InputFrame, REDUNDANCY}`, `proto::messages::{ClientMessage, ServerMessage, FrameReader, frame}`, `proto::snapshot::decode_snapshot`.
- Produces:
  - WASM `NetCodec`: `new()`, `protocolVersion`, `hello(token?)`, `createRoom(stageIndex)`, `joinRoom(code)`, `setStage(stageIndex)`, `start()`, `togglePause()`, `continueSolo()`, `leave()`, `input(tick, dirs, shoots)`, `pushReliable(chunk)`, `decodeSnapshot(bytes)`.
  - `js/net/codec.js`: `createCodec()` zwracające ten sam interfejs z błędami JS typu `ProtocolError`.
  - Odkodowane wiadomości używają camelCase i discriminantu `type`, np. `{type:'welcome'}`, `{type:'full'}`, `{type:'stats'}`.

- [x] **Step 1: Napisz failujące testy adaptera**

`tests/net-codec.test.js`:

```js
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './helpers/wasm.mjs';
import { createCodec } from '../js/net/codec.js';

before(loadCore);

test('hello jest ramką u16 + ręcznie zakodowanym payloadem', () => {
  const codec = createCodec();
  const bytes = codec.hello(null);
  const payloadLength = (bytes[0] << 8) | bytes[1];
  assert.equal(payloadLength, bytes.length - 2);
  assert.equal(bytes[2], 0x10);
  assert.equal(bytes[3], codec.protocolVersion);
});

test('wejście mieści trzy ticki w najwyżej 16 bajtach', () => {
  const codec = createCodec();
  const bytes = codec.input(100, [1, 0, -1], [1, 0, 0]);
  assert.ok(bytes.length <= 16);
  assert.equal(bytes[0], 0x01);
});

test('reader składa dwie ramki przecięte w dowolnym miejscu', () => {
  const codec = createCodec();
  // Dwie legalne ramki serwera: S_EAGLE i S_GAME_OVER.
  const joined = Uint8Array.of(0, 1, 0x88, 0, 1, 0x8B);
  assert.deepEqual(codec.pushReliable(joined.subarray(0, 2)), []);
  const messages = codec.pushReliable(joined.subarray(2));
  assert.equal(messages.length, 2);
  assert.deepEqual(messages.map((m) => m.type), ['eagle', 'gameOver']);
});

test('zniekształcona migawka daje ProtocolError', () => {
  const codec = createCodec();
  assert.throws(() => codec.decodeSnapshot(Uint8Array.of(0x02)), /ramka urwana/);
});
```

- [x] **Step 2: Uruchom test i potwierdź brak modułu**

Run: `npm run build:wasm && node --test tests/net-codec.test.js`
Expected: FAIL — `ERR_MODULE_NOT_FOUND` dla `js/net/codec.js`.

- [x] **Step 3: Dodaj serializowalne widoki protokołu i `NetCodec`**

W `wasm_api.rs` dodaj prywatne, camelCase struktury `JsServerMessage`, `JsFullState`, `JsDynamic`, `JsPlayerStats` i konwersje `From<ServerMessage>`. Każdy wariant ma `#[serde(tag = "type", rename_all = "camelCase")]`; `SessionToken` i `cells` serializuj jako `serde_bytes`, kody pokoi jako `String::from_utf8_lossy`. `Terrain.changes` mapuj na `{index,tile}`, `Fx.effects` na `{kind,value,x,y}`, `StageCleared.rows` na `{slot,tally,total}`, a statystyki na `{slot,tankId,score,lives,tier,connected}`. Numery `tank.kind`, `powerup.kind` i tally pozostają liczbami mapowanymi dopiero w `state.js`; `Fx.kind` i dźwięki zamień przez zamrożone tablice na nazwy renderera. Kwantowane `Powerup.x/y` zdekwantyzuj przez `dequantize_pos`. `JsSnapshot` zawiera `{tick,remainingEnemies,dynamic}`. `JsSnapTank` i pozostałe typy wejściowe wrappera mają oba derive: `serde::Serialize` i `serde::Deserialize`.

Publiczna klasa:

```rust
#[wasm_bindgen]
pub struct NetCodec {
    reader: crate::proto::messages::FrameReader,
}

#[wasm_bindgen]
impl NetCodec {
    #[wasm_bindgen(constructor)]
    pub fn new() -> NetCodec {
        NetCodec { reader: crate::proto::messages::FrameReader::new() }
    }

    #[wasm_bindgen(getter, js_name = protocolVersion)]
    pub fn protocol_version(&self) -> u8 { crate::proto::PROTOCOL_VERSION }

    pub fn hello(&self, token: Option<Vec<u8>>) -> Result<Vec<u8>, JsValue> {
        let token = match token {
            Some(v) => Some(v.try_into().map_err(|_| JsValue::from_str("token ma mieć 16 bajtów"))?),
            None => None,
        };
        Ok(frame(&encode_client(&ClientMessage::Hello {
            version: crate::proto::PROTOCOL_VERSION,
            token,
        })))
    }

    #[wasm_bindgen(js_name = createRoom)]
    pub fn create_room(&self, stage_index: u8) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::CreateRoom { stage_index }))
    }

    #[wasm_bindgen(js_name = joinRoom)]
    pub fn join_room(&self, code: &str) -> Result<Vec<u8>, JsValue> {
        let raw: [u8; 4] = code.as_bytes().try_into()
            .map_err(|_| JsValue::from_str("kod pokoju ma mieć 4 znaki"))?;
        Ok(frame(&encode_client(&ClientMessage::JoinRoom { code: raw })))
    }

    #[wasm_bindgen(js_name = setStage)]
    pub fn set_stage(&self, stage_index: u8) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::SetStage { stage_index }))
    }

    pub fn start(&self) -> Vec<u8> { frame(&encode_client(&ClientMessage::Start)) }
    #[wasm_bindgen(js_name = togglePause)]
    pub fn toggle_pause(&self) -> Vec<u8> { frame(&encode_client(&ClientMessage::TogglePause)) }
    #[wasm_bindgen(js_name = continueSolo)]
    pub fn continue_solo(&self) -> Vec<u8> { frame(&encode_client(&ClientMessage::ContinueSolo)) }
    pub fn leave(&self) -> Vec<u8> { frame(&encode_client(&ClientMessage::Leave)) }

    pub fn input(&self, tick: u32, dirs: Vec<i8>, shoots: Vec<u8>) -> Result<Vec<u8>, JsValue> {
        if dirs.len() != REDUNDANCY || shoots.len() != REDUNDANCY {
            return Err(JsValue::from_str("wejście wymaga trzech ramek"));
        }
        let mut frames = [InputFrame::default(); REDUNDANCY];
        for i in 0..REDUNDANCY {
            frames[i] = InputFrame {
                dir: if dirs[i] < 0 { None } else { Dir::from_u8(dirs[i] as u8) },
                shoot: shoots[i] != 0,
            };
        }
        Ok(encode_input(&InputDatagram { tick, frames }))
    }

    #[wasm_bindgen(js_name = pushReliable)]
    pub fn push_reliable(&mut self, chunk: &[u8]) -> Result<JsValue, JsValue> {
        self.reader.push(chunk).map_err(proto_js_error)?;
        let mut out = Vec::new();
        while let Some(payload) = self.reader.next() {
            out.push(JsServerMessage::from(decode_server(&payload).map_err(proto_js_error)?));
        }
        serde_wasm_bindgen::to_value(&out).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen(js_name = decodeSnapshot)]
    pub fn decode_snapshot_js(&self, bytes: &[u8]) -> Result<JsValue, JsValue> {
        let value = JsSnapshot::from(decode_snapshot(bytes).map_err(proto_js_error)?);
        serde_wasm_bindgen::to_value(&value).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}
```

`proto_js_error` zwraca `JsValue::from_str(&error.to_string())`. Pozostałe warianty `JsServerMessage` mapują wszystkie pola `ServerMessage` bez pomijania: welcome, room, peer, stageStart, full, terrain, powerup, fx, eagle, stats, stageCleared, gameOver, pause, error.

- [x] **Step 4: Dodaj cienki adapter JS**

`js/net/codec.js`:

```js
import { NetCodec } from '../../pkg/tank_core.js';

export class ProtocolError extends Error {
  constructor(cause) {
    super(String(cause?.message ?? cause));
    this.name = 'ProtocolError';
  }
}

export function createCodec() {
  const wasm = new NetCodec();
  const call = (fn) => {
    try { return fn(); } catch (error) { throw new ProtocolError(error); }
  };
  return {
    get protocolVersion() { return wasm.protocolVersion; },
    hello: (token) => call(() => wasm.hello(token)),
    createRoom: (stage) => call(() => wasm.createRoom(stage)),
    joinRoom: (code) => call(() => wasm.joinRoom(code)),
    setStage: (stage) => call(() => wasm.setStage(stage)),
    start: () => wasm.start(),
    togglePause: () => wasm.togglePause(),
    continueSolo: () => wasm.continueSolo(),
    leave: () => wasm.leave(),
    input: (tick, dirs, shoots) => call(() => wasm.input(
      tick, Int8Array.from(dirs), Uint8Array.from(shoots),
    )),
    pushReliable: (chunk) => call(() => wasm.pushReliable(chunk)),
    decodeSnapshot: (bytes) => call(() => wasm.decodeSnapshot(bytes)),
    free: () => wasm.free(),
  };
}
```

- [x] **Step 5: Uruchom testy Rust, WASM i JS**

Run: `cargo test --workspace && npm run build:wasm && node --test tests/net-codec.test.js && npm test`
Expected: PASS.

- [x] **Step 6: Commit**

```bash
git add crates/tank-core/src/wasm_api.rs js/net/codec.js tests/net-codec.test.js tests/helpers/wasm.mjs
git commit -m "feat(client): kodek protokołu z Rust dostępny w WASM"
```

---

### Task 3: Predykcja własnego czołgu i pocisków na fizyce Rust

`PredictionCore` nie uruchamia lokalnego AI i nie rozstrzyga kolizji pocisków z celami. Trzyma autorytatywną planszę, własny czołg, obce czołgi jako blokery oraz efemeryczne własne pociski. Ruch wywołuje istniejące `tank::move_tank`, więc sterowanie solo i online ma identyczną geometrię.

**Files:**
- Create: `crates/tank-core/src/client_prediction.rs`
- Modify: `crates/tank-core/src/lib.rs`
- Modify: `crates/tank-core/src/wasm_api.rs`
- Create: `js/net/prediction.js`
- Create: `tests/net-prediction.test.js`

**Interfaces:**
- Consumes: `level::Level`, `tank::{create_tank, move_tank, Tank}`, `proto::snapshot::{SnapTank, Dynamic}`, `TICK_MS`.
- Produces:
  - Rust `ClientPrediction::{new, set_cells, reset, step, view}`.
  - WASM `PredictionCore(cells, tankId)`: `reset(tick,tank,keepBullets)`, `clearPlayer(tick,keepBullets)`, `step(dir,shoot,remoteTanks)`, `setCells(cells)`, `view()`.
  - JS `createPredictionController({core, historyTicks=64, correctionFrames=6})`: `start`, `tick`, `reconcile`, `applyTerrain`, `view`, `clear`.

- [x] **Step 1: Napisz failujące testy rdzenia predykcji**

W `client_prediction.rs` zacznij od testów:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Dir;
    use crate::proto::snapshot::SnapTank;

    fn player(x: f64, y: f64) -> SnapTank {
        SnapTank {
            id: 1, x, y, kind: 0, dir: Dir::Up as u8, moving: false,
            tier: 0, armor_hits: 1, shielded: false, frozen: false,
            blinking: false, flashing: false,
        }
    }

    #[test]
    fn ruch_wolny_od_scian_jest_taki_jak_move_tank() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(10, &player(64.0, 64.0), false);
        p.step(Some(Dir::Right), false, &[]);
        assert_eq!(p.tick(), 11);
        assert!((p.view().tank.unwrap().x - (64.0 + 0.8)).abs() < 1e-9);
    }

    #[test]
    fn obcy_czolg_blokuje_predykowany_ruch() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        let blocker = SnapTank { id: 2, x: 80.0, y: 64.0, ..player(0.0, 0.0) };
        for _ in 0..10 { p.step(Some(Dir::Right), false, &[blocker]); }
        assert!(p.view().tank.unwrap().x <= 64.0);
    }

    #[test]
    fn strzal_pojawia_sie_w_tym_samym_ticku() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        p.step(None, true, &[]);
        assert_eq!(p.view().bullets.len(), 1);
        assert_eq!(p.view().bullets[0].owner_id, 1);
    }
}
```

- [x] **Step 2: Uruchom test i potwierdź brak modułu**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml client_prediction`
Expected: FAIL kompilacji — brak `client_prediction`.

- [x] **Step 3: Zaimplementuj minimalny rdzeń predykcji**

`client_prediction.rs`:

```rust
use crate::constants::{FIELD_PX, TICK_MS};
use crate::geom::{dir_vec, Dir};
use crate::level::Level;
use crate::proto::snapshot::{SnapBullet, SnapTank};
use crate::tank::{create_tank, move_tank, Kind, Side, Tank};

#[derive(Clone, Debug)]
pub struct PredictionView {
    pub tick: u32,
    pub tank: Option<SnapTank>,
    pub bullets: Vec<SnapBullet>,
}

pub struct ClientPrediction {
    tick: u32,
    tank_id: u16,
    level: Level,
    tank: Option<Tank>,
    bullets: Vec<(SnapBullet, u8)>,
}

impl ClientPrediction {
    pub fn new(cells: Vec<u8>, tank_id: u16) -> Self {
        assert_eq!(cells.len(), 676, "plansza predykcji ma mieć 676 kafli");
        Self { tick: 0, tank_id,
            level: Level { stage: 0, cells, wall_cells: Vec::new() },
            tank: None, bullets: Vec::new() }
    }

    pub fn tick(&self) -> u32 { self.tick }
    pub fn set_cells(&mut self, cells: Vec<u8>) {
        assert_eq!(cells.len(), 676, "plansza predykcji ma mieć 676 kafli");
        self.level.cells = cells;
    }

    pub fn reset(&mut self, tick: u32, snap: &SnapTank, keep_bullets: bool) {
        self.tick = tick;
        self.tank_id = snap.id;
        let mut tank = create_tank(u32::from(snap.id), Side::Player, Kind::Player,
            snap.x, snap.y, Dir::from_u8(snap.dir).unwrap_or(Dir::Up));
        tank.tier = snap.tier;
        tank.moving = snap.moving;
        tank.armor_hits = i32::from(snap.armor_hits);
        tank.shield_ms = if snap.shielded { TICK_MS * 2.0 } else { 0.0 };
        tank.frozen_ms = if snap.frozen { TICK_MS * 2.0 } else { 0.0 };
        tank.spawn_blink_ms = if snap.blinking { TICK_MS * 2.0 } else { 0.0 };
        self.tank = Some(tank);
        if !keep_bullets { self.bullets.clear(); }
    }

    pub fn clear_player(&mut self, tick: u32, keep_bullets: bool) {
        self.tick = tick;
        self.tank = None;
        if !keep_bullets { self.bullets.clear(); }
    }

    pub fn step(&mut self, dir: Option<Dir>, shoot: bool, remote: &[SnapTank]) {
        let Some(player) = self.tank.take() else { self.tick = self.tick.wrapping_add(1); return };
        let mut tanks = vec![player];
        for snap in remote.iter().filter(|t| t.id != self.tank_id && !t.blinking) {
            let side = if snap.kind == 0 { Side::Player } else { Side::Enemy };
            let kind = match snap.kind { 0 => Kind::Player, 1 => Kind::Basic, 2 => Kind::Fast,
                3 => Kind::Power, _ => Kind::Armor };
            tanks.push(create_tank(u32::from(snap.id), side, kind, snap.x, snap.y,
                Dir::from_u8(snap.dir).unwrap_or(Dir::Up)));
        }
        crate::tank::update_timers(&mut tanks[0], TICK_MS);
        tanks[0].move_dir = dir;
        move_tank(&mut tanks, &self.level, 0, TICK_MS);
        let bullet_limit = if tanks[0].tier >= 2 { 2 } else { 1 };
        if shoot && self.bullets.len() < bullet_limit {
            let bullet = crate::bullet::spawn_bullet_for(&tanks[0]);
            self.bullets.push((SnapBullet {
                x: bullet.rect.x, y: bullet.rect.y, dir: bullet.dir as u8,
                power: bullet.power, enemy: false, owner_id: self.tank_id,
            }, 0));
        }
        for (bullet, age) in &mut self.bullets {
            let (vx, vy) = dir_vec(Dir::from_u8(bullet.dir).unwrap_or(Dir::Up));
            let speed = (if bullet.power >= 1 {
                crate::constants::BULLET_SPEED_FAST
            } else {
                crate::constants::BULLET_SPEED
            }) * TICK_MS;
            bullet.x += vx * speed;
            bullet.y += vy * speed;
            *age = age.saturating_add(1);
        }
        self.bullets.retain(|(b, age)| *age <= 12
            && b.x > -8.0 && b.y > -8.0 && b.x < FIELD_PX && b.y < FIELD_PX);
        self.tank = Some(tanks.remove(0));
        self.tick = self.tick.wrapping_add(1);
    }

    pub fn view(&self) -> PredictionView {
        PredictionView {
            tick: self.tick,
            tank: self.tank.as_ref().map(|t| SnapTank {
                id: t.id as u16, x: t.rect.x, y: t.rect.y, kind: 0, dir: t.dir as u8,
                moving: t.moving, tier: t.tier, armor_hits: 1, shielded: t.shield_ms > 0.0,
                frozen: t.frozen_ms > 0.0, blinking: t.spawn_blink_ms > 0.0, flashing: false,
            }),
            bullets: self.bullets.iter().map(|(bullet, _)| *bullet).collect(),
        }
    }
}
```

Na górze pliku importuj `FIELD_PX` i `TICK_MS`; spawn i prędkość pochodzą wyłącznie z istniejących `bullet::spawn_bullet_for`, `BULLET_SPEED` oraz `BULLET_SPEED_FAST`. Dodaj bezwarunkowe `pub mod client_prediction;` w `lib.rs`; moduł nie zależy od wasm ani serde.

W `wasm_api.rs` dodaj serializowalny `JsPredictionView` i dokładny wrapper:

```rust
#[wasm_bindgen]
pub struct PredictionCore {
    inner: crate::client_prediction::ClientPrediction,
}

#[wasm_bindgen]
impl PredictionCore {
    #[wasm_bindgen(constructor)]
    pub fn new(cells: Vec<u8>, tank_id: u16) -> PredictionCore {
        PredictionCore { inner: ClientPrediction::new(cells, tank_id) }
    }

    pub fn reset(&mut self, tick: u32, tank: JsValue, keep_bullets: bool) -> Result<(), JsValue> {
        let snap: JsSnapTank = serde_wasm_bindgen::from_value(tank)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        self.inner.reset(tick, &snap.into(), keep_bullets);
        Ok(())
    }

    pub fn step(&mut self, dir: i32, shoot: bool, remote: JsValue) -> Result<(), JsValue> {
        let remote: Vec<JsSnapTank> = serde_wasm_bindgen::from_value(remote)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let remote: Vec<SnapTank> = remote.into_iter().map(Into::into).collect();
        self.inner.step(if dir < 0 { None } else { Dir::from_u8(dir as u8) }, shoot, &remote);
        Ok(())
    }

    #[wasm_bindgen(js_name = clearPlayer)]
    pub fn clear_player(&mut self, tick: u32, keep_bullets: bool) {
        self.inner.clear_player(tick, keep_bullets);
    }

    #[wasm_bindgen(js_name = setCells)]
    pub fn set_cells(&mut self, cells: Vec<u8>) { self.inner.set_cells(cells); }

    pub fn view(&self) -> Result<JsValue, JsValue> {
        serde_wasm_bindgen::to_value(&JsPredictionView::from(self.inner.view()))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
}
```

`JsSnapTank` jest tą samą prywatną strukturą camelCase, której `NetCodec` używa do snapshotów; implementacje `From` działają w obie strony. `JsPredictionView` mapuje `tick`, opcjonalny `tank` i `bullets`.

- [x] **Step 4: Napisz kontroler historii i reconciliation w JS**

`js/net/prediction.js`:

```js
export const HISTORY_TICKS = 64;
export const MAX_RAW_CORRECTION_PX = 4;
export const MAX_VISUAL_STEP_PX = 1;

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function createPredictionController({ core, historyTicks = HISTORY_TICKS, correctionFrames = 6 }) {
  const history = [];
  let correction = { x: 0, y: 0, frames: 0 };

  function remember(tick, frame, remoteTanks) {
    const view = core.view();
    history.push({ tick, frame, remoteTanks, tank: view.tank });
    while (history.length > historyTicks) history.shift();
    return view;
  }

  return {
    start(tick, tank) {
      history.length = 0;
      correction = { x: 0, y: 0, frames: 0 };
      core.reset(tick, tank, false);
    },

    tick(tick, frame, remoteTanks) {
      core.step(frame.dir ?? -1, frame.shoot, remoteTanks);
      return remember(tick, frame, remoteTanks);
    },

    reconcile(snapshot) {
      const authoritative = snapshot.localTank;
      if (!authoritative) {
        core.clearPlayer(snapshot.tick, true);
        history.length = 0;
        return { corrected: true, hard: true, errorPx: 0 };
      }
      const checkpoint = history.find((entry) => entry.tick === snapshot.tick);
      if (!checkpoint) {
        core.reset(snapshot.tick, authoritative, true);
        history.length = 0;
        return { corrected: true, hard: true, errorPx: Infinity };
      }
      const errorPx = distance(checkpoint.tank, authoritative);
      if (errorPx <= 1 / 32) return { corrected: false, errorPx };
      const before = core.view().tank;
      core.reset(snapshot.tick, authoritative, true);
      const replay = history.filter((entry) => entry.tick > snapshot.tick);
      history.length = 0;
      for (const entry of replay) {
        core.step(entry.frame.dir ?? -1, entry.frame.shoot, entry.remoteTanks);
        remember(entry.tick, entry.frame, entry.remoteTanks);
      }
      const after = core.view().tank;
      const x = before.x - after.x;
      const y = before.y - after.y;
      const frames = Math.max(correctionFrames,
        Math.ceil(Math.max(Math.abs(x), Math.abs(y)) / MAX_VISUAL_STEP_PX));
      correction = { x, y, frames, total: frames };
      return { corrected: true, hard: false, errorPx };
    },

    applyTerrain(cells) { core.setCells(cells); },
    view() {
      const view = core.view();
      const visual = { x: 0, y: 0 };
      if (correction.frames > 0) {
        visual.x = correction.x * correction.frames / correction.total;
        visual.y = correction.y * correction.frames / correction.total;
        correction.frames -= 1;
      }
      return { ...view, visualCorrection: visual };
    },
    clear() { history.length = 0; core.free(); },
  };
}
```

- [x] **Step 5: Testuj replay i smoothing**

W `tests/net-prediction.test.js` użyj `FakePredictionCore`, który przesuwa `tank.x` o `dir===1 ? 1 : 0`, zapisuje wywołania `reset/step` i wystawia `view`. Krytyczne przypadki:

```js
test('zgodny checkpoint nie resetuje predykcji', () => {
  const core = new FakePredictionCore(tank(10));
  const prediction = createPredictionController({ core });
  prediction.start(5, tank(10));
  prediction.tick(6, { dir: 1, shoot: false }, []);
  assert.deepEqual(prediction.reconcile({ tick: 6, localTank: tank(11) }),
    { corrected: false, errorPx: 0 });
  assert.equal(core.resetCalls.length, 1);
});

test('rozjazd resetuje do ticku serwera i odtwarza późniejsze wejścia', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core });
  prediction.start(10, tank(0));
  prediction.tick(11, { dir: 1, shoot: false }, []);
  prediction.tick(12, { dir: 1, shoot: true }, []);
  const result = prediction.reconcile({ tick: 11, localTank: tank(0) });
  assert.equal(result.corrected, true);
  assert.deepEqual(core.stepCalls.at(-1).frame, { dir: 1, shoot: true });
  assert.equal(prediction.view().bullets.length, 1);
});

test('migawka spoza 64 ticków robi twardy reset', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core, historyTicks: 64 });
  prediction.start(0, tank(0));
  for (let tick = 1; tick <= 70; tick += 1) prediction.tick(tick, { dir: 1, shoot: false }, []);
  assert.equal(prediction.reconcile({ tick: 1, localTank: tank(1) }).hard, true);
});

test('brak lokalnego czołgu w migawce usuwa predykowanego ducha', () => {
  const core = new FakePredictionCore(tank(10));
  const prediction = createPredictionController({ core });
  prediction.start(5, tank(10));
  prediction.reconcile({ tick: 6, localTank: undefined });
  assert.equal(core.view().tank, null);
  assert.equal(core.clearPlayerCalls.length, 1);
});
```

```js
test('smoothing nie przesuwa obrazu o więcej niż piksel na klatkę', () => {
  const { prediction } = divergentPrediction({ beforeX: 10, authoritativeX: 4 });
  prediction.reconcile({ tick: 20, localTank: tank(4) });
  const offsets = Array.from({ length: 8 }, () => prediction.view().visualCorrection.x);
  for (let i = 1; i < offsets.length; i += 1) {
    assert.ok(Math.abs(offsets[i] - offsets[i - 1]) <= MAX_VISUAL_STEP_PX);
  }
});
```

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml client_prediction && npm run build:wasm && node --test tests/net-prediction.test.js`
Expected: PASS.

- [x] **Step 6: Regresja solo i commit**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml --test replays && npm test`
Expected: PASS.

```bash
git add crates/tank-core/src js/net/prediction.js tests/net-prediction.test.js
git commit -m "feat(client): predykcja i uzgadnianie własnego gracza"
```

---

### Task 4: Transport WebTransport z jednym strumieniem niezawodnym

Transport jest testowalny bez przeglądarki przez wstrzyknięcie konstruktora. Sam nie interpretuje wiadomości domenowych; emituje już odkodowane `reliable`, `snapshot`, `closed` i `error`.

**Files:**
- Create: `js/net/transport.js`
- Create: `tests/helpers/fake-webtransport.mjs`
- Create: `tests/net-transport.test.js`

**Interfaces:**
- Consumes: `createCodec()`, przeglądarkowe `WebTransport`, `ReadableStream`, `WritableStream`.
- Produces `createTransport({url, certificateHash, createWebTransport, codec})` z metodami `connect(token)`, `sendReliable(bytes)`, `sendInput(bytes)`, `close()` i subskrypcją `on(type, listener)`.

- [x] **Step 1: Napisz failujące testy transportu**

`tests/net-transport.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport } from '../js/net/transport.js';
import { FakeWebTransport } from './helpers/fake-webtransport.mjs';

test('connect otwiera dokładnie jeden strumień bi i wysyła Hello', async () => {
  const fake = new FakeWebTransport();
  const codec = fake.codec();
  const transport = createTransport({
    url: 'https://localhost:4433', certificateHash: new Uint8Array(32),
    createWebTransport: () => fake, codec,
  });
  await transport.connect(null);
  assert.equal(fake.openBiCalls, 1);
  assert.deepEqual(fake.reliableWrites[0], codec.hello(null));
});

test('datagram snapshot i zamknięcie emitują osobne zdarzenia', async () => {
  const fake = new FakeWebTransport();
  const events = [];
  const transport = createTransport({
    url: 'https://localhost:4433', certificateHash: new Uint8Array(32),
    createWebTransport: () => fake, codec: fake.codec(),
  });
  transport.on('snapshot', (value) => events.push(value));
  transport.on('closed', () => events.push('closed'));
  await transport.connect(null);
  fake.pushDatagram(Uint8Array.of(0x02, 0, 0, 0, 1));
  fake.finish();
  await fake.flush();
  assert.equal(events[0].tick, 1);
  assert.equal(events.at(-1), 'closed');
});
```

- [x] **Step 2: Uruchom test i potwierdź brak implementacji**

Run: `node --test tests/net-transport.test.js`
Expected: FAIL — brak `js/net/transport.js`.

- [x] **Step 3: Zaimplementuj transport i pompy odczytu**

`js/net/transport.js`:

```js
export function createTransport({ url, certificateHash, createWebTransport, codec }) {
  const listeners = new Map();
  let session;
  let reliableWriter;
  let datagramWriter;
  let stopped = false;

  const emit = (type, value) => {
    for (const listener of listeners.get(type) ?? []) listener(value);
  };

  async function pumpReliable(reader) {
    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const message of codec.pushReliable(value)) emit('reliable', message);
      }
    } catch (error) { if (!stopped) emit('error', error); }
  }

  async function pumpDatagrams(reader) {
    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        try { emit('snapshot', codec.decodeSnapshot(value)); }
        catch (error) { emit('droppedDatagram', error); }
      }
    } catch (error) { if (!stopped) emit('error', error); }
  }

  return {
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },

    async connect(token) {
      stopped = false;
      const options = certificateHash ? {
        serverCertificateHashes: [{ algorithm: 'sha-256', value: certificateHash }],
      } : undefined;
      session = createWebTransport(url, options);
      await session.ready;
      const stream = await session.createBidirectionalStream();
      reliableWriter = stream.writable.getWriter();
      datagramWriter = session.datagrams.writable.getWriter();
      void pumpReliable(stream.readable.getReader());
      void pumpDatagrams(session.datagrams.readable.getReader());
      session.closed.then(() => { if (!stopped) emit('closed'); })
        .catch((error) => { if (!stopped) emit('error', error); });
      await reliableWriter.write(codec.hello(token));
    },

    sendReliable(bytes) {
      if (!reliableWriter) return Promise.reject(new Error('transport nie jest połączony'));
      return reliableWriter.write(bytes);
    },
    sendInput(bytes) {
      if (!datagramWriter) return Promise.reject(new Error('transport nie jest połączony'));
      return datagramWriter.write(bytes);
    },
    close() {
      stopped = true;
      reliableWriter?.releaseLock();
      datagramWriter?.releaseLock();
      session?.close({ closeCode: 0, reason: 'client leave' });
      reliableWriter = undefined;
      datagramWriter = undefined;
      session = undefined;
    },
  };
}
```

- [x] **Step 4: Zbuduj pełny fake strumieniowy**

`tests/helpers/fake-webtransport.mjs`:

```js
export class FakeWebTransport {
  constructor() {
    this.ready = Promise.resolve();
    this.openBiCalls = 0;
    this.reliableWrites = [];
    this.datagramWrites = [];
    this.closed = new Promise((resolve) => { this.resolveClosed = resolve; });
    this.reliableReadable = new ReadableStream({ start: (controller) => { this.reliable = controller; } });
    this.datagramReadable = new ReadableStream({ start: (controller) => { this.datagram = controller; } });
    this.datagrams = {
      readable: this.datagramReadable,
      writable: new WritableStream({ write: (value) => this.datagramWrites.push(value) }),
    };
  }
  async createBidirectionalStream() {
    this.openBiCalls += 1;
    return {
      readable: this.reliableReadable,
      writable: new WritableStream({ write: (value) => this.reliableWrites.push(value) }),
    };
  }
  pushReliable(value) { this.reliable.enqueue(value); }
  pushDatagram(value) { this.datagram.enqueue(value); }
  finish() { this.reliable.close(); this.datagram.close(); this.resolveClosed(); }
  close() { this.finish(); }
  async flush() { await Promise.resolve(); await Promise.resolve(); }
  codec() {
    return {
      hello: () => Uint8Array.of(0, 2, 0x10, 1),
      pushReliable: (bytes) => [{ type: 'test', bytes: [...bytes] }],
      decodeSnapshot: (bytes) => ({ tick: bytes[4] }),
    };
  }
}
```

- [x] **Step 5: Uruchom testy i commit**

Run: `node --test tests/net-transport.test.js`
Expected: PASS, bez nieobsłużonych odrzuceń Promise.

```bash
git add js/net/transport.js tests/helpers/fake-webtransport.mjs tests/net-transport.test.js
git commit -m "feat(client): transport WebTransport z kanałem reliable i datagramami"
```

---

### Task 5: Bufor interpolacji i autorytatywny model widoku

Model aplikuje trwałe wiadomości w kolejności strumienia, migawki trzyma osobno. `view(nowMs)` składa: przewidywany własny czołg, interpolowany świat obcy, autorytatywny teren/statystyki oraz krótkotrwałe efekty potwierdzone przez serwer.

**Files:**
- Create: `js/net/interpolation.js`
- Create: `js/net/state.js`
- Create: `tests/net-interpolation.test.js`
- Create: `tests/net-state.test.js`

**Interfaces:**
- Produces `createSnapshotBuffer({delayMs=100,maxSnapshots=8})`: `push(snapshot, receivedAtMs)`, `sample(nowMs)`, `clear()`.
- Produces `createNetworkState({slot,prediction})`: `applyReliable(message,nowMs)`, `applySnapshot(snapshot,nowMs)`, `tick({tick,frame},nowMs)`, `view(nowMs)`, `reset()`.
- View zachowuje kształt renderera: `{level,eagleAlive,elapsedMs,tanks,bullets,powerups,effects,sounds,stats,stageNumber,remainingEnemies}`.

- [x] **Step 1: Napisz testy interpolacji po stabilnym ID**

```js
test('sample bierze stan 100 ms w przeszłości i interpoluje po id', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push({ tick: 10, dynamic: { tanks: [{ id: 2, x: 0, y: 10 }], bullets: [], powerups: [] } }, 1000);
  buffer.push({ tick: 12, dynamic: { tanks: [{ id: 2, x: 20, y: 10 }], bullets: [], powerups: [] } }, 1100);
  assert.deepEqual(buffer.sample(1150).tanks[0], { id: 2, x: 10, y: 10 });
});

test('brak prawej próbki zatrzymuje ostatnią pozycję bez ekstrapolacji', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(20, 5), 1000);
  assert.equal(buffer.sample(1300).tanks[0].x, 5);
});

test('spóźniona starsza migawka nie cofa kolejności', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(12, 12), 1100);
  buffer.push(snapshotAt(10, 10), 1200);
  assert.equal(buffer.sample(1300).tick, 12);
});
```

- [x] **Step 2: Uruchom testy i potwierdź brak modułów**

Run: `node --test tests/net-interpolation.test.js tests/net-state.test.js`
Expected: FAIL — brak modułów.

- [x] **Step 3: Zaimplementuj bufor bez ekstrapolacji**

`js/net/interpolation.js`:

```js
const lerp = (a, b, t) => a + (b - a) * t;

function blendList(left, right, alpha, key) {
  const byId = new Map(right.map((item) => [key(item), item]));
  return left.map((a) => {
    const b = byId.get(key(a));
    return b ? { ...b, x: lerp(a.x, b.x, alpha), y: lerp(a.y, b.y, alpha) } : a;
  });
}

function blendBullets(left, right, alpha) {
  const unused = new Set(right.map((_, index) => index));
  return left.map((a) => {
    let best = null;
    for (const index of unused) {
      const b = right[index];
      if (b.ownerId !== a.ownerId || b.dir !== a.dir) continue;
      const distance2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      if (!best || distance2 < best.distance2) best = { index, distance2, bullet: b };
    }
    if (!best) return a;
    unused.delete(best.index);
    return { ...best.bullet, x: lerp(a.x, best.bullet.x, alpha),
      y: lerp(a.y, best.bullet.y, alpha) };
  });
}

export function createSnapshotBuffer({ delayMs = 100, maxSnapshots = 8 } = {}) {
  const items = [];
  return {
    push(snapshot, receivedAtMs) {
      if (items.some((item) => item.snapshot.tick === snapshot.tick)) return;
      items.push({ snapshot, receivedAtMs });
      items.sort((a, b) => a.snapshot.tick - b.snapshot.tick);
      while (items.length > maxSnapshots) items.shift();
    },
    sample(nowMs) {
      if (!items.length) return null;
      const target = nowMs - delayMs;
      let right = items.find((item) => item.receivedAtMs >= target);
      let left = [...items].reverse().find((item) => item.receivedAtMs <= target);
      left ??= items[0];
      right ??= items.at(-1);
      if (left === right) return { tick: left.snapshot.tick, ...structuredClone(left.snapshot.dynamic) };
      const alpha = Math.max(0, Math.min(1,
        (target - left.receivedAtMs) / (right.receivedAtMs - left.receivedAtMs)));
      const a = left.snapshot.dynamic;
      const b = right.snapshot.dynamic;
      return {
        tick: right.snapshot.tick,
        tanks: blendList(a.tanks, b.tanks, alpha, (tank) => tank.id),
        bullets: blendBullets(a.bullets, b.bullets, alpha),
        powerups: blendList(a.powerups, b.powerups, alpha,
          (powerup) => `${powerup.kind}:${powerup.x}:${powerup.y}`),
      };
    },
    clear() { items.length = 0; },
  };
}
```

- [x] **Step 4: Zaimplementuj mapowanie protokołu na widok renderera**

`state.js` definiuje zamrożone tablice:

```js
const DIRS = [0, 1, 2, 3];
const TANK_KINDS = ['player', 'basic', 'fast', 'power', 'armor'];
const POWERUP_KINDS = ['star', 'grenade', 'helmet', 'clock', 'shovel', 'tank'];
const EFFECT_KINDS = ['boom', 'bigboom', 'score'];
const EFFECT_MS = [150, 400, 600];

const tankView = (tank, statsByTank) => ({
  id: tank.id,
  slot: statsByTank.get(tank.id)?.slot ?? null,
  side: tank.kind === 0 ? 'player' : 'enemy',
  kind: TANK_KINDS[tank.kind],
  rect: { x: tank.x, y: tank.y, w: 16, h: 16 },
  dir: DIRS[tank.dir], moving: tank.moving, treadPhase: tank.moving ? 1 : 0,
  tier: tank.tier, armorHits: tank.armorHits, shieldMs: tank.shielded ? 1 : 0,
  frozenMs: tank.frozen ? 1 : 0, spawnBlinkMs: tank.blinking ? 1 : 0,
  flashing: tank.flashing, dead: false,
  renderOffsetX: tank.renderOffsetX ?? 0,
  renderOffsetY: tank.renderOffsetY ?? 0,
});
```

W `createNetworkState` utrzymuj `level`, `stats`, `dynamic`, `effects`, `sounds`, `eagleAlive`, `remainingEnemies`, `stageIndex`, `phase` i `lastSnapshotTick`. `applyReliable` jest wyczerpujący:

```js
function applyReliable(message, nowMs) {
  switch (message.type) {
    case 'full':
      level = { stage: message.state.stageIndex, cells: new Uint8Array(message.state.cells) };
      stats = message.state.stats;
      dynamic = message.state.dynamic;
      eagleAlive = message.state.eagleAlive;
      remainingEnemies = message.state.remainingKinds.length
        + message.state.dynamic.tanks.filter((tank) => tank.kind !== 0).length;
      stageIndex = message.state.stageIndex;
      phase = 'playing';
      lastSnapshotTick = message.state.tick;
      snapshots.clear();
      prediction.applyTerrain(level.cells);
      {
        const localId = stats.find((item) => item.slot === slot)?.tankId;
        const localTank = dynamic.tanks.find((tank) => tank.id === localId);
        if (localTank) prediction.start(message.state.tick, localTank);
      }
      break;
    case 'terrain':
      for (const { index, tile } of message.changes) level.cells[index] = tile;
      prediction.applyTerrain(level.cells);
      break;
    case 'powerup': {
      const same = (item) => item.kind === message.kind && item.x === message.x && item.y === message.y;
      dynamic.powerups = dynamic.powerups.filter((item) => !same(item));
      if (message.spawned) dynamic.powerups.push({ kind: message.kind, x: message.x, y: message.y });
      break;
    }
    case 'fx':
      effects.push(...message.effects.map((effect) => ({
        ...effect,
        msLeft: EFFECT_MS[EFFECT_KINDS.indexOf(effect.kind)],
        expiresAt: nowMs + EFFECT_MS[EFFECT_KINDS.indexOf(effect.kind)],
      })));
      sounds.push(...message.sounds);
      break;
    case 'eagle': eagleAlive = false; break;
    case 'stats': stats = message.stats; break;
    case 'stageCleared': phase = 'cleared'; tally = message.rows; break;
    case 'gameOver': phase = 'gameover'; break;
    case 'pause': phase = message.paused ? 'paused' : 'playing'; break;
    case 'stageStart':
      stageIndex = message.stageIndex;
      phase = 'playing';
      snapshots.clear();
      break;
    case 'welcome': case 'room': case 'peer': case 'error':
      break;
    default:
      throw new Error(`nieobsługiwana wiadomość serwera: ${message.type}`);
  }
}
```

`applySnapshot` odrzuca tick `<= lastSnapshotTick`, przekazuje migawkę do bufora i wywołuje:

```js
const localId = stats.find((s) => s.slot === slot)?.tankId;
const localTank = snapshot.dynamic.tanks.find((tank) => tank.id === localId);
prediction.reconcile({ tick: snapshot.tick, localTank });
remainingEnemies = snapshot.remainingEnemies;
```

Lokalny tick bierze ostatni znany układ obcych czołgów jako blokery:

```js
function tick({ tick, frame }, nowMs) {
  const current = snapshots.sample(nowMs + 100) ?? dynamic;
  const localId = stats.find((item) => item.slot === slot)?.tankId;
  prediction.tick(tick, frame, current.tanks.filter((tank) => tank.id !== localId));
}
```

`view(nowMs)` usuwa własny czołg/pociski z próbki interpolowanej, wstawia `prediction.view()`, mapuje dane przez `tankView`, a `visualCorrection` dopisuje jako `renderOffsetX/renderOffsetY`. Autorytatywne pociski tego samego `ownerId` zastępują przewidywane po pierwszej migawce, żeby nie rysować duplikatów:

```js
function view(nowMs) {
  const sampled = snapshots.sample(nowMs) ?? dynamic;
  const predicted = prediction.view();
  const localId = stats.find((item) => item.slot === slot)?.tankId;
  const statsByTank = new Map(stats.map((item) => [item.tankId, item]));
  const remoteTanks = sampled.tanks.filter((tank) => tank.id !== localId);
  const localTank = predicted.tank ? [{ ...predicted.tank,
    renderOffsetX: predicted.visualCorrection.x,
    renderOffsetY: predicted.visualCorrection.y }] : [];
  const serverOwnBullets = sampled.bullets.filter((bullet) => bullet.ownerId === localId);
  const ownBullets = serverOwnBullets.length ? serverOwnBullets : predicted.bullets;
  effects = effects.filter((effect) => effect.expiresAt > nowMs)
    .map((effect) => ({ ...effect, msLeft: effect.expiresAt - nowMs }));
  return {
    localSlot: slot,
    level, eagleAlive, elapsedMs: nowMs, phase, stats,
    stageNumber: stageIndex + 1, remainingEnemies,
    tanks: [...localTank, ...remoteTanks].map((tank) => tankView(tank, statsByTank)),
    bullets: [...ownBullets, ...sampled.bullets.filter((bullet) => bullet.ownerId !== localId)]
      .map((bullet) => ({ ...bullet, rect: { x: bullet.x, y: bullet.y, w: 4, h: 4 }, dead: false })),
    powerups: sampled.powerups.map((item) => ({ ...item,
      kind: POWERUP_KINDS[item.kind] ?? item.kind,
      rect: { x: item.x, y: item.y, w: 16, h: 16 }, taken: false })),
    effects: effects.map(({ expiresAt, ...effect }) => effect),
    sounds,
  };
}
```

- [x] **Step 5: Testuj wszystkie trwałe zdarzenia i składanie widoku**

W `tests/net-state.test.js` użyj tabeli zdarzeń dla trwałych zmian i osobnego testu składania:

```js
for (const [name, message, assertState] of [
  ['teren', { type: 'terrain', changes: [{ index: 9, tile: 2 }] },
    (view) => assert.equal(view.level.cells[9], 2)],
  ['orzeł', { type: 'eagle' }, (view) => assert.equal(view.eagleAlive, false)],
  ['pauza', { type: 'pause', paused: true, bySlot: 1 },
    (view) => assert.equal(view.phase, 'paused')],
  ['game over', { type: 'gameOver' }, (view) => assert.equal(view.phase, 'gameover')],
  ['statystyki', { type: 'stats', stats: [{ slot: 0, tankId: 7, lives: 2, score: 500 }] },
    (view) => assert.equal(view.stats[0].tankId, 7)],
  ['koniec planszy', { type: 'stageCleared', stageIndex: 0, rows: [] },
    (view) => assert.equal(view.phase, 'cleared')],
]) {
  test(`reliable aktualizuje ${name}`, () => {
    const state = stateAfterFull();
    state.applyReliable(message, 1000);
    assertState(state.view(1000));
  });
}

test('spawn i zniknięcie bonusu zmieniają widok', () => {
  const state = stateAfterFull();
  const event = { type: 'powerup', spawned: true, kind: 0, x: 64, y: 80 };
  state.applyReliable(event, 1000);
  assert.equal(state.view(1000).powerups.length, 1);
  state.applyReliable({ ...event, spawned: false }, 1010);
  assert.equal(state.view(1010).powerups.length, 0);
});

test('FX dostarcza efekt i dźwięk tylko przez reliable', () => {
  const state = stateAfterFull();
  state.applyReliable({ type: 'fx', effects: [{ kind: 'boom', value: 0, x: 10, y: 20 }],
    sounds: ['explode-enemy'] }, 1000);
  const view = state.view(1001);
  assert.equal(view.effects[0].kind, 'boom');
  assert.deepEqual(view.sounds, ['explode-enemy']);
});

test('stara migawka nie cofa ostatniego ticku', () => {
  const { state, prediction } = stateFixture({ slot: 0, localTankId: 1 });
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20)] }), 1000);
  state.applySnapshot(snapshot({ tick: 18, tanks: [tank(1, 5)] }), 1010);
  assert.equal(prediction.reconcileCalls.length, 1);
  assert.equal(prediction.reconcileCalls[0].tick, 20);
});

test('widok składa lokalną predykcję i obcą interpolację', () => {
  const { state, prediction } = stateFixture({ slot: 0, localTankId: 1 });
  state.applySnapshot(snapshot({ tick: 20, tanks: [tank(1, 20), tank(2, 40)] }), 1000);
  state.applySnapshot(snapshot({ tick: 22, tanks: [tank(1, 22), tank(2, 44)] }), 1100);
  prediction.viewResult.tank.x = 25;
  const view = state.view(1150);
  assert.equal(view.tanks.find((tank) => tank.id === 1).rect.x, 25);
  assert.equal(view.tanks.find((tank) => tank.id === 2).rect.x, 42);
});
```

Run: `node --test tests/net-interpolation.test.js tests/net-state.test.js`
Expected: PASS.

- [x] **Step 6: Commit**

```bash
git add js/net/interpolation.js js/net/state.js tests/net-interpolation.test.js tests/net-state.test.js
git commit -m "feat(client): interpolowany autorytatywny model rozgrywki"
```

---

### Task 6: Sesja multiplayer, 60 Hz wejścia i reconnect

`MultiplayerSession` jest jedynym publicznym wejściem do netcode. Pamięta token, przesyła trzy ostatnie ramki wejścia, tłumaczy błędy serwera na polskie komunikaty i próbuje wrócić do tego samego slotu do 60 s.

**Files:**
- Create: `js/net/session.js`
- Create: `tests/net-session.test.js`

**Interfaces:**
- Consumes: `transport`, `codec`, `PredictionCore`, `createPredictionController`, `createNetworkState`, `sessionStorage` przez wstrzyknięcie.
- Produces `createMultiplayerSession(deps)` z `connect`, `createRoom`, `joinRoom`, `setStage`, `start`, `togglePause`, `continueSolo`, `leave`, `tick(input,nowMs)`, `view(nowMs)`, `subscribe(listener)`, `status()`.
- Status: `'idle'|'connecting'|'lobby'|'playing'|'paused'|'reconnecting'|'peer-gone'|'cleared'|'gameover'|'error'`.

- [x] **Step 1: Napisz failujące testy przepływu i redundancji**

```js
test('każdy tick wysyła bieżące i dwa poprzednie wejścia', async () => {
  const { session, codec, transport } = fixture();
  await session.connect();
  transport.emit('reliable', welcome({ slot: 0 }));
  transport.emit('reliable', fullState({ tick: 40, tankId: 1 }));
  session.tick({ dir: 1, shoot: true }, 1000);
  session.tick({ dir: 1, shoot: false }, 1017);
  session.tick({ dir: null, shoot: false }, 1034);
  assert.deepEqual(codec.inputCalls.at(-1), {
    tick: 43, dirs: [-1, 1, 1], shoots: [0, 0, 1],
  });
  assert.equal(transport.inputWrites.length, 3);
});

test('zamknięcie w grze uruchamia reconnect z tokenem, nie nowy pokój', async () => {
  const { session, transport, clock } = fixture();
  await session.connect();
  transport.emit('reliable', welcome({ token: TOKEN, slot: 1 }));
  transport.emit('closed');
  await clock.advance(250);
  assert.equal(session.status().kind, 'reconnecting');
  assert.deepEqual(transport.connectCalls.at(-1), TOKEN);
});

test('Peer Gone od serwera oferuje pozostającemu menu albo ContinueSolo', async () => {
  const { session, transport } = fixture();
  await session.connect();
  transport.emit('reliable', welcome({ token: TOKEN, slot: 0 }));
  transport.emit('reliable', { type: 'peer', slot: 1, event: 'gone' });
  assert.equal(session.status().kind, 'peer-gone');
});

test('własny reconnect wyczerpany po 60 s kończy się błędem połączenia', async () => {
  const { session, transport, clock } = fixture();
  await session.connect();
  transport.emit('reliable', welcome({ token: TOKEN, slot: 1 }));
  transport.emit('closed');
  await clock.advance(60_001);
  assert.deepEqual(session.status(), { kind: 'error', message: 'UTRACONO POLACZENIE Z SERWEREM' });
});
```

- [x] **Step 2: Uruchom test i potwierdź brak modułu**

Run: `node --test tests/net-session.test.js`
Expected: FAIL — brak `js/net/session.js`.

- [x] **Step 3: Zaimplementuj stan sesji i obsługę reliable**

Najważniejsza część `session.js`:

```js
const TOKEN_KEY = 'tank1990.multiplayer.token';
const ERROR_TEXT = {
  1: 'POKOJ NIE ISTNIEJE',
  2: 'POKOJ JEST PELNY',
  3: 'ZAKTUALIZUJ GRE ODSWIEZ STRONE',
  4: 'NIEPOPRAWNE ZADANIE',
  5: 'TYLKO ZALOZYCIEL MOZE TO ZROBIC',
  6: 'POKOJ ZOSTAL ZAMKNIETY',
  7: 'GRA JUZ TRWA',
};

export function createMultiplayerSession({ transportFactory, codec, predictionFactory,
  stateFactory, sessionStore, setTimer = setTimeout, clearTimer = clearTimeout, now = performance.now.bind(performance) }) {
  let transport;
  let state;
  let status = { kind: 'idle' };
  let slot = null;
  let token = null;
  let tick = 0;
  let lastSnapshotTick = 0;
  let inputHistory = [];
  let reconnectDeadline = 0;
  let reconnectTimer;
  const listeners = new Set();

  const publish = (next) => {
    status = next;
    for (const listener of listeners) listener(status);
  };

  function onReliable(message) {
    switch (message.type) {
      case 'welcome':
        if (message.version !== codec.protocolVersion) {
          publish({ kind: 'error', message: ERROR_TEXT[3] });
          return;
        }
        token = message.token;
        slot = message.slot;
        sessionStore.setItem(TOKEN_KEY, JSON.stringify([...token]));
        break;
      case 'room':
        // Serwer wysyła Room w trakcie gry tylko wyjątkowo — ekran lobby wolno
        // pokazać wyłącznie, gdy sesja nie ma jeszcze stanu gry.
        if (!state) {
          publish({ kind: 'lobby', code: message.code, stageIndex: message.stageIndex,
            slot: message.slot, peers: message.peers });
        }
        break;
      case 'stageStart': tick = message.tick; publish({ kind: 'playing' }); break;
      case 'full':
        tick = message.state.tick;
        if (!state) {
          const local = message.state.stats.find((item) => item.slot === slot);
          const prediction = predictionFactory({
            cells: message.state.cells,
            tankId: local?.tankId ?? 0,
            tick,
            dynamic: message.state.dynamic,
          });
          state = stateFactory({ slot, prediction });
        }
        state.applyReliable(message, now());
        if (status.kind === 'reconnecting') publish({ kind: 'playing' });
        break;
      case 'pause': state.applyReliable(message, now());
        publish({ kind: message.paused ? 'paused' : 'playing', bySlot: message.bySlot }); break;
      case 'stageCleared': state.applyReliable(message, now()); publish({ kind: 'cleared', rows: message.rows }); break;
      case 'gameOver': state.applyReliable(message, now()); publish({ kind: 'gameover' }); break;
      case 'peer':
        // Serwer emituje Gone tylko tam, gdzie ContinueSolo jest legalne (pauza),
        // ale klient i tak nie przechodzi na peer-gone z ekranu końca gry.
        if (message.event === 'gone' && status.kind !== 'gameover') {
          publish({ kind: 'peer-gone', slot: message.slot });
        } else if (message.event !== 'gone') {
          publish({ ...status, peerEvent: message });
        }
        break;
      case 'error': publish({ kind: 'error', message: ERROR_TEXT[message.code] ?? 'BLAD SERWERA' }); break;
      // Wiadomości stanu przed pierwszym Full są ignorowane — state powstaje
      // dopiero w gałęzi 'full', a kolejność reliable spoza Full nie jest
      // kontraktem, na którym wolno wieszać dereferencję.
      default: if (state) state.applyReliable(message, now());
    }
  }
```

`connectTransport(savedToken)` tworzy nowy transport, subskrybuje `reliable`, `snapshot`, `closed`, `error`, po czym woła `connect(savedToken)`. `closed` podczas `playing/paused` ustawia deadline `now()+60_000` i próbuje ponownie z backoffem 250, 500, 1000, 2000 ms, maksymalnie co 2 s. Po przekroczeniu deadline publikuje `{kind:'error', message:'UTRACONO POLACZENIE Z SERWEREM'}`; stan `peer-gone` pochodzi wyłącznie z autorytatywnego `S_PEER Gone` u pozostającego gracza. `leave()` anuluje timer i usuwa token.

- [x] **Step 4: Zaimplementuj tick wejścia i komendy**

Serwer akceptuje wejścia wyłącznie w oknie `[tick_serwera, tick_serwera + 8]`
mierzonym w chwili dotarcia datagramu, odrzuca po cichu i po stallu pomija
zaległe ticki (`MissedTickBehavior::Skip`) — czysto lokalna inkrementacja ticka
rozjeżdża się z serwerem na stałe. Jedynym źródłem prawdy jest tick z migawek
30 Hz: sesja zapamiętuje `lastSnapshotTick` w handlerze `snapshot` i przed
każdym wysłaniem wejścia dociąga własny licznik do `lastSnapshotTick + lead`.

```js
const INPUT_LEAD_TICKS = 4; // ~66 ms wyprzedzenia; okno serwera ma 8 ticków

function onSnapshot(snapshot) {
  lastSnapshotTick = snapshot.tick;
  state?.applySnapshot(snapshot, now());
}

function sendInput(frame) {
  // Resync z migawek: po stallu serwera (Skip) lub własnym lagu licznik
  // dogania rzeczywisty tick serwera zamiast dryfować w nieskończoność.
  tick = Math.max((tick + 1) >>> 0, (lastSnapshotTick + INPUT_LEAD_TICKS) >>> 0);
  inputHistory.unshift({ dir: frame.dir ?? -1, shoot: frame.shoot ? 1 : 0 });
  inputHistory = inputHistory.slice(0, 3);
  while (inputHistory.length < 3) inputHistory.push({ dir: -1, shoot: 0 });
  const dirs = inputHistory.map((item) => item.dir);
  const shoots = inputHistory.map((item) => item.shoot);
  void transport.sendInput(codec.input(tick, dirs, shoots));
  state.tick({ tick, frame }, now());
}

return {
  connect: () => connectTransport(readToken(sessionStore)),
  createRoom: (stage) => transport.sendReliable(codec.createRoom(stage)),
  joinRoom: (code) => transport.sendReliable(codec.joinRoom(code)),
  setStage: (stage) => transport.sendReliable(codec.setStage(stage)),
  start: () => transport.sendReliable(codec.start()),
  togglePause: () => transport.sendReliable(codec.togglePause()),
  continueSolo: () => transport.sendReliable(codec.continueSolo()),
  tick(input) { if (status.kind === 'playing') sendInput(input); },
  view: (time = now()) => state?.view(time) ?? null,
  status: () => status,
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  leave() { clearTimer(reconnectTimer); transport?.close(); sessionStore.removeItem(TOKEN_KEY);
    state?.reset(); publish({ kind: 'idle' }); },
};
```

- [x] **Step 5: Testuj wszystkie błędy, reconnect i cleanup**

Rozszerz `tests/net-session.test.js` o konkretne przypadki:

```js
for (const [code, message] of [
  [1, 'POKOJ NIE ISTNIEJE'], [2, 'POKOJ JEST PELNY'],
  [3, 'ZAKTUALIZUJ GRE ODSWIEZ STRONE'], [4, 'NIEPOPRAWNE ZADANIE'],
  [5, 'TYLKO ZALOZYCIEL MOZE TO ZROBIC'], [6, 'POKOJ ZOSTAL ZAMKNIETY'],
]) {
  test(`błąd ${code} ma ustalone copy`, async () => {
    const { session, transport } = fixture();
    await session.connect();
    transport.emit('reliable', { type: 'error', code });
    assert.equal(session.status().message, message);
  });
}

test('pause i reconnect zatrzymują datagramy wejścia', async () => {
  const { session, transport } = playingFixture();
  transport.emit('reliable', { type: 'pause', paused: true, bySlot: 1 });
  session.tick({ dir: 1, shoot: true }, 1000);
  assert.equal(transport.inputWrites.length, 0);
  transport.emit('closed');
  session.tick({ dir: 1, shoot: true }, 1017);
  assert.equal(transport.inputWrites.length, 0);
});

test('continue solo, leave i wersja mają jawne skutki', async () => {
  const { session, transport, codec, store } = playingFixture();
  await session.continueSolo();
  assert.deepEqual(transport.reliableWrites.at(-1), codec.continueSolo());
  transport.emit('reliable', { type: 'welcome', version: codec.protocolVersion + 1,
    token: TOKEN, slot: 0 });
  assert.equal(session.status().kind, 'error');
  session.leave();
  assert.equal(store.getItem('tank1990.multiplayer.token'), null);
});

test('uszkodzony datagram nie kończy sesji', () => {
  const { session, transport } = playingFixture();
  transport.emit('droppedDatagram', new Error('ramka urwana'));
  assert.equal(session.status().kind, 'playing');
});
```

Run: `node --test tests/net-session.test.js`
Expected: PASS.

- [x] **Step 6: Commit**

```bash
git add js/net/session.js tests/net-session.test.js
git commit -m "feat(client): sesja pokoju, wejścia 60 Hz i reconnect"
```

---

### Task 7: Ekrany multiplayer i wpisywanie kodu pokoju

Rozszerzamy istniejącą canvasową maszynę ekranów, bez DOM formularzy. Solo pozostaje pierwszą pozycją i dotychczasowy Enter nadal zaczyna grę.

**Files:**
- Modify: `js/input.js`
- Modify: `js/screens.js`
- Modify: `tests/input.test.js`
- Modify: `tests/screens.test.js`

**Interfaces:**
- `input.consumeText()` zwraca kolejkę znaków `A-Z2-9` z pominięciem `0/O/1/I`.
- Akcje: `back`, `erase`, dotychczasowe `start/up/down/mute/shoot`.
- `createApp({storage,rng,multiplayer})` obsługuje ekrany `title`, `multiplayer`, `room-code`, `connecting`, `lobby`, `reconnecting`, `peer-gone`, `coop-playing`, `coop-paused`, `coop-cleared`, `coop-gameover` oraz dotychczasowe solo.

- [x] **Step 1: Napisz failujące testy wejścia tekstowego**

```js
test('kod pokoju przyjmuje cztery dozwolone znaki i normalizuje litery', () => {
  const input = createInput(target);
  for (const code of ['KeyA', 'KeyB', 'Digit2', 'KeyX']) input.press(code);
  assert.equal(input.consumeText(), 'AB2X');
  assert.equal(input.consumeText(), '');
});

test('Backspace i Escape są akcjami jednorazowymi', () => {
  const input = createInput(target);
  input.press('Backspace');
  input.press('Escape');
  assert.equal(input.consumeAction('erase'), true);
  assert.equal(input.consumeAction('back'), true);
});

test('mylące znaki nie trafiają do kodu pokoju', () => {
  const input = createInput(target);
  for (const code of ['Digit0', 'KeyO', 'Digit1', 'KeyI']) input.press(code);
  assert.equal(input.consumeText(), '');
});
```

- [x] **Step 2: Uruchom testy i potwierdź czerwony stan**

Run: `node --test tests/input.test.js tests/screens.test.js`
Expected: FAIL — brak `consumeText` i ekranów multiplayer.

- [x] **Step 3: Dodaj wejście tekstowe**

W `input.js`:

```js
const ROOM_ALPHABET = new Set('ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
const TEXT_KEYS = Object.fromEntries([
  ...Array.from({ length: 26 }, (_, i) => [`Key${String.fromCharCode(65 + i)}`, String.fromCharCode(65 + i)]),
  ...Array.from({ length: 8 }, (_, i) => [`Digit${i + 2}`, String(i + 2)]),
].filter(([, char]) => ROOM_ALPHABET.has(char)));

export const ACTION_KEYS = {
  Enter: 'start', Escape: 'back', Backspace: 'erase', KeyM: 'mute',
  ArrowUp: 'up', ArrowDown: 'down', KeyW: 'up', KeyS: 'down',
};

const HANDLED = new Set([
  ...Object.keys(DIRECTION_KEYS), ...Object.keys(ACTION_KEYS),
  ...Object.keys(TEXT_KEYS), 'Space',
]);
```

Dodaj `text = []`; w `press`, jeśli `!wasHeld && TEXT_KEYS[code]`, wykonaj `text.push(TEXT_KEYS[code])`; `consumeText()` robi `const out=text.join(''); text.length=0; return out`; `clear()` czyści także `text`.

- [x] **Step 4: Rozszerz maszynę aplikacji**

Stan nawigacji:

```js
title: ['SOLO', 'MULTIPLAYER']
multiplayer: ['ZALOZ POKOJ', 'DOLACZ', 'WSTECZ']
```

`app.menuIndex` porusza się przez `up/down`. Operację asynchroniczną uruchom bez blokowania stałej pętli:

```js
function connectThen(action) {
  goTo('connecting');
  void multiplayer.connect()
    .then(action)
    .catch(() => goTo('multiplayer-error'));
}

function chooseMultiplayer() {
  if (!multiplayer.available) {
    app.errorMessage = 'MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI';
    goTo('multiplayer-error');
  } else if (app.menuIndex === 0) {
    connectThen(() => multiplayer.createRoom(app.startStageIndex));
  } else if (app.menuIndex === 1) {
    app.roomInput = '';
    goTo('room-code');
  } else {
    goTo('title');
  }
}

function submitRoomCode() {
  if (app.roomInput.length !== 4) return;
  connectThen(() => multiplayer.joinRoom(app.roomInput));
}
```

`createApp` subskrybuje status sesji i mapuje go na ekran. `room-code` dopisuje maksymalnie 4 znaki z `consumeText`, `erase` usuwa ostatni, Enter przy długości 4 woła `submitRoomCode`. Lobby hosta pozwala `up/down` zmieniać stage 1–35 przez `setStage`, Enter startuje tylko przy `peers===2`; gość widzi kod i czeka.

Na początku każdego `app.step` pobierz `const typed = input.consumeText()` i przekaż go do handlera bieżącego ekranu; handler `room-code` dopisuje `typed`, pozostałe go ignorują. Dzięki temu litery sterowania nie zalegają do następnego wejścia na ekran kodu. Rozszerz `SCREEN_ACTIONS` do `['start','up','down','back','erase']`.

Mapowanie statusów sesji:

```js
const ONLINE_SCREEN = {
  lobby: 'lobby', playing: 'coop-playing', paused: 'coop-paused',
  reconnecting: 'reconnecting', 'peer-gone': 'peer-gone',
  cleared: 'coop-cleared', gameover: 'coop-gameover', error: 'multiplayer-error',
};
```

`view()` dopisuje `{menuIndex, roomCode, roomInput, peers, localSlot, pausedBySlot, errorMessage, coop: multiplayer.view()}`. `back` w lobby/błędzie wywołuje `multiplayer.leave()` i wraca do title. W `peer-gone`: Enter → `continueSolo`, Escape → menu. W `coop-paused`: Enter → `multiplayer.togglePause()` — wznowienie musi działać także wtedy, gdy peer odszedł na stałe (slot porzucony przez Leave albo sweep bezczynności), bo serwer w tej sytuacji dopuszcza `TogglePause`, a `ContinueSolo` nie.

- [x] **Step 5: Dodaj rysowanie ekranów canvasowych**

W `createScreenRenderer` dodaj: `drawMultiplayer`, `drawRoomCode`, `drawConnecting`, `drawLobby`, `drawReconnecting`, `drawPeerGone`, `drawMultiplayerError`, `drawCoopCleared`. Używaj istniejącego `sheet.text`, tylko wielkie litery ASCII dostępne w foncie. Minimalne copy:

```text
MULTIPLAYER
ZALOZ POKOJ
DOLACZ
WSTECZ

KOD POKOJU
AB2X

POKOJ AB2X
GRACZE 2 Z 2
STAGE 1
ENTER START

UTRACONO POLACZENIE
PROBA POWROTU
```

Dodaj wspólny helper i metody do obiektu renderera:

```js
function drawMenu(title, items, selected = -1) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  centeredText(title, 40, { color: 'red' });
  items.forEach((item, index) => {
    const y = 88 + index * 16;
    sheet.text(ctx, item, 72, y);
    if (index === selected) sheet.draw(ctx, 'player-0-a', 48, y - 4, DIR.RIGHT);
  });
}

drawMultiplayer(view) {
  drawMenu('MULTIPLAYER', ['ZALOZ POKOJ', 'DOLACZ', 'WSTECZ'], view.menuIndex);
},
drawRoomCode(view) {
  drawMenu('KOD POKOJU', [view.roomInput.padEnd(4, '-')]);
},
drawConnecting() {
  drawMenu('MULTIPLAYER', ['LACZENIE']);
},
drawLobby(view) {
  drawMenu(`POKOJ ${view.roomCode}`, [
    `GRACZE ${view.peers} Z 2`, `STAGE ${view.startStageNumber}`,
    view.localSlot === 0 && view.peers === 2 ? 'ENTER START' : 'CZEKANIE',
  ]);
},
drawReconnecting() {
  drawMenu('UTRACONO POLACZENIE', ['PROBA POWROTU']);
},
drawPeerGone() {
  drawMenu('GRACZ ODSZEDL', ['ENTER GRAJ SOLO', 'ESC MENU']);
},
drawMultiplayerError(view) {
  drawMenu('BLAD MULTIPLAYER', [view.errorMessage, 'ESC MENU']);
},
drawCoopCleared(view) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  centeredText(`STAGE ${view.stageNumber}`, 24);
  for (const column of view.coopTally) {
    const x = column.slot === 0 ? 32 : 144;
    sheet.text(ctx, `${column.slot + 1}P`, x, 48, { color: 'red' });
    sheet.text(ctx, String(column.total), x, 64, { color: 'orange' });
    column.tally.forEach((row, index) => {
      sheet.text(ctx, `${row.count} ${TANK_KINDS[row.kind]}`, x, 88 + index * 16);
    });
  }
},
```

Zaimportuj `DIR` i zdefiniuj w `screens.js` `TANK_KINDS = ['PLAYER','BASIC','FAST','POWER','ARMOR']`; font ma wszystkie użyte litery, cyfry i myślnik.

- [x] **Step 6: Uruchom testy ekranów i commit**

Run: `node --test tests/input.test.js tests/screens.test.js`
Expected: PASS; dotychczasowe testy solo bez zmian wyniku.

```bash
git add js/input.js js/screens.js tests/input.test.js tests/screens.test.js
git commit -m "feat(client): ekrany pokoju i przepływ multiplayer"
```

---

### Task 8: Renderer, HUD dwóch graczy i bootstrap wspólnej pętli

Render online ma ten sam kontrakt co solo. Jedynymi dodatkami są kolory slotów, offset smoothingu oraz dwa liczniki HUD. `main.js` wybiera źródło stanu na podstawie ekranu, ale zachowuje jeden stały loop.

**Files:**
- Modify: `js/sprites/tanks.js`
- Modify: `js/renderer.js`
- Modify: `js/hud.js`
- Modify: `js/main.js`
- Modify: `tests/renderer.test.js`
- Modify: `tests/hud.test.js`
- Modify: `package.json`

**Interfaces:**
- `renderer.drawTanks` respektuje `tank.slot` i `renderOffsetX/Y`.
- `hud.draw(state, {multiplayer})` rysuje jeden lub dwa sloty.
- `main.js` tworzy sesję z `window.WebTransport`, URL z `?server=` lub `https://<hostname>:4433`, hash z `dev-cert-hash.json`.

- [x] **Step 1: Napisz failujące testy kolorów i HUD**

```js
test('slot 0 jest żółty, slot 1 zielony, a korekta zmienia tylko pozycję renderu', () => {
  const tanks = [playerTank({ id: 1, slot: 0, x: 10 }), playerTank({ id: 2, slot: 1, x: 30,
    renderOffsetX: -2 })];
  const { sheet } = renderTanks(tanks);
  assert.equal(sheet.drawCalls[0].name, 'player-0-a');
  assert.equal(sheet.drawCalls[1].name, 'player-green-0-a');
  assert.equal(sheet.drawCalls[1].dx, 28);
  assert.equal(tanks[1].rect.x, 30);
});

test('HUD online pokazuje osobne życia i wyniki obu slotów', () => {
  const { sheet } = renderHud(networkState({ stats: [
    { slot: 0, lives: 3, score: 1200 }, { slot: 1, lives: 2, score: 800 },
  ] }), { multiplayer: true });
  assert.ok(sheet.textCalls.some((c) => c.string === '1P 1200'));
  assert.ok(sheet.textCalls.some((c) => c.string === '2P 800'));
});
```

- [x] **Step 2: Uruchom testy i potwierdź czerwony stan**

Run: `node --test tests/renderer.test.js tests/hud.test.js`
Expected: FAIL — brak zielonego sprite'a/mapowania slotów i drugiego HUD.

- [x] **Step 3: Dodaj zielony wariant sprite'a i offset renderu**

W `sprites/tanks.js` zielony gracz używa dokładnie indeksów zielonego kwadrantu opisanych już w pliku:

```js
const PLAYER_GREEN_MAP = { 1: '8', 2: '9', e: 'f' };
const playerGreen = (variants) => recolor(variants, PLAYER_GREEN_MAP);

export const TANK_DIRECTIONAL = {
  // istniejące wpisy gracza żółtego
  'player-green-0-a': playerGreen(PLAYER_0_A),
  'player-green-0-b': playerGreen(PLAYER_0_B),
  'player-green-1-a': playerGreen(PLAYER_1_A),
  'player-green-1-b': playerGreen(PLAYER_1_B),
  'player-green-2-a': playerGreen(PLAYER_2_A),
  'player-green-2-b': playerGreen(PLAYER_2_B),
  'player-green-3-a': playerGreen(PLAYER_3_A),
  'player-green-3-b': playerGreen(PLAYER_3_B),
  // istniejące wpisy wrogów
};
```

To są nowe wpisy w istniejącym obiekcie, nie zastępstwo całego literału. W `renderer.js`:

```js
const x = Math.round(tank.rect.x + (tank.renderOffsetX ?? 0));
const y = Math.round(tank.rect.y + (tank.renderOffsetY ?? 0));
if (tank.side === 'player') {
  const prefix = tank.slot === 1 ? 'player-green' : 'player';
  name = `${prefix}-${tank.tier ?? 0}-${frame}`;
}
sheet.draw(ctx, name, x, y, tank.dir);
```

Te same `x/y` stosuj dla gwiazdki spawnu i tarczy, żeby warstwy nie rozjechały się podczas smoothingu.

- [x] **Step 4: Rozszerz HUD bez zmiany układu solo**

Online używa prawego paska: `1P` w y=120, życia y=128; `2P` w y=144, życia y=152; wynik jest skrócony do sześciu cyfr i rysowany nad polem po lewej/prawej. `hud.draw(state,{multiplayer:false})` zachowuje dotychczasowy układ piksel w piksel.

```js
const stats = [...(state.stats ?? [])].sort((a, b) => a.slot - b.slot);
for (const stat of stats) {
  const y = stat.slot === 0 ? 120 : 144;
  sheet.text(ctx, `${stat.slot + 1}P`, SIDEBAR_X, y, { color: 'black' });
  sheet.draw(ctx, stat.slot === 0 ? 'hud-player' : 'hud-player-green', SIDEBAR_X, y + 8);
  sheet.text(ctx, String(Math.max(0, stat.lives)), numberX(String(Math.max(0, stat.lives))), y + 8,
    { color: 'black' });
  sheet.text(ctx, `${stat.slot + 1}P ${String(stat.score).slice(-6)}`,
    stat.slot === 0 ? FIELD_X : FIELD_X + 112, 0, { color: 'black' });
}
```

- [x] **Step 5: Podłącz sesję w `main.js`**

Po `await initCore()` pobierz `dev-cert-hash.json`, zdekoduj tablicę bajtów i utwórz codec/transport/session. Brak `window.WebTransport` nie może rzucić podczas startu; `multiplayer.available === false` daje ekranowi komunikat `MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI`.

W stałym kroku:

```js
const frame = { dir: input.direction(), shoot: input.consumeAction('shoot') };
if (app.screen === 'coop-playing') multiplayer.tick(frame, performance.now());
else if (app.state) {
  app.state.controls.dir = frame.dir;
  app.state.controls.shoot = frame.shoot;
}
app.step(dt, input);
```

W draw wybierz `const state = app.screen.startsWith('coop-') ? multiplayer.view() : app.state`; teren/encje/HUD idą istniejącą ścieżką. Dźwięki online są czyszczone po odtworzeniu tak samo jak solo; silnik lokalnego czołgu używa `state.tanks.find(t => t.slot === state.localSlot)?.moving`.

Do `package.json` dodaj:

```json
"test:netcode": "node --test tests/net-*.test.js",
"serve:client": "python3 -m http.server 8000"
```

- [x] **Step 6: Pełna regresja i commit**

Run: `npm run build:wasm && npm test && npm run test:netcode`
Expected: PASS.

```bash
git add js package.json tests/renderer.test.js tests/hud.test.js
git commit -m "feat(client): render i HUD dwuosobowego co-opu"
```

---

### Task 9: Test sieci z RTT/stratą, test dwóch przeglądarek i dokumentacja

Domknięcie Stage C mierzy kryteria speca. Test deterministyczny symuluje RTT 150 ms i stratę 10% datagramów; ręczny smoke test potwierdza prawdziwe WebTransport, certyfikat i dwa canvasy.

**Files:**
- Create: `tests/net-latency.test.js`
- Modify: `README.md`

**Interfaces:**
- Consumes: pełny etap C, `tank_server::serve` z etapu B, `dev-cert-hash.json`.
- Produces: automatyczne progi surowej korekty ≤4 px i kroku wizualnego ≤1 px, procedurę smoke dla dwóch przeglądarek i kompletną instrukcję uruchomienia.

- [x] **Step 1: Napisz deterministyczny test RTT i utraty datagramów**

`tests/net-latency.test.js` tworzy dwa modele: autorytatywny i kliencki. Kolejka `SimulatedLink` dostarcza wejścia po 75 ms, snapshoty po kolejnych 75 ms, odrzuca każdy dziesiąty datagram i zawsze dostarcza reliable.

```js
test('przy RTT 150 ms i 10 procent strat korekta pozostaje niewidoczna', () => {
  const link = new SimulatedLink({ oneWayMs: 75, dropEvery: 10 });
  const harness = createPredictionHarness({ link, seed: 2026 });
  let maxRawCorrection = 0;
  let maxVisualStep = 0;
  for (let tick = 0; tick < 600; tick += 1) {
    const frame = {
      dir: tick < 180 ? 1 : tick < 360 ? 2 : 3,
      shoot: tick % 30 === 0,
    };
    for (const result of harness.step(frame)) {
      maxRawCorrection = Math.max(maxRawCorrection, result.errorPx ?? 0);
      maxVisualStep = Math.max(maxVisualStep, result.visualStepPx ?? 0);
    }
  }
  assert.ok(maxRawCorrection <= 4,
    `największa surowa korekta ${maxRawCorrection.toFixed(3)} px`);
  assert.ok(maxVisualStep <= 1,
    `największy krok wizualny ${maxVisualStep.toFixed(3)} px`);
  assert.ok(harness.predictedShotWasImmediate());
});
```

`createPredictionHarness` tworzy dwa prawdziwe `PredictionCore` WASM na tej samej pustej planszy: `clientCore` wykonuje wejście natychmiast, `serverCore` według niezależnego zegara 60 Hz, konsumując dostępne wejście przez model InputBuffer. Co drugi tick serwera harness bierze `serverCore.view().tank`, dostarcza go po kolejnych 75 ms do `PredictionController.reconcile`, a między klatkami mierzy różnicę kolejnych `visualCorrection`. Każde wysyłane wejście przechodzi też przez prawdziwe `codec.input` i ma asercję `bytes.length <= 16`. `dropEvery` usuwa co dziesiąte wejście i co dziesiątą migawkę, nie reliable; trzy kolejne ramki wejścia odtwarza kolejka harnessu dokładnie jak serwerowy `InputBuffer`. Test nie udaje trafień — mierzy wyłącznie ruch własnego gracza, czyli własność gwarantowaną przez predykcję.

- [x] **Step 2: Uruchom pełną automatyczną macierz**

Run:

```bash
cargo test --workspace --all-features --locked
cargo test --manifest-path crates/tank-core/Cargo.toml --test replays --locked
cargo fmt --all -- --check
npm run build:wasm
npm test
npm run test:netcode
```

Expected: wszystkie polecenia PASS; test pakietów ≤16/≤120 B oraz progi korekty ≤4/≤1 px raportują się w zestawie.

- [x] **Step 3: Uruchom prawdziwy serwer i klienta**

Terminal 1:

```bash
npm run server
```

Expected: `tank-server nasłuchuje` oraz wygenerowany `dev-cert-hash.json`.

Terminal 2:

```bash
npm run serve:client
```

Expected: statyczny klient pod `http://localhost:8000/`.

- [ ] **Step 4: Wykonaj smoke test w dwóch oknach**

Częściowo potwierdzone przez kontrolera: rzeczywiste WebTransport, create/join, lobby 2/2,
start hosta, dwa canvasy z graczami/HUD i wspólny Game Over po zniszczeniu bazy. Próba
używała ręcznie poprawionego numerycznego URL pinu przed przebudową producenta.
Po przebudowie i restarcie domyślnego serwera potwierdzono także utworzenie pokoju
z niezmienionym, automatycznie opublikowanym URL `https://127.0.0.1:4433`.
Po końcowej poprawce klienta kontroler potwierdził w dwóch świeżych wyciszonych kartach
pokój LPYU, create/join 2/2, start, `PAUSE 2P` wywołane przez gościa i wznowienie hostem.
AI/eksplozje/HUD działały dalej. Reload gościa oraz powrót przed 60 s przywróciły ten sam
świat/teren i sloty (po 3 życia), bez nowego pokoju; host wznowił grę. Obie konsole bez
błędów/ostrzeżeń. Pełna plansza/tally, bonus, subiektywna natychmiastowość lokalnego ruchu/
strzału oraz końcowy smoke solo pozostają otwarte. Próba ponad 60 s jest nierozstrzygająca
(Game Over przed oceną timeoutu). Pełna lista pozostaje bramką otwartą.


1. Otwórz dwie wspierane przeglądarki/okna pod `http://localhost:8000/`.
2. W pierwszym wybierz `MULTIPLAYER` → `ZALOZ POKOJ`; skopiuj 4-znakowy kod.
3. W drugim wybierz `DOLACZ`, wpisz kod, potwierdź Enterem.
4. Host wybiera Stage 1 i startuje Enterem; obie strony widzą żółty/zielony czołg oraz dwa liczniki.
5. Sprawdź natychmiastowy ruch i pocisk lokalny, płynność drugiego gracza/AI, niszczenie cegieł, potwierdzone eksplozje i bonus.
6. Spauzuj dowolnym graczem i wznow drugim; obie strony widzą numer slotu pauzującego.
7. Odłącz sieć/odśwież drugie okno na mniej niż 60 s; po reconnect stan i slot wracają.
8. Powtórz i odczekaj ponad 60 s; pozostający gracz może wrócić do menu albo wybrać dokończenie solo.
9. Zakończ co najmniej jedną planszę; sprawdź dwie kolumny podsumowania i start kolejnej planszy.
10. Uruchom solo i sprawdź ruch, strzał, pauzę i przejście planszy — to końcowy smoke regresji.

- [x] **Step 5: Zaktualizuj README**

Dopisz wymagania: Rust, wasm-pack, przeglądarka z WebTransport; komendy `npm run build:wasm`, `npm run server`, `npm run serve:client`; rolę `dev-cert-hash.json`; parametr `?server=https://host:port`; instrukcję dwóch okien; komunikaty błędów; brak wsparcia starszego Safari; opis 60-sekundowego reconnectu. Zmień architekturę tak, aby wymieniała `js/net/*` i autorytatywny serwer.

- [x] **Step 6: Końcowa weryfikacja i commit**

Run: `git diff --check`; macierz z kroku 2 wykonana dla końcowego kodu, bez bezcelowego powtarzania.
Dodatkowy clippy `-D warnings` pozostaje czerwony przez zastany dług `tank-core`.
Expected: PASS, brak ostrzeżeń whitespace.

```bash
git add tests/net-latency.test.js README.md
git commit -m "test(client): netcode przy RTT 150 ms i instrukcja co-opu"
```

---

## Self-review planu (wykonana)

### Pokrycie specyfikacji Stage C

| Wymaganie | Zadanie |
|---|---|
| WebTransport, jeden stream bi, datagramy | T4 |
| Ręczny wspólny kodek Rust/WASM | T1–T2 |
| Wejście 60 Hz, trzy ramki redundancji, ≤16 B | T2, T6, T9 |
| Migawki 30 Hz, samowystarczalne, ≤120 B | T1, T5, T9 |
| Natychmiastowa predykcja własnego czołgu i pocisku | T3 |
| Reconciliation i replay wejść | T3, T5 |
| Wygładzanie korekty | T3, T8 |
| Interpolacja obcego świata około 33 ms | T5 |
| Trafienia/teren/bonusy/FX wyłącznie z serwera | T5 |
| Multiplayer, załóż/dołącz, kod 4 znaki, stage 1–35 | T6–T7 |
| Żółty/zielony gracz, osobny HUD i tally | T7–T8 |
| Pauza dowolnego gracza i wskazanie autora | T6–T8 |
| Błędy pokoju i wersji | T6–T7 |
| Reconnect tokenem do 60 s, menu/continue solo po limicie | T6–T7 |
| Padnięcie serwera → czytelny komunikat/menu | T4, T6–T7 |
| Test RTT 150 ms i utraty datagramów, korekta surowa/wizualna | T9 |
| Dwie przeglądarki przechodzą co najmniej planszę | T9 |
| Solo bez regresji | constraints, T3, T8–T9 |

### Świadome granice

- Klient nie uruchamia lokalnego AI. Predykcja obejmuje tylko własny ruch i własne pociski; to odpowiada specyfikacji i nie wymaga przesyłania stanu RNG/spawnera.
- Migawka nie przenosi ID każdego pocisku. `owner_id` wystarcza do zastąpienia przewidywanych pocisków autorytatywnymi; interpolacja obcych pocisków paruje najbliższe pociski tego samego właściciela i kierunku w sąsiednich migawkach.
- `PROTOCOL_VERSION` pozostaje 1, ponieważ T1 jest domknięciem planu B przed powstaniem klienta. Jeżeli etap B został już wdrożony lub istnieje kompatybilny klient v1, implementator ma podnieść wersję do 2 jednocześnie w serwerze, WASM i testach handshake.
- UI używa wyłącznie istniejącego canvasa i fontu; brak DOM formularzy i nowych zależności npm.

### Kontrola placeholderów i typów

- Plan nie odwołuje się do niezdefiniowanych publicznych interfejsów: `NetCodec` → `codec.js` → `transport/session`; `PlayerStats.tank_id` → `state` → `prediction/renderer`; `PredictionCore` → `prediction.js` → `state/session`.
- Nazwy pól sieciowych są konsekwentnie camelCase po stronie JS (`tankId`, `ownerId`, `armorHits`, `stageIndex`) i snake_case w Rust.
- Każde zadanie ma własny czerwony test, minimalną implementację, zieloną weryfikację i commit.
