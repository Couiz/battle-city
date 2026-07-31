# Spec: wierne stałe fizyki NES (korekta wartości)

Data: 2026-07-31
Źródło prawdy: `docs/nes-physics-reference.md` (stałe wyciągnięte z disassembly
Battle City (J), z adresami ROM).

## Cel

Skorygować wartości stałych fizyki do oryginału NES bez zmiany modelu czasu.
Zostaje pętla fixed-timestep 60 Hz (`TICK_MS = 1000/60`) i logika w ms.
Przelicznik: **1 klatka NES = TICK_MS**. Świadomie pomijamy różnicę 0,16%
wobec NTSC (60,0988 Hz) — niemierzalna, a utrzymuje okrągłe liczby.

Poza zakresem (świadomie): pełny klatkowy model ruchu (kadencje 3/4 itd.),
fazowe AI wrogów, migotanie muru pod koniec łopaty, tryb 2P, licznikowy ślizg
na lodzie. Wszystko udokumentowane w referencji na przyszłość.

## Zmiany w `js/constants.js`

Dwa helpery (zdefiniowane przy `TICK_MS`):

```js
export const pxPerFrame = (px) => px * 60 / 1000; // px na klatkę NES → px/ms
export const frames = (n) => n * TICK_MS;         // klatki NES → ms
```

| Stała | Teraz | Nowy zapis | Efektywnie | ROM |
|---|---|---|---|---|
| `SPEED.player` | 0.048 | `pxPerFrame(0.75)` | 0.045 px/ms | $DC09 |
| `SPEED.basic` | 0.036 | `pxPerFrame(0.5)` | 0.030 | $DC2D |
| `SPEED.power` | 0.036 | `pxPerFrame(0.5)` | 0.030 | $DC2D |
| `SPEED.armor` | 0.036 | `pxPerFrame(0.5)` | 0.030 | $DC2D |
| `SPEED.fast` | 0.072 | `pxPerFrame(1)` | 0.060 | $DC29 |
| `BULLET_SPEED` | 0.18 | `pxPerFrame(2)` | 0.120 | $E063 |
| `BULLET_SPEED_FAST` | 0.27 | `pxPerFrame(4)` | 0.240 | $E051 |
| `SHIELD_MS` (hełm) | 10000 | `frames(640)` | ≈10666,7 | $E9F0 |
| `CLOCK_FREEZE_MS` | 8000 | `frames(640)` | ≈10666,7 | $E9F5 |
| `SHOVEL_MS` | 20000 | `frames(1280)` | ≈21333,3 | $E9FB |
| `SPAWN_SHIELD_MS` | 3000 | `frames(192)` | 3200 | $E3C1 |
| `AI_SHOOT_CHANCE` | 0.02 | `1 / 32` | 0.03125/tick | $E174 |
| `SHOOT_COOLDOWN_MS` | 250 | **usunięta** | — | brak w oryginale |
| `SPAWN_INTERVAL_MS` | 3000 | **zastąpiona** funkcją | patrz niżej | $C39C–$C3A7 |

Nowa funkcja (w `constants.js`, obok stałych spawnu):

```js
// Interwał spawnu wrogów wg oryginału: 190 − 4×etap klatek, etapy 36+ jak 35.
export function spawnIntervalMs(stageNumber) {
  return frames(190 - 4 * Math.min(stageNumber, 35));
}
```

Etap 1 → ≈3100 ms, etap 35 → ≈833 ms.

Bez zmian: `ICE_SLIDE_MS` (oryginalna wartość niezweryfikowana), `SPAWN_BLINK_MS`,
`RESPAWN_DELAY_MS`, `TREAD_MS`, `AI_TURN_MIN/MAX_MS`, `AI_TARGET_BIAS`,
stałe ekranów. `FLASHING_INDEXES = [4, 11, 18]` i `MAX_ENEMIES_ON_FIELD = 4`
już są zgodne z oryginałem.

## Zmiany logiki (minimalne, trzy punkty)

