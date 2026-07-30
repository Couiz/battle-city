# Wierne odwzorowanie grafiki i map Battle City — plan implementacji

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Doprowadzić sprite'y, mapy, HUD, ekrany i czcionkę gry do pikselowej zgodności z Battle City (NES, 1985), z weryfikacją sumami kontrolnymi.

**Architecture:** Dane graficzne (bitmapy tekstowe base-36) i mapy są wymieniane na dane wyekstrahowane programowo z referencyjnych obrazów w scratchpadzie; runtime pozostaje bez zależności. `js/sprites.js` zostaje rozbity na moduły w `js/sprites/`, dochodzi rejestr sprite'ów kierunkowych (osobne bitmapy na kierunek zamiast obrotów), geometria ekranu przechodzi na 256×224 z polem gry przesuniętym o (16, 8).

**Tech Stack:** czysty JS (moduły ES), `node --test`; w scratchpadzie jednorazowe skrypty Node z `pngjs` (jedyna zależność, poza repo).

**Spec:** `docs/superpowers/specs/2026-07-30-battle-city-fidelity-design.md`

## Global Constraints

- Zero plików binarnych w repo — cała grafika to tekstowe bitmapy (znaki base-36, `.` = przezroczystość) w plikach `.js`.
- Zero zależności runtime i zero kroku budowania; `pngjs` wolno użyć wyłącznie w skryptach scratchpada.
- `npm test` (czyli `node --test tests/*.test.js`) musi przechodzić po każdym zadaniu.
- Mechanika gry (kolizje, AI, sterowanie, punktacja, prędkości) nietknięta. Jedyny dozwolony wyjątek: wizualny efekt „wyskakujących punktów" po zestrzeleniu (jest w specu).
- Komentarze i komunikaty po polsku, zgodnie z resztą repo.
- Referencje (PNG ze spritesheetami, mapami, zrzutami ekranów) żyją wyłącznie w katalogu scratchpada sesji; poniżej ten katalog nazywany jest `$REF`. Wykonawca ustala go raz: `REF=<scratchpad-sesji>/battlecity-ref` i eksportuje też `REPO=<ścieżka repo>`.
- Pozycje elementów HUD i ekranów podane w planie są wartościami startowymi odczytanymi z referencji o niepełnej pewności — każde zadanie dotykające układu kończy się porównaniem z referencyjnym zrzutem i korektą do pełnej zgodności.

---

## Struktura plików (stan docelowy)

