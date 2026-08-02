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
