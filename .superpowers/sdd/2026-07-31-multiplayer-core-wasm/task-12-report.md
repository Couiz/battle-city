# Task 12: Gra solo na rdzeniu WASM — raport

## Zakres

- Dodano `js/core.js`: jednorazową asynchroniczną inicjalizację WASM oraz
  mutowalną fasadę pełnego snapshotu dla ekranów, HUD-u, renderera i audio.
- Zachowano tożsamość `controls` i `sounds`; `player` po każdym odświeżeniu
  wskazuje obiekt z aktualnej tablicy `tanks`.
- `main.js` czeka na WASM przed utworzeniem aplikacji; ekran tytułowy przekazuje
  do rdzenia deterministyczny seed z wstrzykniętego `rng`.
- HUD i pomocniki planszy czytają wyłącznie pola snapshotu. `levels-data.js`
  pozostaje źródłem prawdy dla generatora danych Rust.
- Usunięto wskazane moduły symulacji JS i osiem odpowiadających im zestawów
  testów; testy logiki żyją w Rust. Rejestratora replay nie uruchamiano ani nie
  regenerowano zamrożonych fixtures — po usunięciu `game.js` jest celowo
  nieużywalny.
- Testy ekranów i audio korzystają z rzeczywistego `GameCore`, bez mutowania
  kopii snapshotu w celu wymuszenia wyników. Testy renderera/HUD-u zachowały
  dotychczasowe szczegółowe asercje prezentacji.
- Po review przeniesiono do Rust strażniki grywalności wszystkich map oraz
  precyzyjne kontrakty kolejności i krotności zdarzeń audio, zamiast tracić je
  razem z testami starego symulatora.
- README opisuje Rust, `wasm-pack`, lokalny build `pkg/` i aktualną architekturę;
  repozytorium nadal nie wersjonuje binariów.

## TDD

- RED: kolejno brakowało modułu `core.js`, inicjalizacji, konstruktora fasady,
  delegacji `tick`/`startStage` i inicjalizacji browser bootstrapu.
- GREEN: sześć testów adaptera sprawdza eksporty, współdzieloną inicjalizację,
  komplet pól snapshotu, stabilne referencje, etap 35 -> 1 oraz pole `value`
  efektu widoczne dla renderera.
- Po migracji ekranów testy najpierw ujawniły różnicę deterministycznego
  przebiegu dla kroku 16 ms; użycie produkcyjnego `TICK_MS` przywróciło
  stabilny przepływ bez zmian rdzenia.

## Weryfikacja

- `npm run build:wasm`: sukces; `wasm-bindgen`/`wasm-opt` wymagał wykonania poza
  ograniczonym sandboxem. Wygenerowany `pkg/` pozostał ignorowany.
- `npm test`: 211/211.
- `npm run test:core`: 155/155, w tym złoty replay 300/300 checkpointów,
  siedem testów grywalności map i siedem kontraktów audio.
- `cargo test --manifest-path crates/tank-core/Cargo.toml --features wasm`:
  156/156, w tym kontrakt snapshotu z Task 11.
- Jawny smoke Node załadował bajty `.wasm`, wykonał tick etapu 35 i potwierdził
  `Uint8Array`, stabilne `controls`/`sounds`, `player` z `tanks` oraz `shoot`.
- Smoke w przeglądarce pod `http://localhost:8000/` został podjęty, lecz runtime
  nie udostępniał żadnego backendu przeglądarki (`agent.browsers.list()` = `[]`).
  Nie zastępowano tej ręcznej oceny emulacją ani nie deklarowano UI jako
  zweryfikowanego.
- `git diff --check`: bez błędów. Nieśledzone `Cargo.lock` i
  `package-lock.json` pozostały poza zakresem.

Commit message: `feat: gra solo działa na rdzeniu tank-core w WASM`

## Fix round 1

### Zakres i testy pokrywające

- `js/core.js` konsumuje `controls.shoot` bezpośrednio po przekazaniu sterowania
  do `GameCore`; nie podmienia obiektu `controls`.
- `tests/core.test.js` dodaje regresję jednego ticku: stabilna tożsamość
  `controls`, wyzerowanie `shoot` po przekazaniu oraz brak ponownego strzału
  przez 50 kolejnych ticków.
- `crates/tank-core/tests/sounds.rs` prowadzi pociski przez produkcyjny `tick`
  i sprawdza dokładne nazwy, kolejność oraz krotność dla: pancernego wroga,
  migającego wroga, gracza z tarczą, śmiertelnych trafień obu stron, cegły,
  stali, jednoczesnego trafienia cegły i stali oraz bazy z game over.

### TDD i weryfikacja

- RED: `node --test --test-name-pattern='one-tick facade' tests/core.test.js`
  — 0/1; `controls.shoot` pozostało `true` zamiast `false`.
- GREEN: ten sam command — 1/1.
- `cargo test --manifest-path crates/tank-core/Cargo.toml --test sounds` — 14/14.
- `npm test` — 212/212.
- `npm run test:core` — 162/162, w tym golden replay.
- `cargo test --manifest-path crates/tank-core/Cargo.toml --features wasm` —
  163/163, w tym kontrakt snapshotu.
- `rustfmt --edition 2021 --check crates/tank-core/tests/sounds.rs` oraz
  `git diff --check` — bez błędów.

### Zmienione pliki i samoprzegląd

- Zmieniono wyłącznie `js/core.js`, `tests/core.test.js`,
  `crates/tank-core/tests/sounds.rs` i ten raport.
- Flaga jest zerowana po udanym `set_controls`, ale przed `core.tick`, więc
  wyjątek podczas ticku nie zostawia zdarzenia do ponownego wysłania.
- Testy audio izolują spawner i zamrożone cele, aby lista `sounds` pochodziła
  wyłącznie z badanego zderzenia; nie zmieniono produkcyjnej logiki Rust.
- Nieśledzone `Cargo.lock` i `package-lock.json` nadal pozostają poza zakresem.