- `js/sprites.js` — pozostaje publicznym modułem: składa `BITMAPS` i `DIRECTIONAL` z podmodułów, eksportuje `PALETTE`, `drawBitmap`, `rotateBitmap`, `bitmapSize`, `buildSpriteSheet`. Importy w `main.js` i testach nie zmieniają ścieżek.
- `js/sprites/palette.js` — paleta NES (hexy) + nazwane indeksy `INK` + pomocnik `ink()`.
- `js/sprites/font.js` — czcionka 8×8 w wariantach kolorystycznych.
- `js/sprites/tanks.js` — kierunkowe bitmapy czołgów (gracz, wrogowie, warianty pancernego, warianty „flash").
- `js/sprites/terrain.js` — kafelki terenu, orzeł, wrak orła.
- `js/sprites/effects.js` — pociski (kierunkowe), eksplozje, gwiazdka spawnu, tarcza, punkty, ikony HUD.
- `js/sprites/powerups.js` — 6 bonusów.
- `js/sprites/title.js` — bitmapa logo BATTLE CITY.
- `js/levels-data.js` — 35 map z oryginału (format bez zmian).
- `js/constants.js` — geometria 256×224 (`FIELD_X`, `FIELD_Y`), bez `HUD_W`/`HUD_BG_COLOR`.
- `js/renderer.js` — warianty pancernego i flash, gwiazdka spawnu, efekt punktów; rysuje w układzie pola.
- `js/hud.js` — przepisany pasek boczny wg oryginału.
- `js/screens.js` — przepisane renderery ekranów (logo, kurtyna, punktacja, game over).
- `js/main.js` — translacja pola gry o (FIELD_X, FIELD_Y).
- `index.html` — canvas 256×224.
- `tests/fidelity.test.js` + `tests/fidelity-manifest.json` + `tests/gen-fidelity-manifest.mjs` — zamrożenie danych sumami SHA-256.

---

### Task 1: Referencje i skrypty ekstrakcji w scratchpadzie

**Files:**
- Create (scratchpad, POZA repo): `$REF/package.json`, `$REF/lib.mjs`, `$REF/extract-sprite.mjs`, `$REF/extract-map.mjs`, `$REF/compare.mjs`, `$REF/notes.md`
- W repo: nic. **To zadanie nie kończy się commitem** — jego deliverable to działające narzędzia i zweryfikowane obrazy referencyjne, z których korzystają wszystkie kolejne zadania.

**Interfaces:**
- Produces: polecenia `node extract-sprite.mjs <png> <x> <y> <w> <h> <skala> [--bg RRGGBB]` (wypisuje wiersze bitmapy na stdout), `node extract-map.mjs <png> <ox> <oy> <skala>` (wypisuje 26 wierszy mapy), `node compare.mjs <png-ref> <x> <y> <w> <h> <skala> <nazwa-bitmapy> <out.png>` (skleja referencję i nasz render obok siebie). Wszystkie czytają `REPO` ze zmiennej środowiskowej.

- [ ] **Step 1: Załóż katalog i zainstaluj pngjs**

```bash
mkdir -p "$REF" && cd "$REF"
npm init -y >/dev/null && npm install pngjs@7 >/dev/null
```

- [ ] **Step 2: Pobierz referencje**

Kandydaci (sprawdzaj w tej kolejności; jeśli URL martwy, znajdź zamiennik przez WebSearch — kryterium: nieprzeskalowany lub całkowitokrotnie przeskalowany PNG bez artefaktów JPEG):

```bash
cd "$REF"
# Spritesheet (The Spriters Resource → NES → Battle City → arkusz ogólny).
# Wejdź na stronę https://www.spriters-resource.com/nes/battlecity/ (WebFetch),
# znajdź link do PNG arkusza i pobierz go jako sheet.png.
# Mapy plansz: NESmaps ma osobny PNG pełnego ekranu każdej planszy:
for n in $(seq -w 1 35); do
  curl -fsSL -o "map$n.png" "https://nesmaps.com/maps/BattleCity/BattleCityStage$n.png" || echo "BRAK map$n"
done
# Zrzuty ekranów (tytułowy, punktacja, game over): klatki z longplaya YT
# albo zrzuty ze StrategyWiki https://strategywiki.org/wiki/Battle_City .
```

- [ ] **Step 3: Obejrzyj pobrane pliki i ustal skale**

Otwórz `sheet.png`, jedną mapę i zrzut tytułowy narzędziem Read (czyta PNG). Ustal skalę każdego pliku: dla map pełnoekranowych `skala = szerokość_obrazu / 256`; dla arkusza porównaj znany element (czołg = 16 px logicznych). Zanotuj w `$REF/notes.md`: ścieżka → skala, współrzędne lewego górnego rogu pola gry na mapach (oczekiwane: `(16*skala, 8*skala)`), kolor tła arkusza (do flagi `--bg`). Jeśli którekolwiek źródło jest przeskalowane niecałkowicie lub ma artefakty — wróć do Step 2 po lepsze.

- [ ] **Step 4: Napisz `lib.mjs`**

```js
// $REF/lib.mjs — wspólne funkcje skryptów ekstrakcji (poza repo).
import fs from 'node:fs';
import { PNG } from 'pngjs';

export function loadPng(path) { return PNG.sync.read(fs.readFileSync(path)); }
export function savePng(path, png) { fs.writeFileSync(path, PNG.sync.write(png)); }

export function pixelAt(png, x, y) {
  const i = (y * png.width + x) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
}

export function hexToRgb(hex) {
  return [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
}

// Najbliższy indeks palety; zwraca też odległość, żeby wyłapać kolory
// spoza palety (sygnał, że w PALETTE brakuje wpisu).
export function nearest(palette, r, g, b) {
  let best = 0; let bestD = Infinity;
  palette.forEach((hex, i) => {
    const [R, G, B] = hexToRgb(hex);
    const d = (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return { index: best, distance: Math.sqrt(bestD) };
}

// Kolor logicznego piksela (px, py) w obrazie o skali s — próbkuje środek bloku.
export function logicalPixel(png, ox, oy, px, py, s) {
  return pixelAt(png, ox + px * s + (s >> 1), oy + py * s + (s >> 1));
}

// Ekstrakcja regionu w logicznych pikselach do wierszy base-36.
export function extractBitmap(png, palette, { x, y, w, h, scale, bg }) {
  const rows = []; const outliers = new Map();
  for (let py = 0; py < h; py += 1) {
    let row = '';
    for (let px = 0; px < w; px += 1) {
      const [r, g, b, a] = logicalPixel(png, x, y, px, py, scale);
      if (a < 128 || (bg && Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) < 30)) {
        row += '.'; continue;
      }
      const { index, distance } = nearest(palette, r, g, b);
      if (distance > 40) outliers.set(`${r},${g},${b}`, (outliers.get(`${r},${g},${b}`) ?? 0) + 1);
      row += index.toString(36);
    }
    rows.push(row);
  }
  return { rows, outliers };
}

// Renderuje wiersze base-36 do PNG w podanej skali (do porównań wzrokowych).
export function renderBitmap(rows, palette, scale) {
  const w = rows[0].length * scale; const h = rows.length * scale;
  const png = new PNG({ width: w, height: h });
  rows.forEach((row, py) => [...row].forEach((ch, px) => {
    const rgb = ch === '.' ? [24, 24, 24] : hexToRgb(palette[parseInt(ch, 36)]);
    for (let dy = 0; dy < scale; dy += 1) for (let dx = 0; dx < scale; dx += 1) {
      const i = ((py * scale + dy) * w + px * scale + dx) * 4;
      png.data[i] = rgb[0]; png.data[i + 1] = rgb[1]; png.data[i + 2] = rgb[2]; png.data[i + 3] = 255;
    }
  }));
  return png;
}
```

- [ ] **Step 5: Napisz `extract-sprite.mjs`**

```js
// $REF/extract-sprite.mjs — wypisuje bitmapę tekstową regionu arkusza.
// Użycie: REPO=... node extract-sprite.mjs sheet.png 0 0 16 16 2 --bg 0060a8
import { loadPng, extractBitmap, hexToRgb } from './lib.mjs';

const [, , file, x, y, w, h, scale, ...rest] = process.argv;
const { PALETTE } = await import(`${process.env.REPO}/js/sprites/palette.js`);
const bgFlag = rest.indexOf('--bg');
const bg = bgFlag >= 0 ? hexToRgb(`#${rest[bgFlag + 1]}`) : null;
const png = loadPng(file);
const { rows, outliers } = extractBitmap(png, PALETTE, {
  x: +x, y: +y, w: +w, h: +h, scale: +scale, bg,
});
for (const row of rows) console.log(`  '${row}',`);
if (outliers.size) {
  console.error('UWAGA, kolory spoza palety (r,g,b → liczba pikseli):');
  for (const [key, count] of outliers) console.error(` ${key} × ${count}`);
}
```

- [ ] **Step 6: Napisz `extract-map.mjs`**

```js
// $REF/extract-map.mjs — klasyfikuje 26×26 komórek mapy do znaków planszy.
// Porównuje każdą komórkę 8×8 z naszymi kafelkami wyrenderowanymi przez paletę
// i wybiera najlepsze dopasowanie. Baza ('E') zawsze w komórkach (12..13, 24..25).
// Użycie: REPO=... node extract-map.mjs map01.png 32 16 2   (ox oy skala)
import { loadPng, logicalPixel, hexToRgb } from './lib.mjs';

const [, , file, ox, oy, scale] = process.argv;
const { BITMAPS, PALETTE } = await import(`${process.env.REPO}/js/sprites.js`);
const CANDIDATES = {
  '#': 'tile-brick', '@': 'tile-steel', '~': 'tile-water-0',
  '%': 'tile-forest', '-': 'tile-ice',
};
const png = loadPng(file);

function cellScore(cx, cy, tileRows) {
  let sum = 0;
  for (let py = 0; py < 8; py += 1) for (let px = 0; px < 8; px += 1) {
    const [r, g, b] = logicalPixel(png, +ox, +oy, cx * 8 + px, cy * 8 + py, +scale);
    const ch = tileRows[py][px];
    const [R, G, B] = ch === '.' ? [0, 0, 0] : hexToRgb(PALETTE[parseInt(ch, 36)]);
    sum += Math.abs(R - r) + Math.abs(G - g) + Math.abs(B - b);
  }
  return sum / 64; // średni błąd na piksel (0..765)
}

const lines = [];
for (let cy = 0; cy < 26; cy += 1) {
  let line = '';
  for (let cx = 0; cx < 26; cx += 1) {
    if (cx >= 12 && cx <= 13 && cy >= 24 && cy <= 25) { line += 'E'; continue; }
    let bestChar = ' ';
    let bestScore = cellScore(cx, cy, ['........', '........', '........', '........', '........', '........', '........', '........']);
    for (const [char, name] of Object.entries(CANDIDATES)) {
      const s = cellScore(cx, cy, BITMAPS[name]);
      if (s < bestScore) { bestScore = s; bestChar = char; }
    }
    if (bestScore > 80) console.error(`NIEPEWNE: komórka (${cx},${cy}) błąd ${bestScore.toFixed(0)}`);
    line += bestChar;
  }
  lines.push(line);
}
for (const line of lines) console.log(`    '${line}',`);
```

- [ ] **Step 7: Napisz `compare.mjs`**

```js
// $REF/compare.mjs — skleja wycinek referencji i nasz render obok siebie.
// Użycie: REPO=... node compare.mjs sheet.png 0 0 16 16 2 player-0-a out.png
// Nazwa może wskazywać wpis BITMAPS albo DIRECTIONAL (wtedy klatka #0).
import { PNG } from 'pngjs';
import { loadPng, savePng, renderBitmap, pixelAt } from './lib.mjs';

const [, , file, x, y, w, h, scale, name, out] = process.argv;
const { BITMAPS, DIRECTIONAL, PALETTE } = await import(`${process.env.REPO}/js/sprites.js`);
const rows = BITMAPS[name] ?? DIRECTIONAL[name]?.[0];
if (!rows) { console.error(`nie ma bitmapy ${name}`); process.exit(1); }
const SCALE = 8;
const ours = renderBitmap(rows, PALETTE, SCALE);
const ref = new PNG({ width: +w * SCALE, height: +h * SCALE });
const src = loadPng(file);
for (let py = 0; py < +h * SCALE; py += 1) for (let px = 0; px < +w * SCALE; px += 1) {
  const sx = +x + Math.floor(px / SCALE) * +scale;
  const sy = +y + Math.floor(py / SCALE) * +scale;
  const [r, g, b, a] = pixelAt(src, sx, sy);
  const i = (py * ref.width + px) * 4;
  ref.data[i] = r; ref.data[i + 1] = g; ref.data[i + 2] = b; ref.data[i + 3] = a;
}
const outPng = new PNG({ width: ref.width + 8 + ours.width, height: Math.max(ref.height, ours.height) });
PNG.bitblt(ref, outPng, 0, 0, ref.width, ref.height, 0, 0);
PNG.bitblt(ours, outPng, 0, 0, ours.width, ours.height, ref.width + 8, 0);
savePng(out, outPng);
console.log(`zapisano ${out} (lewa: referencja, prawa: nasz sprite)`);
```

- [ ] **Step 8: Przetestuj narzędzia na dowolnym regionie**

```bash
cd "$REF" && REPO=/Users/couiz/projects/hyperpowers_test node extract-sprite.mjs sheet.png 0 0 16 16 <skala>
```
Oczekiwane: 16 wierszy po 16 znaków na stdout (kolory jeszcze wg starej palety — to w porządku, paleta zmienia się w Task 3). Jeżeli skrypt melduje kolory spoza palety, zanotuj je w `notes.md` — to wejście do Task 3.

---

### Task 2: Podział `sprites.js` na moduły (refactor bez zmiany pikseli)

**Files:**
- Create: `js/sprites/palette.js`, `js/sprites/font.js`, `js/sprites/tanks.js`, `js/sprites/terrain.js`, `js/sprites/effects.js`, `js/sprites/powerups.js`
- Modify: `js/sprites.js`
- Test: `tests/sprites.test.js` (bez zmian — musi przejść nietknięty)

**Interfaces:**
- Produces: `js/sprites/palette.js` eksportuje `PALETTE` (tablica hexów) oraz `INK` (mapa nazwa → znak base-36) i `ink(name)` (nazwa → hex); `js/sprites.js` eksportuje dodatkowo pusty na razie `DIRECTIONAL = {}`. Pozostałe eksporty `js/sprites.js` bez zmian: `PALETTE`, `BITMAPS`, `rotateBitmap`, `bitmapSize`, `drawBitmap`, `buildSpriteSheet`.
- Consumes: obecną zawartość `js/sprites.js`.

- [ ] **Step 1: Uruchom testy bazowe**

Run: `npm test`
Expected: wszystkie PASS (punkt odniesienia).

- [ ] **Step 2: Wydziel paletę**

Utwórz `js/sprites/palette.js`: przenieś `PALETTE` z `js/sprites.js:3-18` i dodaj:

```js
// Nazwane indeksy palety. Kod poza bitmapami nie używa surowych znaków base-36 —
// przy wymianie palety wystarczy poprawić to jedno miejsce.
export const INK = { black: '0', white: '3', gray: '4', darkGray: '5', red: '6' };
export function ink(name) { return PALETTE[parseInt(INK[name], 36)]; }
```

- [ ] **Step 3: Wydziel pozostałe moduły**

Przenieś bez zmiany treści: `FONT` + `buildGlyph` → `js/sprites/font.js` (eksport `FONT_BITMAPS` = obiekt `glyph-X` → bitmapa); `TANK_A/TANK_B/TANK_COLORS/paintTank` → `js/sprites/tanks.js` (eksport `TANK_BITMAPS` = obiekt `player-0-a` → bitmapa itd.); `TILES`, `EAGLE`, `EAGLE_DEAD` → `js/sprites/terrain.js` (eksport `TERRAIN_BITMAPS`); `BULLET`, `SHIELD_0/1`, `BOOM_0/1/2`, `scale2x`, `HUD_ENEMY` → `js/sprites/effects.js` (eksport `EFFECT_BITMAPS`); `POWERUP_SYMBOLS` + `buildPowerup` → `js/sprites/powerups.js` (eksport `POWERUP_BITMAPS`). Każdy moduł importuje z `./palette.js` tylko jeśli potrzebuje.

W `js/sprites.js` zostaw: importy z podmodułów, re-eksport `PALETTE`, `bitmapSize`, `rotateBitmap`, `drawBitmap`, składanie `export const BITMAPS = { ...TERRAIN_BITMAPS, ...EFFECT_BITMAPS, ...TANK_BITMAPS, ...POWERUP_BITMAPS, ...FONT_BITMAPS }`, `export const DIRECTIONAL = {};` oraz `buildSpriteSheet` bez zmian logiki.

- [ ] **Step 4: Testy i commit**

Run: `npm test`
Expected: PASS bez modyfikacji testów.

```bash
git add js/sprites.js js/sprites/ && git commit -m "refactor: podziel sprites.js na moduły tematyczne"
```

---

### Task 3: Paleta NES z referencji

**Files:**
- Modify: `js/sprites/palette.js`
- Test: `tests/sprites.test.js` (test palety istnieje; rozszerzenie)

**Interfaces:**
- Produces: finalna `PALETTE` — hexy odczytane z referencji; `INK` rozszerzone o `orange` (tekst HI-SCORE) i wpisy używane przez czcionkę; indeksy 0-13 pozostają zajęte (stare bitmapy mają do nich referencje aż do wymiany w Task 4-6).
- Consumes: `$REF/sheet.png`, zrzuty ekranów, narzędzia z Task 1.

- [ ] **Step 1: Zbierz kolory z referencji**

Napisz w `$REF` jednorazowy `dump-colors.mjs` i uruchom go dla regionów: czołg gracza, wróg podstawowy, pancerny we wszystkich stanach, cegła, stal, woda, las, lód, orzeł, bonus, ramka ekranu, teksty ekranów:

```js
// $REF/dump-colors.mjs — histogram kolorów regionu.
// Użycie: node dump-colors.mjs sheet.png <x> <y> <w> <h> <skala>
import { loadPng, logicalPixel } from './lib.mjs';
const [, , file, x, y, w, h, scale] = process.argv;
const png = loadPng(file);
const seen = new Map();
for (let py = 0; py < +h; py += 1) for (let px = 0; px < +w; px += 1) {
  const [r, g, b, a] = logicalPixel(png, +x, +y, px, py, +scale);
  if (a < 128) continue;
  const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  seen.set(hex, (seen.get(hex) ?? 0) + 1);
}
for (const [hex, count] of [...seen].sort((a, b) => b[1] - a[1])) console.log(hex, count);
```

Zbuduj z wyników listę unikalnych kolorów gry (spodziewane ok. 12-20). Jeżeli różne źródła dają lekko różne odcienie tego samego koloru NES (inna konwersja NTSC), wybierz wariant ze spritesheetu i odnotuj decyzję w komentarzu palety.

- [ ] **Step 2: Zaktualizuj `palette.js`**

Zastąp wartości `PALETTE` odczytanymi hexami. Zasady: indeks `0` = czerń, utrzymaj co najmniej 14 wpisów (stare bitmapy wciąż ich używają), nowe kolory dopisuj na końcu. Każdy wpis z komentarzem: nazwa + skąd odczytany. Zaktualizuj `INK`, jeśli indeksy bieli/szarości/czerwieni się przesunęły, i dodaj `orange`.

- [ ] **Step 3: Rozszerz test palety**

W `tests/sprites.test.js` (test „paleta ma unikalne kolory...") dodaj asercje:

```js
import { INK, ink } from '../js/sprites/palette.js';
// ...w teście palety:
for (const name of Object.keys(INK)) {
  assert.match(ink(name), /^#[0-9a-f]{6}$/, `INK.${name} wskazuje poza paletę`);
}
```

Run: `npm test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add js/sprites/palette.js tests/sprites.test.js
git commit -m "feat: paleta kolorów odczytana z oryginalnego Battle City"
```

---

### Task 4: Sprite'y kierunkowe i czołgi

**Files:**
- Modify: `js/sprites.js` (obsługa `DIRECTIONAL` w `buildSpriteSheet`), `js/sprites/tanks.js` (wymiana danych), `js/renderer.js:42-64` (`drawTanks`), `js/main.js:135` (przekazanie `elapsedMs`)
- Test: `tests/sprites.test.js`, `tests/renderer.test.js`

**Interfaces:**
- Produces: `DIRECTIONAL` — obiekt `nazwa → [bitmapaGóra, bitmapaPrawo, bitmapaDół, bitmapaLewo]` (indeks = `DIR`/quarterTurns). Nazwy czołgów: `player-{0..3}-{a|b}`, `enemy-{basic|fast|power}-{a|b}`, `enemy-armor-{4|3|2|1}-{a|b}`, `enemy-{basic|fast|power|armor}-flash-{a|b}`. `sheet.draw(ctx, name, dx, dy, dir)` działa jak dotąd — dla nazw kierunkowych `#turn` wybiera jawną klatkę zamiast obrotu. `drawTanks(tanks, elapsedMs)` przyjmuje drugi argument.
- Consumes: `PALETTE` z Task 3, `extract-sprite.mjs`/`compare.mjs` z Task 1.

- [ ] **Step 1: Test mechanizmu DIRECTIONAL (failing)**

Dodaj do `tests/sprites.test.js`:

```js
import { DIRECTIONAL } from '../js/sprites.js';

test('sprite kierunkowy dostaje jawne klatki zamiast obrotów', () => {
  const stub = (w, h) => ({ width: w, height: h, getContext: () => ({ fillStyle: 0, fillRect: () => {}, drawImage: () => {} }) });
  const name = Object.keys(DIRECTIONAL)[0];
  assert.ok(name, 'rejestr DIRECTIONAL nie może być pusty');
  const variants = DIRECTIONAL[name];
  assert.equal(variants.length, 4, `${name}: cztery kierunki`);
  const sheet = buildSpriteSheet(stub);
  for (let turn = 0; turn < 4; turn += 1) {
    const frame = sheet.frames.get(`${name}#${turn}`);
    assert.deepEqual({ w: frame.w, h: frame.h }, bitmapSize(variants[turn]), `${name}#${turn}`);
  }
});
```

Run: `npm test` — Expected: FAIL („rejestr DIRECTIONAL nie może być pusty").

- [ ] **Step 2: Obsłuż DIRECTIONAL w buildSpriteSheet**

W `js/sprites.js` po pętli po `BITMAPS` (linie 323-332) dodaj analogiczną pętlę po `DIRECTIONAL`, która zamiast `rotateBitmap(bitmap, turns)` bierze `variants[turns]`. Do rejestru wstaw tymczasowo jeden wpis (np. obecny `player-0-a` skopiowany 4×), żeby test przeszedł, i usuń go w Step 4.

Run: `npm test` — Expected: PASS.

- [ ] **Step 3: Wyekstrahuj bitmapy czołgów**

Na podglądzie `sheet.png` (Read) zlokalizuj siatkę czołgów. Dla każdego z: gracz × 4 tiery × 4 kierunki × 2 klatki gąsienic, wrogowie basic/fast/power × 4 kierunki × 2 klatki, pancerny × 4 stany trafień × 4 kierunki × 2 klatki, oraz wariantów czerwonych „flash" (jeśli arkusz ich nie ma wprost: flash = ta sama bitmapa z podmianą koloru korpusu na czerwień — zrób to funkcją w `tanks.js`, nie ręcznie):

```bash
cd "$REF" && REPO=... node extract-sprite.mjs sheet.png <x> <y> 16 16 <skala> --bg <tło> >> tanks-dump.txt
```

Uwaga na kierunki: w oryginale prawo/dół/lewo NIE są obrotami klatki „góra" — ekstrahuj każdy osobno.

- [ ] **Step 4: Przepisz `js/sprites/tanks.js`**

Docelowa struktura pliku:

```js
import { INK } from './palette.js';