1. **Spawner zależny od etapu** (`js/enemy-ai.js`): `createSpawner` przyjmuje
   numer etapu (liczony od 1, jak `stageLabel` w `game.js`) i zapamiętuje
   `intervalMs = spawnIntervalMs(stage)`; `trySpawn` używa `spawner.intervalMs`
   zamiast `SPAWN_INTERVAL_MS`. Wołający (`startStage` w `game.js`) przekazuje
   numer etapu.

2. **Cykliczny punkt spawnu** (`js/enemy-ai.js`): zamiast losowania z `rng()`
   licznik `spawner.spawnPointIndex` inkrementowany modulo długość
   `ENEMY_SPAWNS`, w kolejności lewy → środek → prawy (jak `$E37C`).
   Gdy punkt zajęty, próba ponawiana w kolejnym ticku **bez** przesuwania
   licznika (oryginał przesuwa indeks dopiero przy udanym spawnie).

3. **Strzał gracza na wciśnięcie** (`js/main.js`, `js/game.js`, `js/input.js`):
   `controls.shoot` zasilany zdarzeniem zbocza (mechanizm `pending`/
   `consumeAction('shoot')` w `input.js`; wciśnięcie Space dodaje akcję,
   odczyt ją konsumuje). W `game.js` `canShoot` traci bramkę cooldownu —
   zostaje wyłącznie limit pocisków w locie (1, od dwóch gwiazdek 2).
   Komentarz o „60 strzałach na sekundę przy trzymaniu" usuwamy — scenariusz
   znika, bo każdy strzał wymaga osobnego wciśnięcia (jak `ram_btn_press`
   w `sub_E122`). Autofire z trzymania przestaje działać — to zamierzona
   zmiana zachowania.

## Manifest wierności

`tests/fidelity-manifest.json` dostaje sekcję `physics` — dla każdej
skorygowanej wartości: wartość efektywna, źródło w klatkach NES, adres ROM:

```json
"physics": {
  "speedPlayerPxPerMs": { "value": 0.045, "nesPxPerFrame": 0.75, "rom": "$DC09" },
  "clockFreezeMs":      { "value": 10666.667, "nesFrames": 640, "rom": "$E9F5" },
  "spawnIntervalStage1Ms": { "value": 3100, "nesFormula": "190-4*stage", "rom": "$C39C" }
}
```

(pełna lista = tabela powyżej; wartości ułamkowe porównywane z tolerancją
1e-6). `tests/fidelity.test.js` importuje `constants.js` i porównuje eksporty
z manifestem — każda przyszła zmiana stałej wymaga świadomej edycji manifestu.

## Testy

- Aktualizacja oczekiwań w testach dotkniętych nowymi wartościami:
  `tank-move.test.js`, `bullet.test.js`, `player.test.js`, `enemy-ai.test.js`,
  `powerup.test.js`, ewentualnie `stage-lifecycle.test.js` i `game-state.test.js`.
- Nowe przypadki:
  - `spawnIntervalMs`: etap 1 ≈ 3100 ms, etap 35 ≈ 833,3 ms, etap 36+ = etap 35;
  - strzał tylko na zbocze: dwa ticki z trzymanym przyciskiem = jeden pocisk,
    ponowne wciśnięcie = drugi;
  - strzał bez cooldownu: po śmierci pocisku kolejne wciśnięcie strzela
    natychmiast;
  - cykliczność punktów spawnu (lewy → środek → prawy → lewy) i brak
    przesunięcia cyklu przy zablokowanym punkcie;
  - zgodność eksportów `constants.js` z sekcją `physics` manifestu.
- Kryterium końcowe: pełny `npm test` zielony.

## Ryzyka

- Feeling gry zmieni się odczuwalnie (pocisk podstawowy −33% prędkości,
  wrogowie −17%, dłuższy freeze/łopata) — zamierzone; punktem odniesienia
  jest oryginał, nie dotychczasowe strojenie.
- Zniknięcie autofire może zaskoczyć — zachowanie zgodne z oryginałem.
- Interwał spawnu rośnie na wczesnych etapach (3000 → ~3100 ms) i mocno
  spada na późnych (3000 → ~833 ms) — trudność późnych etapów wzrośnie.
