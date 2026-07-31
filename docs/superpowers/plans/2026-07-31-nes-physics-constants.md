# Wierne stałe fizyki NES — plan implementacji

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Skorygować stałe fizyki gry do wartości oryginału NES (wg `docs/nes-physics-reference.md`), z zapisem w klatkach NES i zamrożeniem w manifeście wierności.

**Architecture:** Zmiany niemal wyłącznie w wartościach `js/constants.js` (helpery `pxPerFrame`/`frames`), plus trzy punktowe zmiany logiki: spawner parametryzowany numerem etapu, cykliczny wybór punktu spawnu, strzał gracza wyzwalany zboczem przycisku zamiast trzymaniem (co pozwala usunąć cooldown). Nowa sekcja `physics` manifestu wierności pilnuje wartości.

**Tech Stack:** Vanilla JS (ESM), `node:test` + `node:assert/strict`, bez zależności zewnętrznych.

## Global Constraints

- Katalog roboczy: worktree `/Users/couiz/projects/hyperpowers_test/.claude/worktrees/nes-physics-reference` (branch `worktree-nes-physics-reference`). Wszystkie komendy stamtąd.
- Spec: `docs/superpowers/specs/2026-07-31-nes-physics-constants-design.md`; wartości źródłowe: `docs/nes-physics-reference.md`.
- Przelicznik: 1 klatka NES = `TICK_MS` = 1000/60 ms (świadomie 60 Hz, nie 60,0988).
- Komentarze w kodzie po polsku, styl istniejących plików (patrz sąsiednie komentarze).
- Testy: `npm test` (uruchamia wszystkie); pojedynczy plik: `node --test tests/<plik>.test.js`.
- Po każdym tasku pełny `npm test` musi być zielony — 352 testy bazowe + nowe.
- Commity po polsku, konwencja `feat:`/`test:`/`refactor:` jak w historii repo.

---

### Task 1: Helpery klatkowe i prędkości ruchu/pocisków

**Files:**
- Modify: `js/constants.js:24-26` (helpery przy TICK_MS), `js/constants.js:66-75` (SPEED, BULLET_SPEED)
- Test: `tests/constants.test.js`

**Interfaces:**
- Produces: `export const pxPerFrame = (px) => ...` i `export const frames = (n) => ...` w `js/constants.js` — używane w Taskach 2 i 3. `SPEED.player === 0.045`, `SPEED.basic/power/armor === 0.03`, `SPEED.fast === 0.06`, `BULLET_SPEED === 0.12`, `BULLET_SPEED_FAST === 0.24`.

- [ ] **Step 1: Napisz padający test**

Dopisz na końcu `tests/constants.test.js` (zachowaj istniejące importy; dodaj brakujące symbole do importu z `../js/constants.js`):

```js
test('helpery klatkowe przeliczają klatki NES na jednostki silnika', () => {
  assert.equal(pxPerFrame(1), 0.06);
  assert.equal(pxPerFrame(0.75), 0.045);
  assert.equal(frames(60), 1000);
  assert.ok(Math.abs(frames(640) - 10666.6666667) < 1e-6);
});

test('prędkości ruchu i pocisków odpowiadają oryginałowi NES', () => {
  // Wartości w px/klatkę z disassembly: gracz 0.75, zwykli wrogowie 0.5,
  // fast 1, pocisk 2, szybki pocisk 4 (docs/nes-physics-reference.md §2-3).
  assert.equal(SPEED.player, pxPerFrame(0.75));
  assert.equal(SPEED.basic, pxPerFrame(0.5));
  assert.equal(SPEED.power, pxPerFrame(0.5));
  assert.equal(SPEED.armor, pxPerFrame(0.5));
  assert.equal(SPEED.fast, pxPerFrame(1));
  assert.equal(BULLET_SPEED, pxPerFrame(2));
  assert.equal(BULLET_SPEED_FAST, pxPerFrame(4));
});
```

- [ ] **Step 2: Uruchom test — ma paść**

Run: `node --test tests/constants.test.js`
Expected: FAIL — `pxPerFrame is not defined` (brak eksportu).

- [ ] **Step 3: Minimalna implementacja**

W `js/constants.js` pod `TICK_MS`/`MAX_CATCHUP_TICKS` dodaj:

```js
// Przeliczniki wierności: stałe fizyki zapisujemy w jednostkach oryginału
// (piksele na klatkę NES, klatki NES), a silnik dalej liczy w px/ms i ms.
// 1 klatka NES = TICK_MS; różnicę 0,16% wobec NTSC (60,0988 Hz) pomijamy.
export const pxPerFrame = (px) => px * 60 / 1000; // px/klatkę → px/ms
export const frames = (n) => n * TICK_MS;         // klatki → ms
```

Podmień blok prędkości (usuń stary komentarz „Gracz ~2,9 px/klatkę" — był nieaktualny):

```js
// Prędkości z disassembly oryginału (docs/nes-physics-reference.md §2-3):
// gracz rusza się w 3 z 4 klatek po 1 px, zwykli wrogowie co drugą klatkę,
// fast co klatkę — tu wyrażone jako średnie px/klatkę.
export const SPEED = {
  player: pxPerFrame(0.75),
  basic: pxPerFrame(0.5),
  fast: pxPerFrame(1),
  power: pxPerFrame(0.5),
  armor: pxPerFrame(0.5),
};
export const BULLET_SPEED = pxPerFrame(2);      // $E063: 2 px co klatkę
export const BULLET_SPEED_FAST = pxPerFrame(4); // $E051: 2×2 px co klatkę
```

- [ ] **Step 4: Pełny bieg testów**

Run: `npm test`
Expected: PASS. Testy ruchu/pocisków liczą oczekiwania z tych samych stałych, więc przechodzą bez zmian. Jeśli któryś ma zaszytą starą wartość liczbową (np. `0.048`) — zaktualizuj oczekiwanie na wyrażenie ze stałej (`SPEED.player * dt`), nie na nową liczbę.

- [ ] **Step 5: Commit**

```bash
git add js/constants.js tests/constants.test.js
git commit -m "feat: prędkości ruchu i pocisków wg disassembly NES (helpery pxPerFrame/frames)"
```

---

### Task 2: Timery bonusów, tarcz i szansa strzału AI

**Files:**
- Modify: `js/constants.js:88-95` (SHIELD_MS, SPAWN_SHIELD_MS, CLOCK_FREEZE_MS, SHOVEL_MS), `js/constants.js:105` (AI_SHOOT_CHANCE)
- Test: `tests/constants.test.js`

**Interfaces:**
- Consumes: `frames(n)` z Taska 1.
- Produces: `SHIELD_MS ≈ 10666.67`, `CLOCK_FREEZE_MS ≈ 10666.67`, `SHOVEL_MS ≈ 21333.33`, `SPAWN_SHIELD_MS === 3200`, `AI_SHOOT_CHANCE === 0.03125`.

- [ ] **Step 1: Napisz padający test**

Dopisz do `tests/constants.test.js`:

```js
test('timery bonusów i tarcz odpowiadają oryginałowi NES', () => {
  // Hełm/zegar: 10 jednostek × 64 klatki; łopata: 20 × 64; tarcza po
  // respawnie: 3 × 64 (docs/nes-physics-reference.md §9).
  assert.equal(SHIELD_MS, frames(640));
  assert.equal(CLOCK_FREEZE_MS, frames(640));
  assert.equal(SHOVEL_MS, frames(1280));
  assert.equal(SPAWN_SHIELD_MS, frames(192));
  // Wrogowie: szansa strzału random & $1F == 0 → 1/32 na klatkę ($E174).
  assert.equal(AI_SHOOT_CHANCE, 1 / 32);
});
```

- [ ] **Step 2: Uruchom test — ma paść**

Run: `node --test tests/constants.test.js`
Expected: FAIL — `SHIELD_MS` wynosi 10000, oczekiwano ≈10666,67.

- [ ] **Step 3: Minimalna implementacja**

W `js/constants.js`:

```js
export const SHIELD_MS = frames(640);        // hełm: 10 × 64 klatki ($E9F0)
export const SPAWN_SHIELD_MS = frames(192);  // po respawnie: 3 × 64 klatki ($E3C1)
```

```js
export const CLOCK_FREEZE_MS = frames(640);  // zegar: 10 × 64 klatki ($E9F5)
export const SHOVEL_MS = frames(1280);       // łopata: 20 × 64 klatki ($E9FB)
```

```js
export const AI_SHOOT_CHANCE = 1 / 32;  // $E174: random & $1F == 0, raz na klatkę
```

(`RESPAWN_DELAY_MS`, `SHIELD_BLINK_MS`, `SPAWN_BLINK_MS` zostają bez zmian.)

- [ ] **Step 4: Pełny bieg testów**

Run: `npm test`
Expected: PASS. `tests/stage-lifecycle.test.js:115` zakłada `SHIELD_MS > SPAWN_SHIELD_MS` — nadal prawda (10666,7 > 3200). Testy porównujące `state.player.shieldMs` ze stałą przechodzą bez zmian, bo używają symbolu, nie liczby.

- [ ] **Step 5: Commit**

```bash
git add js/constants.js tests/constants.test.js
git commit -m "feat: timery hełmu, zegara, łopaty i szansa strzału AI wg oryginału NES"
```

---

### Task 3: Interwał spawnu zależny od etapu

**Files:**
- Modify: `js/constants.js:102` (usunięcie `SPAWN_INTERVAL_MS`, dodanie `spawnIntervalMs`), `js/enemy-ai.js:1-5,30-37,59` (sygnatura `createSpawner`, użycie interwału), `js/game.js:99,193` (przekazanie numeru etapu)
- Test: `tests/constants.test.js`, `tests/enemy-ai.test.js`

**Interfaces:**
- Consumes: `frames(n)` z Taska 1.
- Produces: `export function spawnIntervalMs(stageNumber)` w `js/constants.js`; nowa sygnatura `createSpawner(mix, stageNumber, rng = Math.random)` zwracająca spawner z polem `intervalMs` — Task 4 modyfikuje ten sam `trySpawn`.

- [ ] **Step 1: Napisz padający test formuły**

Dopisz do `tests/constants.test.js`:

```js
test('interwał spawnu wrogów maleje z numerem etapu jak w oryginale', () => {
  // $C39C-$C3A7: interwał = 190 − 4×etap klatek; etapy 36+ liczą się jak 35.
  assert.equal(spawnIntervalMs(1), frames(186));   // 3100 ms
  assert.equal(spawnIntervalMs(20), frames(110));
  assert.equal(spawnIntervalMs(35), frames(50));   // ≈833 ms
  assert.equal(spawnIntervalMs(36), spawnIntervalMs(35));
  assert.equal(spawnIntervalMs(100), spawnIntervalMs(35));
});
```

- [ ] **Step 2: Uruchom test — ma paść**

Run: `node --test tests/constants.test.js`
Expected: FAIL — `spawnIntervalMs is not defined`.

- [ ] **Step 3: Implementacja formuły**

W `js/constants.js` zastąp linię `export const SPAWN_INTERVAL_MS = 3000;`:

```js
// Interwał spawnu wrogów wg oryginału ($C39C-$C3A7): 190 − 4×etap klatek,
// od etapu 36 wzwyż jak dla etapu 35. W trybie 1P bez korekty −20 klatek za 2P.
export function spawnIntervalMs(stageNumber) {
  return frames(190 - 4 * Math.min(stageNumber, 35));
}
```

- [ ] **Step 4: Napisz padający test spawnera**

W `tests/enemy-ai.test.js` dopisz (obok istniejących testów spawnera; `MIX` i `seededRng` już tam są):

```js
test('spawner używa interwału z formuły etapu, nie stałej', () => {
  const spawner = createSpawner(MIX, 35, seededRng([0.5]));
  assert.equal(spawner.intervalMs, spawnIntervalMs(35));
});
```

Dodaj `spawnIntervalMs` do importu z `../js/constants.js` w tym pliku.

- [ ] **Step 5: Uruchom test — ma paść**

Run: `node --test tests/enemy-ai.test.js`
Expected: FAIL — `spawner.intervalMs` jest `undefined` (stara sygnatura traktuje `35` jako `rng`).

- [ ] **Step 6: Implementacja spawnera**

W `js/enemy-ai.js`:
- w imporcie z `./constants.js` usuń `SPAWN_INTERVAL_MS`, dodaj `spawnIntervalMs`;
- zmień `createSpawner`:

```js
export function createSpawner(mix, stageNumber, rng = Math.random) {
  return {
    rng,
    queue: buildQueue(mix, rng),
    spawnedCount: 0,
    cooldownMs: 0,
    // Tempo wjazdu kolejnych wrogów zależy od etapu, jak w oryginale.
    intervalMs: spawnIntervalMs(stageNumber),
  };
}
```

- w `trySpawn` zamień `spawner.cooldownMs = SPAWN_INTERVAL_MS;` na `spawner.cooldownMs = spawner.intervalMs;`.

W `js/game.js` zaktualizuj oba wywołania (linie 99 i 193), używając istniejącej funkcji `stageLabel`:

```js
spawner: createSpawner(STAGE_ENEMY_MIX[mapIndex], stageLabel(stageIndex), rng),
```

```js
state.spawner = createSpawner(STAGE_ENEMY_MIX[mapIndex], stageLabel(stageIndex), state.rng);
```

W `tests/enemy-ai.test.js` zaktualizuj wszystkie istniejące wywołania `createSpawner(MIX, <rng>)` → `createSpawner(MIX, 1, <rng>)` (linie 54, 74, 107, 112, 126, 138, 150, 166, 176; w linii 107 pierwszy argument to `{ basic: 10, fast: 3 }` — też dostaje `1` jako drugi).

- [ ] **Step 7: Pełny bieg testów**

Run: `npm test`
Expected: PASS. Jeśli inne testy tworzą spawner przez `createGameState`/`startStage`, nie wymagają zmian. Jeśli któryś test zakładał stałą 3000 ms między spawnami (np. przewijając czas `trySpawn`-em), zaktualizuj przewijany czas na `spawnIntervalMs(1)`.

- [ ] **Step 8: Commit**

```bash
git add js/constants.js js/enemy-ai.js js/game.js tests/constants.test.js tests/enemy-ai.test.js
git commit -m "feat: interwał spawnu wrogów wg formuły oryginału 190−4×etap"
```

---

### Task 4: Cykliczny punkt spawnu wrogów

**Files:**
- Modify: `js/enemy-ai.js:30-66` (`createSpawner`, `trySpawn`)
- Test: `tests/enemy-ai.test.js`

**Interfaces:**
- Consumes: spawner z Taska 3 (pole `intervalMs`).
- Produces: spawner z polem `spawnPointIndex`; `trySpawn` wybiera punkty w kolejności środek → prawy → lewy → środek… (jak `$E37C`: `INC` przed użyciem, start od 0), a przy zablokowanym punkcie nie przesuwa cyklu.

- [ ] **Step 1: Napisz padające testy**

Dopisz do `tests/enemy-ai.test.js` (funkcje pomocnicze `emptyLevel`/mapy są już w pliku — użyj tych samych, którymi istniejące testy `trySpawn` budują poziom; `ENEMY_SPAWNS` dodaj do importu z `../js/constants.js`):

```js
test('punkty spawnu idą cyklicznie: środek, prawy, lewy — jak w oryginale', () => {
  // $E37C: indeks jest inkrementowany PRZED użyciem i startuje z 0,
  // więc pierwszy wróg wyjeżdża ze środka, nie z lewej.
  const level = emptyLevel();
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
  const tanks = [];
  const expected = [ENEMY_SPAWNS[1], ENEMY_SPAWNS[2], ENEMY_SPAWNS[0], ENEMY_SPAWNS[1]];
  for (const point of expected) {
    const tank = trySpawn(spawner, level, tanks, spawnIntervalMs(1));
    assert.equal(tank.rect.x, point.x);
    assert.equal(tank.rect.y, point.y);
    // Zabieramy czołg z planszy, żeby nie blokował kolejnego punktu
    // i nie dobijał do limitu na ekranie.
    tank.dead = true;
    tanks.push(tank);
  }
});

test('zablokowany punkt spawnu nie przesuwa cyklu', () => {
  const level = emptyLevel();
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
  // Czołg okupuje środkowy punkt — pierwszy w cyklu.
  const blocker = createTank({
    side: 'enemy', kind: 'basic', x: ENEMY_SPAWNS[1].x, y: ENEMY_SPAWNS[1].y, dir: DIR.DOWN,
  });
  const tanks = [blocker];
  assert.equal(trySpawn(spawner, level, tanks, spawnIntervalMs(1)), null);
  // Po zwolnieniu punktu spawn wychodzi wciąż ze środka.
  blocker.dead = true;
  const tank = trySpawn(spawner, level, tanks, spawnIntervalMs(1));
  assert.equal(tank.rect.x, ENEMY_SPAWNS[1].x);
});
```

Jeśli `createTank`/`DIR` nie są importowane w tym pliku testowym, dodaj `createTank` z `../js/entities/tank.js` i `DIR` do importu z `../js/constants.js`.

- [ ] **Step 2: Uruchom testy — mają paść**

Run: `node --test tests/enemy-ai.test.js`
Expected: FAIL — przy `rng = 0.5` stary kod losuje zawsze środkowy punkt, więc drugi oczekiwany punkt (prawy) się nie zgadza.

- [ ] **Step 3: Implementacja**

W `js/enemy-ai.js`:
- do obiektu zwracanego przez `createSpawner` dodaj pole:

```js
    // Cykl punktów spawnu jak w oryginale ($E37C): inkrement przed użyciem,
    // start od 0 — pierwszy wróg wyjeżdża więc ze środka planszy.
    spawnPointIndex: 0,
```

- w `trySpawn` zastąp linię losującą punkt:

```js
  const nextIndex = (spawner.spawnPointIndex + 1) % ENEMY_SPAWNS.length;
  const point = ENEMY_SPAWNS[nextIndex];
  const rect = { x: point.x, y: point.y, w: TANK_PX, h: TANK_PX };
  // Zajęty punkt startowy — próbujemy ponownie w następnym kroku,
  // nie przesuwając cyklu (oryginał przesuwa indeks dopiero przy udanym spawnie).
  if (tankBlocked(rect, level) || firstTankOverlap(rect, tanks, null)) return null;
  spawner.spawnPointIndex = nextIndex;
```

Uwaga: oryginał inkrementuje indeks przed sprawdzeniem, ale przy nieudanym
spawnie w ogóle nie dochodzi do wyboru punktu (bramka `tank_flags` jest
wcześniej) — nasza wersja odwzorowuje efekt: cykl przesuwa się tylko przy
udanym spawnie.

- [ ] **Step 4: Pełny bieg testów**

Run: `npm test`
Expected: PASS. Test `tests/enemy-ai.test.js:176` („zawsze pierwszy punkt", `() => 0`) opierał się na losowaniu punktu — zaktualizuj jego oczekiwania: przy cyklu pierwszy spawn wychodzi z `ENEMY_SPAWNS[1]` (środek). `rng` w spawnerze służy teraz wyłącznie tasowaniu kolejki typów.

- [ ] **Step 5: Commit**

```bash
git add js/enemy-ai.js tests/enemy-ai.test.js
git commit -m "feat: cykliczne punkty spawnu wrogów (środek→prawy→lewy) jak w oryginale"
```

---

### Task 5: Strzał na wciśnięcie, bez cooldownu

**Files:**
- Modify: `js/input.js:30-46` (`press` — akcja `shoot`), `js/input.js:63-65` (usunięcie `isShooting`), `js/main.js:99` (`consumeAction('shoot')`), `js/game.js:2-3,22-38` (usunięcie bramki cooldownu), `js/game.js:247` (konsumpcja zdarzenia), `js/entities/tank.js:26,46` (usunięcie `shootCooldownMs`), `js/constants.js:82-86` (usunięcie `SHOOT_COOLDOWN_MS`)
- Test: `tests/input.test.js`, `tests/player.test.js`, `tests/audio.test.js`

**Interfaces:**
- Consumes: nic z poprzednich tasków.
- Produces: `input.press('Space')` kolejkuje akcję `'shoot'` (konsumowaną przez `consumeAction('shoot')`); `state.controls.shoot` jest jednorazowym zdarzeniem — `tick` zeruje je po odczycie; `canShoot(state, tank)` sprawdza wyłącznie limit pocisków w locie.

- [ ] **Step 1: Napisz padające testy inputu**

W `tests/input.test.js` zastąp asercje `isShooting` (linie 46-50 i 138-142) testami zdarzenia:

```js
test('Space kolejkuje jednorazową akcję shoot', () => {
  const input = createInput();
  input.press('Space');
  assert.equal(input.consumeAction('shoot'), true);
  // Zdarzenie jest skonsumowane — trzymanie klawisza nie strzela ponownie.
  assert.equal(input.consumeAction('shoot'), false);
  input.release('Space');
  input.press('Space');
  assert.equal(input.consumeAction('shoot'), true, 'nowe wciśnięcie = nowy strzał');
});
```

Dostosuj test z linii 138-142 (scenariusz czyszczenia stanu) do tej samej semantyki: po `release('Space')` niepobrana akcja `shoot` może pozostać w kolejce — sprawdzaj `consumeAction`, nie stan trzymania. Jeżeli test dotyczył „strzał nie zostaje wciśnięty po utracie fokusa", jego nowa postać:

```js
  input.press('Space');
  input.blur();
  assert.equal(input.consumeAction('shoot'), true,
    'blur nie gubi zakolejkowanego strzału — konsumuje go dopiero pętla');
```

(jeśli `createInput` nie ma `blur`, zostaw oryginalny scenariusz z `release` i tylko podmień `isShooting` na `consumeAction`).

- [ ] **Step 2: Uruchom testy — mają paść**

Run: `node --test tests/input.test.js`
Expected: FAIL — `consumeAction('shoot')` zwraca `false`, bo Space nie kolejkuje akcji.

- [ ] **Step 3: Implementacja inputu**

W `js/input.js`, w `press()`, w bloku `if (!wasHeld)` dodaj obok akcji z `ACTION_KEYS`:

```js
        // Strzał celowo poza ACTION_KEYS: to akcja rozgrywki, nie menu —
        // maszyna ekranów nie musi go znać ani czyścić.
        if (code === 'Space') pending.add('shoot');
```

Usuń metodę `isShooting()`. W `js/main.js:99` zamień:

```js
      app.state.controls.shoot = input.consumeAction('shoot');
```

- [ ] **Step 4: Napisz padające testy strzału bez cooldownu**

W `tests/player.test.js` zastąp testy oparte na `SHOOT_COOLDOWN_MS` (okolice linii 40-90; usuń `SHOOT_COOLDOWN_MS` z importu):

```js
test('strzał nie ma cooldownu — limituje wyłącznie pocisk w locie', () => {
  const state = createGameState({ stageIndex: 0, rng: () => 0.5 });
  assert.ok(shoot(state, state.player), 'pierwszy strzał wychodzi');
  assert.equal(shoot(state, state.player), null, 'drugi pocisk nie wyjdzie, póki pierwszy leci');
  // Pocisk ginie — kolejny strzał możliwy natychmiast, bez odczekiwania.
  state.bullets[0].dead = true;
  assert.ok(shoot(state, state.player), 'po śmierci pocisku strzał wychodzi od razu');
});

test('controls.shoot działa jak zdarzenie: jeden tick, jeden strzał', () => {
  const state = createGameState({ stageIndex: 0, rng: () => 0.5 });
  state.controls.shoot = true;
  tick(state, TICK_MS);
  const after = state.bullets.filter((b) => !b.dead).length;
  assert.equal(after, 1);
  // tick skonsumował zdarzenie — bez nowego wciśnięcia nie ma drugiego strzału.
  assert.equal(state.controls.shoot, false);
  tick(state, TICK_MS);
  assert.equal(state.bullets.filter((b) => !b.dead).length, 1);
});
```

(dostosuj do istniejących helperów pliku — jeżeli testy budują stan przez
lokalne funkcje pomocnicze, użyj ich zamiast surowego `createGameState`).

- [ ] **Step 5: Uruchom testy — mają paść**

Run: `node --test tests/player.test.js`
Expected: FAIL — `shoot` blokuje drugi strzał cooldownem mimo martwego pocisku, a `controls.shoot` nie jest zerowane.

- [ ] **Step 6: Implementacja strzału**

W `js/game.js`:
- z importu usuń `SHOOT_COOLDOWN_MS`;
- w `canShoot` usuń linię `if ((tank.shootCooldownMs ?? 0) > 0) return false;` i zaktualizuj komentarz nad funkcją:

```js
// Jedyną bramką jest limit pocisków w locie — jak w oryginale, gdzie strzał
// wyzwala zbocze przycisku ($E122), więc „karabin maszynowy" z trzymania
// nie istnieje i cooldown czasowy nie jest potrzebny.
```

- w `shoot` usuń linię `tank.shootCooldownMs = SHOOT_COOLDOWN_MS;`;
- w `tick` (linia 247) skonsumuj zdarzenie:

```js
  if (state.controls.shoot && !state.player.dead) shoot(state, state.player);
  state.controls.shoot = false;
```

W `js/entities/tank.js` usuń pole `shootCooldownMs: 0` z `createTank` i linię
dekrementującą je w `updateTimers`. W `js/constants.js` usuń `SHOOT_COOLDOWN_MS`
wraz z komentarzem nad nim (uzasadnienie przestało obowiązywać).

- [ ] **Step 7: Pełny bieg testów i aktualizacja audio.test**

Run: `npm test`
Expected: `tests/audio.test.js` (test „gra zgłasza wyłącznie nazwy z SOUND_NAMES", linia ~735) nadal przechodzi — ustawia `controls.shoot = true` w każdej iteracji, co po zmianie znaczy „wciśnięcie co tick"; zaktualizuj tylko nieaktualny komentarz o SHOOT_COOLDOWN_MS:

```js
    // Spust wciskany w każdym ticku: po przejściu na strzał-zdarzenie tempo
    // ogranicza wyłącznie limit pocisków w locie, jak w oryginale.
```

Gdyby inne testy ustawiały `controls.shoot = true` raz i oczekiwały serii
strzałów w kolejnych tickach — ustawiaj flagę przed każdym `tick`.

- [ ] **Step 8: Commit**

```bash
git add js/input.js js/main.js js/game.js js/entities/tank.js js/constants.js tests/input.test.js tests/player.test.js tests/audio.test.js
git commit -m "feat: strzał na wciśnięcie bez cooldownu, jak ram_btn_press w oryginale"
```

---

### Task 6: Sekcja physics w manifeście wierności

**Files:**
- Modify: `tests/gen-fidelity-manifest.mjs` (sekcja `physics`), `tests/fidelity-manifest.json` (regeneracja), `tests/fidelity.test.js` (nowy test)

**Interfaces:**
- Consumes: wszystkie stałe z Tasków 1-3 (`SPEED`, `BULLET_SPEED`, `BULLET_SPEED_FAST`, `SHIELD_MS`, `CLOCK_FREEZE_MS`, `SHOVEL_MS`, `SPAWN_SHIELD_MS`, `AI_SHOOT_CHANCE`, `spawnIntervalMs`).
- Produces: `manifest.physics` — mapa `nazwa → { value, nesFrames|nesPxPerFrame|nesNote|nesFormula, rom }`.

- [ ] **Step 1: Napisz padający test**

Dopisz do `tests/fidelity.test.js` (rozszerz import o stałe z `../js/constants.js`):

```js
import {
  SPEED, BULLET_SPEED, BULLET_SPEED_FAST, SHIELD_MS, CLOCK_FREEZE_MS,
  SHOVEL_MS, SPAWN_SHIELD_MS, AI_SHOOT_CHANCE, spawnIntervalMs,
} from '../js/constants.js';

const closeTo = (actual, expected, name) => assert.ok(
  Math.abs(actual - expected) < 1e-6,
  `${name}: ${actual} ≠ ${expected} (manifest wierności)`,
);

test('stałe fizyki zgodne z manifestem wierności', () => {
  const p = manifest.physics;
  closeTo(SPEED.player, p.speedPlayer.value, 'speedPlayer');
  closeTo(SPEED.basic, p.speedBasic.value, 'speedBasic');
  closeTo(SPEED.fast, p.speedFast.value, 'speedFast');
  closeTo(SPEED.power, p.speedPower.value, 'speedPower');
  closeTo(SPEED.armor, p.speedArmor.value, 'speedArmor');
  closeTo(BULLET_SPEED, p.bulletSpeed.value, 'bulletSpeed');
  closeTo(BULLET_SPEED_FAST, p.bulletSpeedFast.value, 'bulletSpeedFast');
  closeTo(SHIELD_MS, p.shieldMs.value, 'shieldMs');
  closeTo(CLOCK_FREEZE_MS, p.clockFreezeMs.value, 'clockFreezeMs');
  closeTo(SHOVEL_MS, p.shovelMs.value, 'shovelMs');
  closeTo(SPAWN_SHIELD_MS, p.spawnShieldMs.value, 'spawnShieldMs');
  closeTo(AI_SHOOT_CHANCE, p.aiShootChance.value, 'aiShootChance');
  closeTo(spawnIntervalMs(1), p.spawnIntervalStage1Ms.value, 'spawnIntervalStage1Ms');
  closeTo(spawnIntervalMs(35), p.spawnIntervalStage35Ms.value, 'spawnIntervalStage35Ms');
});
```

- [ ] **Step 2: Uruchom test — ma paść**

Run: `node --test tests/fidelity.test.js`
Expected: FAIL — `manifest.physics` jest `undefined`.

- [ ] **Step 3: Implementacja w generatorze i regeneracja**

W `tests/gen-fidelity-manifest.mjs` dodaj do obiektu `manifest` sekcję —
wartości wpisane literalnie (NIE importuj ich z `constants.js`: manifest ma
być niezależnym punktem odniesienia, żeby przypadkowa zmiana stałej nie
przegenerowała się w „nową prawdę"):

```js
  // Stałe fizyki zweryfikowane względem disassembly oryginału
  // (docs/nes-physics-reference.md). Wartości w jednostkach silnika,
  // obok źródło w klatkach NES i adres procedury w ROM.
  physics: {
    speedPlayer: { value: 0.045, nesPxPerFrame: 0.75, rom: '$DC09' },
    speedBasic: { value: 0.03, nesPxPerFrame: 0.5, rom: '$DC2D' },
    speedFast: { value: 0.06, nesPxPerFrame: 1, rom: '$DC29' },
    speedPower: { value: 0.03, nesPxPerFrame: 0.5, rom: '$DC2D' },
    speedArmor: { value: 0.03, nesPxPerFrame: 0.5, rom: '$DC2D' },
    bulletSpeed: { value: 0.12, nesPxPerFrame: 2, rom: '$E063' },
    bulletSpeedFast: { value: 0.24, nesPxPerFrame: 4, rom: '$E051' },
    shieldMs: { value: 10666.666667, nesFrames: 640, rom: '$E9F0' },
    clockFreezeMs: { value: 10666.666667, nesFrames: 640, rom: '$E9F5' },
    shovelMs: { value: 21333.333333, nesFrames: 1280, rom: '$E9FB' },
    spawnShieldMs: { value: 3200, nesFrames: 192, rom: '$E3C1' },
    aiShootChance: { value: 0.03125, nesNote: '1/32 na klatkę', rom: '$E174' },
    spawnIntervalStage1Ms: { value: 3100, nesFormula: '190-4*stage', rom: '$C39C' },
    spawnIntervalStage35Ms: { value: 833.333333, nesFormula: '190-4*stage', rom: '$C39C' },
  },
```

Run: `node tests/gen-fidelity-manifest.mjs`
Expected: nadpisany `tests/fidelity-manifest.json` zawiera sekcje `palette`,
`bitmaps`, `directional`, `maps` (niezmienione) i nową `physics`.

- [ ] **Step 4: Pełny bieg testów**

Run: `npm test`
Expected: PASS — w tym nowy test zgodności physics.

- [ ] **Step 5: Commit**

```bash
git add tests/gen-fidelity-manifest.mjs tests/fidelity-manifest.json tests/fidelity.test.js
git commit -m "test: sekcja physics w manifeście wierności zamraża stałe fizyki NES"
```

---

### Task 7: Weryfikacja końcowa

**Files:**
- Modify: brak (tylko weryfikacja i ewentualne poprawki znalezione po drodze)

**Interfaces:**
- Consumes: całość Tasków 1-6.
- Produces: zielony pełny bieg testów na gałęzi worktree.

- [ ] **Step 1: Pełny bieg testów**

Run: `npm test`
Expected: wszystkie testy PASS (352 bazowe + nowe z Tasków 1-6), 0 fail.

- [ ] **Step 2: Szybki przegląd zgodności ze spec**

Sprawdź listą: helpery ✓, 7 prędkości ✓, 4 timery ✓, `AI_SHOOT_CHANCE` ✓,
`SHOOT_COOLDOWN_MS` nie istnieje w repo (`grep -rn SHOOT_COOLDOWN_MS js tests`
zwraca pusto) ✓, `SPAWN_INTERVAL_MS` nie istnieje ✓, `spawnIntervalMs` używane
przez spawner ✓, cykl punktów spawnu ✓, sekcja `physics` w manifeście ✓.

- [ ] **Step 3: Uruchom grę ręcznie (smoke test)**

Run: `npx serve .` (albo dowolny serwer statyczny) i otwórz `index.html`.
Sprawdź: czołg jedzie zauważalnie szybciej od zwykłych wrogów, pociski są
wolniejsze niż dotąd, spacja strzela pojedynczo (trzymanie nie strzela serią),
wrogowie wyjeżdżają najpierw ze środka planszy.

- [ ] **Step 4: Commit końcowy (jeśli były poprawki)**

```bash
git status --short   # puste = nic do commitowania, task zamknięty
```