// Bitmapy wyekstrahowane z arkusza referencyjnego (Battle City, NES).
// Kolejność kierunków w tablicach: [góra, prawo, dół, lewo] — zgodna z DIR.
const PLAYER_0_A = [
  [ /* 16 wierszy: góra */ ], [ /* prawo */ ], [ /* dół */ ], [ /* lewo */ ],
];
// ...analogicznie pozostałe zestawy...

// Wariant „flash": podmiana kolorów korpusu na czerwień migającego bonusu.
const FLASH_MAP = { /* indeks źródłowy → indeks czerwieni, wg referencji */ };
function toFlash(variants) {
  return variants.map((rows) => rows.map((row) => [...row]
    .map((ch) => FLASH_MAP[ch] ?? ch).join('')));
}

export const TANK_DIRECTIONAL = {
  'player-0-a': PLAYER_0_A,
  // ... wszystkie nazwy z sekcji Interfaces ...
  'enemy-basic-flash-a': toFlash(ENEMY_BASIC_A),
  // ...
};
```

Wklej dane z `tanks-dump.txt` (komentarze `/* ... */` w szkielecie wyżej to miejsca na wklejone wiersze — po tym kroku w pliku nie może zostać żaden pusty nawias). W `js/sprites.js` usuń wpis tymczasowy i złóż `export const DIRECTIONAL = { ...TANK_DIRECTIONAL };` oraz usuń stare `player-*/enemy-*` z `BITMAPS`.

- [ ] **Step 5: Zaktualizuj listę REQUIRED w testach**

W `tests/sprites.test.js` REQUIRED: usuń stare nazwy `enemy-armor-a/b`, dodaj nowe (`enemy-armor-4-a` … `enemy-armor-1-b`, `enemy-*-flash-*`). Testy rozmiarów czołgów mają czytać z `DIRECTIONAL` (każdy wariant 16×16). Test „frames count" zmień na `Object.keys(BITMAPS).length * 4 + Object.keys(DIRECTIONAL).length * 4`.

Run: `npm test` — Expected: PASS.

- [ ] **Step 6: Przepisz `drawTanks`**

W `js/renderer.js` zastąp linie 52-62:

```js
const frame = tank.treadPhase === 0 ? 'a' : 'b';
let name;
if (tank.side === 'player') {
  name = `player-${tank.tier ?? 0}-${frame}`;
} else if (tank.flashing && Math.floor(elapsedMs / 150) % 2 === 1) {
  name = `enemy-${tank.kind}-flash-${frame}`;
} else if (tank.kind === 'armor') {
  name = `enemy-armor-${tank.armorHits}-${frame}`;
} else {
  name = `enemy-${tank.kind}-${frame}`;
}
sheet.draw(ctx, name, Math.round(tank.rect.x), Math.round(tank.rect.y), tank.dir);
```

`drawTanks(tanks)` → `drawTanks(tanks, elapsedMs)`; usuń manipulację `globalAlpha` (pancerny pokazuje stan kolorem, jak w oryginale); w `js/main.js` wywołuj `renderer.drawTanks(state.tanks, state.elapsedMs)`. Zaktualizuj `tests/renderer.test.js`, jeśli odwołuje się do `globalAlpha` albo starych nazw.

Run: `npm test` — Expected: PASS.

- [ ] **Step 7: Weryfikacja wzrokowa i commit**

Dla minimum ośmiu reprezentatywnych sprite'ów (gracz t0/t3, każdy wróg, pancerny 4 i 1 hp, flash) wygeneruj porównania `compare.mjs` i obejrzyj każdą parę (Read). Różnica choć jednego piksela = poprawka i ponowne porównanie.

```bash
git add js/sprites.js js/sprites/tanks.js js/renderer.js js/main.js tests/
git commit -m "feat: oryginalne kierunkowe sprite'y czołgów z wariantami pancernego i flash"
```

---

### Task 5: Kafelki terenu, orzeł, pociski

**Files:**
- Modify: `js/sprites/terrain.js`, `js/sprites/effects.js` (pocisk), `js/sprites.js` (pocisk do `DIRECTIONAL`), `js/renderer.js:6-11` (tylko jeśli ćwiartki cegły się różnią)
- Test: `tests/sprites.test.js`

**Interfaces:**
- Produces: `TERRAIN_BITMAPS` z oryginalnymi `tile-brick`, `tile-steel`, `tile-water-0/1`, `tile-forest`, `tile-ice`, `eagle`, `eagle-dead`; `bullet` przeniesiony do `DIRECTIONAL` (4 kształty). Jeśli ekstrakcja pokaże, że cztery ćwiartki cegły 16×16 różnią się między sobą — dodatkowo `tile-brick-q0..q3` i wybór wg parzystości komórki.
- Consumes: narzędzia Task 1, paleta Task 3.

- [ ] **Step 1: Wyekstrahuj kafelki i orła**

`extract-sprite.mjs` dla: cegła (całe 16×16 z mapy — porównaj 4 ćwiartki), stal, obie klatki wody, las, lód (8×8), orzeł i wrak (16×16), pocisk (4 kierunki; oryginalny kształt jest mniejszy niż 4×4 — wpasuj w kanwę 4×4 z `.`, bo `BULLET_PX = 4` to rozmiar kolizji i nie zmienia się).

- [ ] **Step 2: Podmień dane w `terrain.js` i `effects.js`**

Wklej bitmapy. Pocisk: usuń `bullet` z `EFFECT_BITMAPS`, dodaj `export const BULLET_DIRECTIONAL = { bullet: [góra, prawo, dół, lewo] };` i dołącz do `DIRECTIONAL` w `js/sprites.js`. W `tests/sprites.test.js` przenieś asercję rozmiaru `bullet` na warianty z `DIRECTIONAL`; usuń `bullet` z `REQUIRED` (BITMAPS) i dopilnuj, żeby test rotacji (`rotateBitmap(BITMAPS.bullet, 4)` w linii 61) używał innej bitmapy, np. `tile-steel`.

Decyzja o cegle: jeżeli ćwiartki identyczne — zostaje jeden `tile-brick`; jeżeli różne — cztery kafle i w `js/renderer.js`:

```js
const TILE_SPRITE = {
  [TILE.BRICK]: (frame, cx, cy) => `tile-brick-q${(cy % 2) * 2 + (cx % 2)}`,
  [TILE.STEEL]: () => 'tile-steel',
  [TILE.ICE]: () => 'tile-ice',
  [TILE.WATER]: (frame) => `tile-water-${frame}`,
};
// w drawTerrain: pick(waterFrame, cx, cy)
```

Run: `npm test` — Expected: PASS.

- [ ] **Step 3: Weryfikacja wzrokowa i commit**

`compare.mjs` dla każdego kafla, orła i pocisku; obejrzyj i popraw do zgodności.

```bash
git add js/sprites/ js/sprites.js js/renderer.js tests/sprites.test.js
git commit -m "feat: oryginalne kafelki terenu, orzeł i kierunkowe pociski"
```

---

### Task 6: Bonusy, eksplozje, gwiazdka spawnu, tarcza, punkty

**Files:**
- Modify: `js/sprites/powerups.js`, `js/sprites/effects.js`, `js/renderer.js:45-50` (spawn) i `84-92` (efekty), `js/kill.js:20-24`, `js/entities/powerup.js` (miejsce doliczenia `POWERUP_POINTS` — znajdź przez `grep -n POWERUP_POINTS js/`)
- Test: `tests/sprites.test.js`, `tests/renderer.test.js`, `tests/powerup.test.js`, `tests/player.test.js` (jeśli sprawdzają skutki zestrzelenia)

**Interfaces:**
- Produces: `powerup-{star|grenade|helmet|clock|shovel|tank}` (16×16, z oryginału), `boom-0..2` (16×16), `bigboom-0..1` (32×32, z arkusza — nie `scale2x`), `star-0..3` (16×16, animacja pojawiania), `shield-0..1`, `points-{100|200|300|400|500}` (16×16, białe cyfry), `hud-enemy` (8×8), `hud-player` (8×8), `hud-flag` (16×16). Efekt `{ kind: 'score', value, x, y, msLeft }` w `state.effects`.
- Consumes: narzędzia Task 1, paleta Task 3.

- [ ] **Step 1: Wyekstrahuj i podmień sprite'y**

`extract-sprite.mjs` dla wszystkich nazw z Interfaces; usuń `scale2x`, `POWERUP_SYMBOLS`/`buildPowerup` (bonusy wchodzą jako gotowe bitmapy), stary `HUD_ENEMY` 12×8. W `tests/sprites.test.js` dodaj nowe nazwy do REQUIRED (`star-0..3`, `points-*`, `hud-player`, `hud-flag`), usuń nieistniejące.

Run: `npm test` — Expected: PASS.

- [ ] **Step 2: Test animacji spawnu (failing)**

W `tests/renderer.test.js` dodaj test: czołg z `spawnBlinkMs > 0` rysuje sprite `star-{k}` (przechwyć wywołania stubem `sheet.draw` i sprawdź, że nazwa zaczyna się od `star-`), a nie `boom-*`.

Run: `npm test` — Expected: FAIL.

- [ ] **Step 3: Podmień animację spawnu**

W `js/renderer.js:45-50`:

```js
if (tank.spawnBlinkMs > 0) {
  const frame = Math.floor(tank.spawnBlinkMs / 100) % 4;
  sheet.draw(ctx, `star-${frame}`, Math.round(tank.rect.x), Math.round(tank.rect.y));
  continue;
}
```

Run: `npm test` — Expected: PASS.

- [ ] **Step 4: Test efektu punktów (failing)**

Do `tests/renderer.test.js` (rysowanie) i testu logiki zestrzelenia (plik testujący `destroyTank`): po zestrzeleniu wroga w `state.effects` pojawia się `{ kind: 'score', value: 100 }` obok istniejącego `boom`; `drawEffects` dla `kind === 'score'` rysuje `points-100`.

Run: `npm test` — Expected: FAIL.

- [ ] **Step 5: Zaimplementuj efekt punktów**

`js/kill.js` — w gałęzi `tank.side === 'enemy'` dodaj:

```js
state.effects.push({
  kind: 'score', value: KILL_POINTS[tank.kind],
  x: tank.rect.x, y: tank.rect.y, msLeft: 600,
});
```

W miejscu doliczania `POWERUP_POINTS` analogiczny efekt z `value: POWERUP_POINTS` na pozycji bonusu. W `js/renderer.js` `drawEffects` dodaj na początku pętli:

```js
if (effect.kind === 'score') {
  sheet.draw(ctx, `points-${effect.value}`, Math.round(effect.x), Math.round(effect.y));
  continue;
}
```

Run: `npm test` — Expected: PASS.

- [ ] **Step 6: Weryfikacja wzrokowa i commit**

`compare.mjs` dla bonusów, eksplozji, gwiazdki, tarczy, punktów; obejrzyj i popraw.

```bash
git add js/sprites/ js/renderer.js js/kill.js js/entities/powerup.js tests/
git commit -m "feat: oryginalne bonusy i efekty oraz wyskakujące punkty za zestrzelenia"
```

---

### Task 7: Mapy 35 plansz

**Files:**
- Modify: `js/levels-data.js`
- Test: `tests/level.test.js` i pozostałe istniejące testy map (bez osłabiania progów)

**Interfaces:**
- Produces: `STAGE_MAPS` — 35 układów 1:1 z oryginałem, format bez zmian (26 wierszy × 26 znaków, `# @ ~ % - E` i spacja).
- Consumes: `$REF/map01..35.png`, `extract-map.mjs` (Task 1), kafelki z Task 5 (klasyfikator porównuje z NASZYMI kaflami — dlatego to zadanie idzie po Task 5).

- [ ] **Step 1: Wygeneruj wszystkie mapy**

```bash
cd "$REF"
for n in $(seq -w 1 35); do
  echo "  // Plansza $n"; REPO=... node extract-map.mjs "map$n.png" <ox> <oy> <skala>
done > maps-dump.txt
```

Każdy komunikat `NIEPEWNE` rozstrzygnij ręcznie: obejrzyj tę komórkę na obrazie mapy (Read z powiększeniem przez `renderBitmap` lub bezpośrednio) i wpisz właściwy znak. Uwaga: obrazy z NESmaps mogą mieć na planszy narysowane czołgi/punkty spawnu — komórki pod nimi klasyfikuj z sąsiedniej klatki longplaya albo ze StrategyWiki.

- [ ] **Step 2: Podmień `STAGE_MAPS`**

Wklej 35 map do `js/levels-data.js` (nagłówek pliku i format bez zmian).

- [ ] **Step 3: Testy**

Run: `npm test`
Expected: PASS — w szczególności istniejące testy szczelności osłony bazy i przejezdności. Jeżeli któraś oryginalna mapa nie przechodzi walidacji (`parseLevel` wymaga bazy 2×2 w komórkach 12-13/24-25 — oryginał zawsze to spełnia), najpierw podejrzewaj błąd ekstrakcji, nie testu. Progi przejezdności wolno zmienić tylko wtedy, gdy ręczna inspekcja obrazu referencyjnego potwierdza, że oryginalna mapa faktycznie je łamie — wtedy zmiana progu z komentarzem wskazującym planszę.

- [ ] **Step 4: Weryfikacja wzrokowa map**

Napisz w `$REF` `compare-map.mjs` sklejający render mapy z naszych danych i kafli z obrazem referencyjnym:

```js
// $REF/compare-map.mjs — użycie: REPO=... node compare-map.mjs <nr> map01.png <ox> <oy> <skala> out.png
import { PNG } from 'pngjs';
import { loadPng, savePng, renderBitmap, pixelAt } from './lib.mjs';
const [, , nr, file, ox, oy, scale, out] = process.argv;
const { STAGE_MAPS } = await import(`${process.env.REPO}/js/levels-data.js`);
const { BITMAPS, PALETTE } = await import(`${process.env.REPO}/js/sprites.js`);
const CHAR_TILE = { '#': 'tile-brick', '@': 'tile-steel', '~': 'tile-water-0', '%': 'tile-forest', '-': 'tile-ice' };
const rows = STAGE_MAPS[+nr - 1].split('\n');
const S = 4;
const ours = new PNG({ width: 208 * S, height: 208 * S });
rows.forEach((row, cy) => [...row].forEach((ch, cx) => {
  if (!CHAR_TILE[ch] && ch !== 'E') return;
  // Komórka 'E' pokrywa ćwiartkę orła — dla podglądu wystarczy narysować
  // całego orła od lewej górnej komórki bazy i pominąć pozostałe trzy.
  if (ch === 'E') {
    if (cx !== 12 || cy !== 24) return;
    const eagle = renderBitmap(BITMAPS.eagle, PALETTE, S);
    PNG.bitblt(eagle, ours, 0, 0, eagle.width, eagle.height, cx * 8 * S, cy * 8 * S);
    return;
  }
  const src = renderBitmap(BITMAPS[CHAR_TILE[ch]], PALETTE, S);
  PNG.bitblt(src, ours, 0, 0, src.width, src.height, cx * 8 * S, cy * 8 * S);
}));
const loadedRef = loadPng(file);
const ref = new PNG({ width: 208 * S, height: 208 * S });
for (let y = 0; y < 208 * S; y += 1) for (let x = 0; x < 208 * S; x += 1) {
  const [r, g, b, a] = pixelAt(loadedRef, +ox + Math.floor(x / S) * +scale, +oy + Math.floor(y / S) * +scale);
  const i = (y * ref.width + x) * 4; ref.data[i] = r; ref.data[i + 1] = g; ref.data[i + 2] = b; ref.data[i + 3] = a;
}
const outPng = new PNG({ width: ref.width * 2 + 8, height: ref.height });
PNG.bitblt(ref, outPng, 0, 0, ref.width, ref.height, 0, 0);
PNG.bitblt(ours, outPng, 0, 0, ours.width, ours.height, ref.width + 8, 0);
savePng(out, outPng);
```

Obejrzyj wszystkie 35 porównań. Każda różnica komórki = poprawka w `levels-data.js` i ponowny render.

- [ ] **Step 5: Commit**

```bash
git add js/levels-data.js && git commit -m "feat: mapy 35 plansz odwzorowane 1:1 z Battle City"
```

---

### Task 8: Czcionka 8×8 z wariantami kolorów

**Files:**
- Modify: `js/sprites/font.js`, `js/sprites.js` (`sheet.text`), `js/hud.js:41-46`, `js/screens.js:121-124` i wszystkie wywołania `sheet.text`/`centeredText`
- Test: `tests/sprites.test.js`

**Interfaces:**
- Produces: glify `glyph-{white|black|red|orange}-{A..Z,0..9,-}` (8×8); `sheet.text(target, string, dx, dy, { spacing = 0, color = 'white' } = {})` — krok kursora `8 + spacing`, spacja przesuwa o tyle samo. Szerokość napisu = `string.length * 8` przy `spacing = 0`.
- Consumes: zrzuty ekranów z Task 1 (czcionkę ekstrahuje się z napisów na zrzutach albo z arkusza, jeśli zawiera font).

- [ ] **Step 1: Testy czcionki (failing)**

W `tests/sprites.test.js`: `EXPECTED_SIZE.glyph` → `{ w: 8, h: 8 }`; REQUIRED — zamień `glyph-X` na `glyph-white-X` i dodaj po jednym reprezentancie pozostałych kolorów (`glyph-black-0`, `glyph-red-A`, `glyph-orange-A`); w teście kursora `sheet.text` oczekuj kroku 8 (np. „HI": drugi glif na `dx=18` przy starcie 10) oraz `{ spacing: 2 }` → krok 10.

Run: `npm test` — Expected: FAIL.

- [ ] **Step 2: Wyekstrahuj i zaimplementuj czcionkę**

Z referencji odczytaj wzory znaków (jeden kolor wystarczy — pozostałe warianty to podmiana indeksu barwy). `js/sprites/font.js`:

```js
import { INK } from './palette.js';

// Wzory 8×8 z oryginału: '#' = piksel znaku. Ekstrakcja ze zrzutów ekranów.
const GLYPHS = {
  A: ['..####..', '.##..##.', '##....##', '##....##', '########', '##....##', '##....##', '........'],
  // ... pozostałe A-Z, 0-9, '-' — wiersze wyekstrahowane, nie wymyślone ...
};

const COLORS = { white: INK.white, black: INK.black, red: INK.red, orange: INK.orange };

export const FONT_BITMAPS = Object.fromEntries(
  Object.entries(COLORS).flatMap(([color, inkChar]) => Object.entries(GLYPHS)
    .map(([ch, rows]) => [`glyph-${color}-${ch}`,
      rows.map((row) => row.replaceAll('#', inkChar))])),
);
```

W `js/sprites.js` nowa sygnatura `text`:

```js
text(target, string, dx, dy, { spacing = 0, color = 'white' } = {}) {
  let cursor = dx;
  for (const char of string.toUpperCase()) {
    if (char !== ' ') this.draw(target, `glyph-${color}-${char}`, cursor, dy);
    cursor += 8 + spacing;
  }
},
```

- [ ] **Step 3: Zaktualizuj wywołania**

`grep -n "sheet.text\|centeredText" js/` i popraw wszystkie: `centeredText` w `js/screens.js` liczy szerokość jako `text.length * 8`; wywołania przekazujące liczbowy `spacing` przechodzą na obiekt opcji. Kolory zostają domyślne (białe) — właściwe kolory nadają Task 9 i 10.

Run: `npm test` — Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add js/sprites/font.js js/sprites.js js/hud.js js/screens.js tests/sprites.test.js
git commit -m "feat: bitmapowa czcionka 8×8 z oryginału w czterech kolorach"
```

---

### Task 9: Geometria 256×224, ramka i HUD

**Files:**
- Modify: `js/constants.js:3-15`, `index.html:10`, `js/main.js` (translacja), `js/renderer.js` (`clear`), `js/hud.js` (przepisany), `js/screens.js` (pełnoekranowe tła)
- Test: `tests/constants.test.js`, `tests/hud.test.js`, `tests/renderer.test.js`

**Interfaces:**
- Produces: `CANVAS_W = 256`, `CANVAS_H = 224`, `FIELD_X = 16`, `FIELD_Y = 8` (eksporty `constants.js`); `HUD_W` i `HUD_BG_COLOR` usunięte (szarość ramki przez `ink('gray')`). Renderer i ekrany polowe rysują w układzie pola (translacja robiona w `main.js`); `hud.draw(state)` rysuje w układzie absolutnym.
- Consumes: `ink` z Task 3, czcionka z Task 8, ikony `hud-enemy`/`hud-player`/`hud-flag` z Task 6, zrzut rozgrywki z Task 1 jako wzorzec układu.

- [ ] **Step 1: Testy geometrii (failing)**

W `tests/constants.test.js`: `CANVAS_W === 256`, `CANVAS_H === 224`, `FIELD_X === 16`, `FIELD_Y === 8`, `FIELD_PX === 208`.

Run: `npm test` — Expected: FAIL.

- [ ] **Step 2: Zmień stałe i canvas**

`js/constants.js`: dodaj `FIELD_X`/`FIELD_Y`, ustaw `CANVAS_W = 256; CANVAS_H = 224;`, usuń `HUD_W` i `HUD_BG_COLOR` (napraw importy: `grep -rn "HUD_W\|HUD_BG_COLOR" js/ tests/`). `index.html`: `width="256" height="224"`.

- [ ] **Step 3: Translacja pola w `main.js` i nowy `clear`**

`js/renderer.js` `clear()` (dodaj `import { ink } from './sprites/palette.js';`):

```js
clear() {
  ctx.fillStyle = ink('gray');
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  ctx.fillStyle = '#000';
  ctx.fillRect(FIELD_X, FIELD_Y, FIELD_PX, FIELD_PX);
},
```

(`clear` rysuje absolutnie; wołany przed translacją). W `js/main.js` sekcja rysowania pola — `clip` przejmuje rolę dawnego podwójnego malowania HUD (komentarz w starym `js/constants.js:12-14`): duży wybuch 32×32 przy krawędzi pola nie może wyjechać na ramkę:

```js
renderer.clear();
ctx.save();
ctx.translate(FIELD_X, FIELD_Y);
ctx.beginPath();
ctx.rect(0, 0, FIELD_PX, FIELD_PX);
ctx.clip();
renderer.drawTerrain(state.level, waterFrame);
renderer.drawPowerups(state.powerups, state.elapsedMs);
renderer.drawTanks(state.tanks, state.elapsedMs);
renderer.drawShields(state.tanks, state.elapsedMs);
renderer.drawBullets(state.bullets);
renderer.drawEagle(state.level, state.eagleAlive);
renderer.drawForestOverlay(state.level);
renderer.drawEffects(state.effects);
if (view.screen === 'paused') screens.drawPause(view);
if (view.screen === 'gameover') screens.drawGameOver(view, GAMEOVER_MS);
ctx.restore();
hud.draw(state);
if (view.screen === 'curtain') screens.drawCurtain(view, CURTAIN_MS);
```

(kurtyna zakrywa cały ekran, więc poza translacją — patrz Task 10).

- [ ] **Step 4: Przepisz `js/hud.js`**

```js
import { FIELD_X, FIELD_Y, FIELD_PX, ENEMIES_PER_STAGE } from './constants.js';
import { remainingEnemies } from './enemy-ai.js';
import { stageNumber } from './game.js';

// Układ jak w oryginale: wartości startowe odczytane ze zrzutu referencyjnego,
// skorygowane w kroku weryfikacji do pełnej zgodności.
const SIDEBAR_X = FIELD_X + FIELD_PX + 8;  // 232
const ICONS_Y = 24;
const LIVES_Y = 128;
const FLAG_Y = 160;

export function enemyIconLayout(count) {
  const total = Math.min(count, ENEMIES_PER_STAGE);
  return Array.from({ length: total }, (_, i) => ({
    x: SIDEBAR_X + (i % 2) * 8,
    y: ICONS_Y + Math.floor(i / 2) * 8,
  }));
}

export function createHud(ctx, sheet) {
  return {
    draw(state) {
      for (const icon of enemyIconLayout(remainingEnemies(state.spawner, state.tanks))) {
        sheet.draw(ctx, 'hud-enemy', icon.x, icon.y);
      }
      sheet.text(ctx, 'IP', SIDEBAR_X, LIVES_Y, { color: 'black' });
      sheet.draw(ctx, 'hud-player', SIDEBAR_X, LIVES_Y + 8);
      sheet.text(ctx, String(Math.max(0, state.lives)), SIDEBAR_X + 8, LIVES_Y + 8, { color: 'black' });
      sheet.draw(ctx, 'hud-flag', SIDEBAR_X, FLAG_Y);
      sheet.text(ctx, String(stageNumber(state)), SIDEBAR_X + 8, FLAG_Y + 16, { color: 'black' });
    },
  };
}
```

Zaktualizuj `tests/hud.test.js` do nowego układu (ikony 8×8 w 2 kolumnach od `(232, 24)`).

Run: `npm test` — Expected: PASS.

- [ ] **Step 5: Weryfikacja wzrokowa i commit**

Uruchom grę (`python3 -m http.server 8000` + narzędzia przeglądarki), zrób zrzut rozgrywki i porównaj z referencyjnym zrzutem NES obok siebie. Skoryguj pozycje HUD do zgodności.

```bash
git add js/constants.js index.html js/main.js js/renderer.js js/hud.js js/screens.js tests/
git commit -m "feat: oryginalna geometria ekranu 256×224 z ramką i wiernym HUD"
```

---

### Task 10: Ekrany — tytułowy, kurtyna, punktacja, game over

**Files:**
- Create: `js/sprites/title.js`
- Modify: `js/sprites.js` (dołącz logo do `BITMAPS`), `js/screens.js:120-179` (renderery), `README.md` (opis ekranu tytułowego)
- Test: `tests/screens.test.js`, `tests/sprites.test.js` (REQUIRED + rozmiar logo)

**Interfaces:**
- Produces: bitmapa `title-logo` (wymiary z referencji, ok. 200×90 — dokładne po ekstrakcji); przepisane `drawTitle`, `drawCurtain`, `drawCleared`, `drawGameOver`. Maszyna stanów (`createApp`) bez zmian.
- Consumes: czcionka (Task 8), geometria (Task 9), sprite'y czołgów (Task 4 — kursor i ikony podsumowania), zrzuty ekranów z Task 1.

- [ ] **Step 1: Wyekstrahuj logo**

`extract-sprite.mjs` na zrzucie ekranu tytułowego (region napisu BATTLE CITY). Zapisz do `js/sprites/title.js` jako `export const TITLE_BITMAPS = { 'title-logo': [ ...wiersze... ] };`, dołącz do `BITMAPS` w `js/sprites.js`, dodaj `title-logo` do REQUIRED w `tests/sprites.test.js` z asercją wymiarów odczytanych z referencji.

- [ ] **Step 2: Przepisz `drawTitle`**

Układ wg zrzutu referencyjnego, z zachowaniem naszych rozszerzeń (wybór planszy, rekord, M MUTE):

```js
drawTitle(view) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  sheet.text(ctx, `I- 00  HI- ${view.hiScore}`, 16, 16);
  sheet.draw(ctx, 'title-logo', Math.round((CANVAS_W - LOGO_W) / 2), 40);
  sheet.text(ctx, 'START', 96, 144);
  sheet.text(ctx, `STAGE ${view.startStageNumber}`, 96, 160);
  sheet.text(ctx, 'M MUTE', 96, 176);
  sheet.draw(ctx, 'player-0-a', 72, 144, DIR.RIGHT); // kursor-czołg jak w oryginale
}
```

`LOGO_W` policz z `bitmapSize(BITMAPS['title-logo'])` raz przy tworzeniu renderera. Świadome odstępstwo (odnotuj w komentarzu): pomijamy linie copyright Namco — to nie nasz znak; pozycje menu przesunięte pod nasze pozycje z zachowaniem stylu.

- [ ] **Step 3: Kurtyna i pauza**

Oryginalna kurtyna zakrywa cały ekran szarością ramki. W `drawCurtain` zamień `FIELD_PX`/`#6b6b6b` na `CANVAS_W`/`CANVAS_H`/`ink('gray')`, napis `STAGE N` czarną czcionką na środku ekranu (`color: 'black'`). `drawPause`: napis `PAUSE` w kolorze czerwonym (`color: 'red'`), pozycja centralna pola bez zmian.

- [ ] **Step 4: Ekran punktacji**

Przepisz `drawCleared` wg zrzutu referencyjnego:

```js
drawCleared(view) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  centeredText('HI-SCORE', 32, { color: 'red' });
  sheet.text(ctx, String(view.hiScore), 168, 32, { color: 'orange' });
  centeredText(`STAGE ${view.stageNumber}`, 48);
  sheet.text(ctx, 'I-PLAYER', 24, 64, { color: 'red' });
  sheet.text(ctx, String(view.score), 24, 80, { color: 'orange' });
  let y = 104;
  for (const row of view.tally) {
    sheet.text(ctx, `${String(row.points).padStart(5, ' ')} PTS ${String(row.count).padStart(2, ' ')}`, 24, y);
    sheet.draw(ctx, `enemy-${row.kind}${row.kind === 'armor' ? '-4' : ''}-a`, 152, y - 4);
    y += 24;
  }
  centeredText(`TOTAL ${view.totalPoints}`, y + 8);
}
```

`centeredText` przyjmuje opcje i przekazuje je do `sheet.text`. Dokładne współrzędne skoryguj przy weryfikacji wzrokowej ze zrzutem.

- [ ] **Step 5: Game over**

`drawGameOver` — napis wjeżdża jak dotąd, ale czcionką czerwoną: `centeredText('GAME OVER', y, { color: 'red' })`.

- [ ] **Step 6: Testy, README, weryfikacja, commit**

Zaktualizuj `tests/screens.test.js` (nowe pozycje/kolory, jeżeli je asertuje). W `README.md` popraw zdania o ekranie tytułowym (logo Battle City zamiast napisu TANK 1990). Uruchom grę, porównaj każdy ekran ze zrzutem referencyjnym, skoryguj.

Run: `npm test` — Expected: PASS.

```bash
git add js/sprites/title.js js/sprites.js js/screens.js README.md tests/
git commit -m "feat: oryginalne ekrany z logo Battle City i wierną typografią"
```

---

### Task 11: Manifest wierności i finalna weryfikacja

**Files:**
- Create: `tests/gen-fidelity-manifest.mjs`, `tests/fidelity-manifest.json`, `tests/fidelity.test.js`

**Interfaces:**
- Produces: `tests/fidelity-manifest.json` — `{ palette: [...hexy...], bitmaps: { nazwa: sha256 }, directional: { nazwa: [sha256 ×4] }, maps: [sha256 ×35] }`; test porównujący stan kodu z manifestem; generator do świadomej regeneracji.
- Consumes: całość danych z Task 3-10.

- [ ] **Step 1: Napisz generator**

```js
// tests/gen-fidelity-manifest.mjs — regeneruje manifest wierności.
// Uruchamiaj WYŁĄCZNIE po wzrokowej weryfikacji danych względem oryginału:
//   node tests/gen-fidelity-manifest.mjs
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PALETTE, BITMAPS, DIRECTIONAL } from '../js/sprites.js';
import { STAGE_MAPS } from '../js/levels-data.js';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const manifest = {
  palette: PALETTE,
  bitmaps: Object.fromEntries(Object.entries(BITMAPS)
    .map(([name, rows]) => [name, sha(rows.join('\n'))])),
  directional: Object.fromEntries(Object.entries(DIRECTIONAL)
    .map(([name, variants]) => [name, variants.map((rows) => sha(rows.join('\n')))])),
  maps: STAGE_MAPS.map((map) => sha(map)),
};
writeFileSync(new URL('./fidelity-manifest.json', import.meta.url),
  `${JSON.stringify(manifest, null, 2)}\n`);
console.log('zapisano tests/fidelity-manifest.json');
```

- [ ] **Step 2: Napisz test (failing — manifestu jeszcze nie ma)**

```js
// tests/fidelity.test.js — zamrożenie danych graficznych zweryfikowanych
// względem oryginału. Rozbieżność = przypadkowa zmiana pikseli; jeśli zmiana
// jest zamierzona i zweryfikowana wzrokowo, przegeneruj manifest generatorem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PALETTE, BITMAPS, DIRECTIONAL } from '../js/sprites.js';
import { STAGE_MAPS } from '../js/levels-data.js';

const manifest = JSON.parse(readFileSync(new URL('./fidelity-manifest.json', import.meta.url)));
const sha = (text) => createHash('sha256').update(text).digest('hex');

test('paleta zgodna z manifestem wierności', () => {
  assert.deepEqual(PALETTE, manifest.palette);
});

test('każda bitmapa zgodna z manifestem wierności', () => {
  assert.deepEqual(Object.keys(BITMAPS).sort(), Object.keys(manifest.bitmaps).sort());
  for (const [name, rows] of Object.entries(BITMAPS)) {
    assert.equal(sha(rows.join('\n')), manifest.bitmaps[name], name);
  }
  assert.deepEqual(Object.keys(DIRECTIONAL).sort(), Object.keys(manifest.directional).sort());
  for (const [name, variants] of Object.entries(DIRECTIONAL)) {
    variants.forEach((rows, i) => assert.equal(sha(rows.join('\n')), manifest.directional[name][i], `${name}#${i}`));
  }
});

test('wszystkie 35 map zgodne z manifestem wierności', () => {
  assert.equal(STAGE_MAPS.length, 35);
  STAGE_MAPS.forEach((map, i) => assert.equal(sha(map), manifest.maps[i], `plansza ${i + 1}`));
});
```

Run: `npm test` — Expected: FAIL (brak `fidelity-manifest.json`).

- [ ] **Step 3: Finalna weryfikacja wzrokowa, potem manifest**

Przejdź listę kontrolną: (a) porównania `compare.mjs` dla wszystkich grup sprite'ów obejrzane i zgodne, (b) 35 porównań map obejrzane i zgodne, (c) zrzuty gry (tytułowy, rozgrywka plansza 1, punktacja, game over) porównane ze zrzutami referencyjnymi. Dopiero po zaliczeniu wszystkich punktów:

Run: `node tests/gen-fidelity-manifest.mjs && npm test`
Expected: wszystko PASS.

- [ ] **Step 4: Commit**

```bash
git add tests/gen-fidelity-manifest.mjs tests/fidelity-manifest.json tests/fidelity.test.js
git commit -m "test: manifest wierności zamrażający paletę, sprite'y i mapy"
```
