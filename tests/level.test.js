import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TILE, GRID, CELL, ENEMIES_PER_STAGE, TANK_PX, PLAYER_SPAWN, ENEMY_SPAWNS, STAGE_COUNT,
} from '../js/constants.js';
import {
  parseLevel, tileAt, setTile, destroyCell,
  blocksTank, blocksBullet, eagleCells, cellRect,
} from '../js/level.js';
import { STAGE_MAPS, STAGE_ENEMY_MIX } from '../js/levels-data.js';

// Buduje poprawną mapę 26×26 z opcjonalnymi nadpisaniami pojedynczych komórek.
function mapText(overrides = {}) {
  const rows = Array.from({ length: GRID }, () => Array(GRID).fill(' '));
  rows[24][12] = 'E'; rows[24][13] = 'E';
  rows[25][12] = 'E'; rows[25][13] = 'E';
  for (const [key, char] of Object.entries(overrides)) {
    const [cx, cy] = key.split(',').map(Number);
    rows[cy][cx] = char;
  }
  return rows.map((r) => r.join('')).join('\n');
}

test('parser czyta wszystkie rodzaje kafli', () => {
  const level = parseLevel(mapText({
    '0,0': '#', '1,0': '@', '2,0': '~', '3,0': '%', '4,0': '-',
  }), 1);
  assert.equal(tileAt(level, 0, 0), TILE.BRICK);
  assert.equal(tileAt(level, 1, 0), TILE.STEEL);
  assert.equal(tileAt(level, 2, 0), TILE.WATER);
  assert.equal(tileAt(level, 3, 0), TILE.FOREST);
  assert.equal(tileAt(level, 4, 0), TILE.ICE);
  assert.equal(tileAt(level, 5, 0), TILE.EMPTY);
  assert.equal(level.stage, 1);
});

test('parser odrzuca złą liczbę wierszy', () => {
  const short = mapText().split('\n').slice(0, 25).join('\n');
  assert.throws(() => parseLevel(short, 7), /plansza 7.*25 wierszy/i);
});

test('parser odrzuca zły długość wiersza', () => {
  const rows = mapText().split('\n');
  rows[3] = rows[3].slice(0, 25);
  assert.throws(() => parseLevel(rows.join('\n'), 4), /plansza 4.*wiersz 3/i);
});

test('parser odrzuca nieznany znak i wskazuje pozycję', () => {
  assert.throws(() => parseLevel(mapText({ '5,6': 'X' }), 9), /plansza 9.*'X'.*\(5, 6\)/);
});

test('parser wymaga dokładnie jednego bloku bazy 2x2', () => {
  const rows = mapText().split('\n').map((r) => r.split(''));
  rows[24][12] = ' ';
  assert.throws(() => parseLevel(rows.map((r) => r.join('')).join('\n'), 2), /plansza 2.*baza/i);
});

test('poza planszą kafel zachowuje się jak stal', () => {
  const level = parseLevel(mapText(), 1);
  assert.equal(tileAt(level, -1, 0), TILE.STEEL);
  assert.equal(tileAt(level, GRID, 0), TILE.STEEL);
  assert.equal(tileAt(level, 0, GRID), TILE.STEEL);
});

test('blocksTank i blocksBullet zgodne z tabelą terenu', () => {
  assert.deepEqual(
    [TILE.EMPTY, TILE.BRICK, TILE.STEEL, TILE.WATER, TILE.FOREST, TILE.ICE, TILE.EAGLE].map(blocksTank),
    [false, true, true, true, false, false, true],
  );
  assert.deepEqual(
    [TILE.EMPTY, TILE.BRICK, TILE.STEEL, TILE.WATER, TILE.FOREST, TILE.ICE, TILE.EAGLE].map(blocksBullet),
    [false, true, true, false, false, false, true],
  );
});

test('cegła znika po trafieniu, stal tylko przy maksymalnym ulepszeniu', () => {
  const level = parseLevel(mapText({ '3,3': '#', '4,3': '@' }), 1);
  assert.equal(destroyCell(level, 3, 3, false), true);
  assert.equal(tileAt(level, 3, 3), TILE.EMPTY);
  assert.equal(destroyCell(level, 4, 3, false), false);
  assert.equal(tileAt(level, 4, 3), TILE.STEEL);
  assert.equal(destroyCell(level, 4, 3, true), true);
  assert.equal(tileAt(level, 4, 3), TILE.EMPTY);
});

test('woda, las i lód są niezniszczalne', () => {
  const level = parseLevel(mapText({ '1,1': '~', '2,1': '%', '3,1': '-' }), 1);
  for (const cx of [1, 2, 3]) {
    assert.equal(destroyCell(level, cx, 1, true), false);
  }
});

test('poza planszą destroyCell zwraca false (brak rzeczywistego zniszczenia)', () => {
  const level = parseLevel(mapText(), 1);
  assert.equal(destroyCell(level, -1, 0, true), false);
  assert.equal(destroyCell(level, GRID, 0, true), false);
  assert.equal(destroyCell(level, 0, GRID, true), false);
});

test('setTile i eagleCells operują na tych samych współrzędnych', () => {
  const level = parseLevel(mapText(), 1);
  assert.deepEqual(eagleCells(level), [
    { cx: 12, cy: 24 }, { cx: 13, cy: 24 }, { cx: 12, cy: 25 }, { cx: 13, cy: 25 },
  ]);
  setTile(level, 0, 0, TILE.STEEL);
  assert.equal(tileAt(level, 0, 0), TILE.STEEL);
});

test('cellRect przelicza komórkę na piksele', () => {
  assert.deepEqual(cellRect(2, 3), { x: 2 * CELL, y: 3 * CELL, w: CELL, h: CELL });
});

// Sprawdza, czy z któregokolwiek punktu startu wrogów da się dojechać do bazy.
// Przejezdność liczona na siatce komórek, czołg zajmuje 2×2 komórki.
function blockedForTank(level, cx, cy) {
  for (let dx = 0; dx < 2; dx += 1) {
    for (let dy = 0; dy < 2; dy += 1) {
      const tile = tileAt(level, cx + dx, cy + dy);
      // Cegła jest przejezdna, ponieważ czołg ją niszczy.
      // Blokujące to tylko: stal, woda i baza.
      if (tile === TILE.STEEL || tile === TILE.WATER || tile === TILE.EAGLE) {
        return true;
      }
    }
  }
  return false;
}

// Zbiór pozycji czołgu 2×2 osiągalnych z podanej pozycji. Klucz to lewy górny
// róg czołgu, więc pozycji jest (GRID-1)² — o jedną mniej w każdej osi niż komórek.
function reachableWindows(level, startCx, startCy) {
  const seen = new Set();
  const queue = [{ cx: startCx, cy: startCy }];
  while (queue.length) {
    const { cx, cy } = queue.pop();
    const key = `${cx},${cy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx; const ny = cy + dy;
      if (nx >= 0 && ny >= 0 && nx + 1 < GRID && ny + 1 < GRID && !blockedForTank(level, nx, ny)) {
        queue.push({ cx: nx, cy: ny });
      }
    }
  }
  return seen;
}

function reachesEagle(level) {
  const passable = (cx, cy) => !blockedForTank(level, cx, cy);
  const target = eagleCells(level)[0];
  const seen = new Set();
  const queue = ENEMY_SPAWNS
    .map((p) => ({ cx: p.x / CELL, cy: p.y / CELL }))
    .filter((c) => passable(c.cx, c.cy));
  while (queue.length) {
    const { cx, cy } = queue.pop();
    const key = `${cx},${cy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Baza blokuje ruch, więc dojazd oznaczamy dotknięciem komórki nad nią.
    if (cx <= target.cx + 1 && cx + 1 >= target.cx && cy + 2 >= target.cy && cy < target.cy) {
      return true;
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx; const ny = cy + dy;
      if (nx >= 0 && ny >= 0 && nx + 1 < GRID && ny + 1 < GRID && passable(nx, ny)) {
        queue.push({ cx: nx, cy: ny });
      }
    }
  }
  return false;
}

test('każda zdefiniowana plansza przechodzi walidację i jest grywalna', () => {
  assert.equal(STAGE_MAPS.length, STAGE_ENEMY_MIX.length);
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    const mix = STAGE_ENEMY_MIX[index];
    const total = mix.basic + mix.fast + mix.power + mix.armor;
    assert.equal(total, ENEMIES_PER_STAGE, `plansza ${index + 1}: mieszanka sumuje się do ${total}`);
    assert.ok(reachesEagle(level), `plansza ${index + 1}: brak drogi od wrogów do bazy`);
  });
});

test('pozycja startowa gracza jest wolna na każdej planszy', () => {
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    const cx = PLAYER_SPAWN.x / CELL; const cy = PLAYER_SPAWN.y / CELL;
    for (let dx = 0; dx < TANK_PX / CELL; dx += 1) {
      for (let dy = 0; dy < TANK_PX / CELL; dy += 1) {
        assert.equal(tileAt(level, cx + dx, cy + dy), TILE.EMPTY,
          `plansza ${index + 1}: pozycja startowa gracza zajęta`);
      }
    }
  });
});

// Mur bazy jest wyznaczany raz, przy wczytaniu mapy, i trzymany w
// `level.wallCells`. Od tej geometrii zależy poprawność łopaty na 35 planszach.
test('mur bazy planszy 1 to dokładnie 14 komórek dwuwarstwowej osłony w kształcie U', () => {
  const level = parseLevel(STAGE_MAPS[0], 1);
  const wall = level.wallCells.map(({ cx, cy }) => `${cx},${cy}`).sort();
  const expected = [
    // górna krawędź, pełna szerokość osłony
    '10,23', '11,23', '12,23', '13,23', '14,23', '15,23',
    // boki: po dwie komórki z każdej strony orła, w dwóch wierszach
    '10,24', '11,24', '14,24', '15,24',
    '10,25', '11,25', '14,25', '15,25',
  ].sort();
  assert.deepEqual(wall, expected);
  assert.equal(wall.length, 14);
});

test('mur bazy nigdy nie zawiera komórek samego orła', () => {
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    const eagle = new Set(eagleCells(level).map(({ cx, cy }) => `${cx},${cy}`));
    for (const { cx, cy } of level.wallCells) {
      assert.ok(!eagle.has(`${cx},${cy}`), `plansza ${index + 1}: orzeł w murze na (${cx},${cy})`);
      assert.notEqual(tileAt(level, cx, cy), TILE.EAGLE);
    }
  });
});

test('mur bazy o innym kształcie też jest poprawnie wyznaczony', () => {
  // Osłona jednokomórkowej grubości — inny kształt niż na planszy 1,
  // a wyznaczenie ma dalej trafiać dokładnie w mur.
  const ring = [
    [11, 23], [12, 23], [13, 23], [14, 23],
    [11, 24], [14, 24],
    [11, 25], [14, 25],
  ];
  const overrides = Object.fromEntries(ring.map(([cx, cy]) => [`${cx},${cy}`, '#']));
  const level = parseLevel(mapText(overrides), 1);

  const wall = level.wallCells.map(({ cx, cy }) => `${cx},${cy}`).sort();
  assert.deepEqual(wall, ring.map(([cx, cy]) => `${cx},${cy}`).sort());
});

// Strażnik Zadania 17: bliskość nie wystarczy, komórka musi trzymać się osłony.
test('cegła w pasie wokół bazy, ale nie stykająca się z osłoną, nie jest murem', () => {
  const ring = [
    [11, 23], [12, 23], [13, 23], [14, 23],
    [11, 24], [14, 24],
    [11, 25], [14, 25],
  ];
  const overrides = Object.fromEntries(ring.map(([cx, cy]) => [`${cx},${cy}`, '#']));
  // Obie te cegły leżą w pasie 2 komórek wokół orła (kolumny 10–15, wiersze
  // 22–25), ale żadna nie styka się bokiem z osłoną — to fragment labiryntu.
  overrides['10,22'] = '#';
  overrides['15,22'] = '@';
  const level = parseLevel(mapText(overrides), 1);

  const wall = level.wallCells.map(({ cx, cy }) => `${cx},${cy}`);
  assert.deepEqual(wall.slice().sort(), ring.map(([cx, cy]) => `${cx},${cy}`).sort());
  assert.ok(!wall.includes('10,22'), 'luźna cegła w pasie nie należy do muru');
  assert.ok(!wall.includes('15,22'), 'luźna stal w pasie nie należy do muru');
});

test('mur bazy obejmuje stal i pomija puste komórki oraz wodę', () => {
  const level = parseLevel(mapText({
    '11,23': '@', '12,23': '#', '13,23': '~', '14,23': ' ',
  }), 1);
  const wall = level.wallCells.map(({ cx, cy }) => `${cx},${cy}`).sort();
  // (12,23) to zarodek przy orle, (11,23) dołącza przez sąsiedztwo z nim.
  assert.deepEqual(wall, ['11,23', '12,23']);
});

// --- Kompletność zestawu 35 plansz -------------------------------------------

test('zestaw zawiera dokładnie 35 plansz', () => {
  assert.equal(STAGE_MAPS.length, STAGE_COUNT);
  assert.equal(STAGE_ENEMY_MIX.length, STAGE_COUNT);
});

// Osłony bazy nie sprawdzamy listą stałych komórek — każda plansza rysuje ją
// po swojemu, a `parseLevel` wylicza jej kształt do `level.wallCells`.
// Pusty mur oznaczałby, że łopata na tej planszy nic nie robi.
test('osłona bazy jest szczelna na każdej planszy', () => {
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    // Niepusty mur to warunek działania łopaty: łopata zamienia `wallCells`
    // w stal, więc pusty zbiór oznaczałby bonus, który na tej planszy nic nie robi.
    assert.ok(level.wallCells.length > 0, `plansza ${index + 1}: baza bez osłony`);
    // Szczelność sprawdzamy niezależnie od kształtu osłony (mamy warianty
    // 8-, 14- i 20-komórkowe): żadna komórka stykająca się bokiem z orłem nie
    // może być pusta ani przestrzeliwalna na wylot, bo wtedy jeden strzał
    // z zewnątrz kończy grę.
    for (const { cx, cy } of eagleCells(level)) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx; const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const tile = tileAt(level, nx, ny);
        assert.ok(tile === TILE.BRICK || tile === TILE.STEEL || tile === TILE.EAGLE,
          `plansza ${index + 1}: dziura w osłonie bazy na (${nx}, ${ny}), kafel ${tile}`);
      }
    }
  });
});

test('punkty startu wrogów są wolne na każdej planszy', () => {
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    for (const point of ENEMY_SPAWNS) {
      const cx = point.x / CELL; const cy = point.y / CELL;
      for (let dx = 0; dx < 2; dx += 1) {
        for (let dy = 0; dy < 2; dy += 1) {
          assert.equal(tileAt(level, cx + dx, cy + dy), TILE.EMPTY,
            `plansza ${index + 1}: punkt startu (${cx}, ${cy}) zajęty`);
        }
      }
    }
  });
});

test('każda plansza ma dojazd 2×2 do pola nad bazą', () => {
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    assert.ok(reachesEagle(level), `plansza ${index + 1}: brak drogi od wrogów do bazy`);
  });
});

// Gracz też strzela, więc przejezdność liczymy tą samą regułą co dla wrogów.
// Bez tego mapa mogłaby zamknąć gracza w kieszeni, z której nie ma wyjazdu.
test('gracz dojeżdża z pozycji startowej do każdego punktu startu wrogów', () => {
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    const seen = reachableWindows(level, PLAYER_SPAWN.x / CELL, PLAYER_SPAWN.y / CELL);
    for (const point of ENEMY_SPAWNS) {
      assert.ok(seen.has(`${point.x / CELL},${point.y / CELL}`),
        `plansza ${index + 1}: gracz nie dojedzie do startu wroga (${point.x / CELL}, ${point.y / CELL})`);
    }
  });
});

// Zgrubny bezpiecznik: czy plansza nie ma dużego obszaru odciętego od reszty.
// Miarą jest udział wolnych pozycji czołgu 2×2, do których gracz faktycznie
// dojedzie. Łapie kieszeń zamkniętą murem — nic więcej.
//
// Czego ten test NIE sprawdza: wnętrza zabetonowanego stalą, czyli układu, w którym
// przejezdne zostaje samo obrzeże planszy (taki był pierwszy szkic planszy 31).
// Zapieczętowanie wnętrza stalą **usuwa** te pozycje z mianownika, zamiast czynić je
// nieosiągalnymi, więc udział nawet rośnie: odrzucona wersja planszy 31 dawała 93,8%,
// a poprawiona daje 90,4%. Ta klasa wad nie ma dziś żadnego testu — kto będzie dopisywał
// plansze, niech nie zakłada, że zestaw go przed nią obroni.
//
// Próg dobrany tak, żeby nie był pułapką na dane, które przechodzą: najniższa plansza
// zestawu (31) ma 90,4%, a mutacja z komnatą zamurowaną stalą schodzi do 77,5%.
const MIN_REACHABLE_RATIO = 0.85;

test('żadna plansza nie ma dużego obszaru odciętego od reszty', () => {
  STAGE_MAPS.forEach((text, index) => {
    const level = parseLevel(text, index + 1);
    let open = 0;
    for (let cy = 0; cy + 1 < GRID; cy += 1) {
      for (let cx = 0; cx + 1 < GRID; cx += 1) {
        if (!blockedForTank(level, cx, cy)) open += 1;
      }
    }
    const seen = reachableWindows(level, PLAYER_SPAWN.x / CELL, PLAYER_SPAWN.y / CELL);
    const ratio = seen.size / open;
    assert.ok(ratio >= MIN_REACHABLE_RATIO,
      `plansza ${index + 1}: gracz dojeżdża tylko do ${seen.size} z ${open} wolnych pozycji `
      + `(${(ratio * 100).toFixed(1)}%, wymagane ${MIN_REACHABLE_RATIO * 100}%) — `
      + 'część planszy jest odcięta',
    );
  });
});

test('każda mieszanka wrogów sumuje się do 20', () => {
  STAGE_ENEMY_MIX.forEach((mix, index) => {
    const total = mix.basic + mix.fast + mix.power + mix.armor;
    assert.equal(total, ENEMIES_PER_STAGE,
      `plansza ${index + 1}: mieszanka sumuje się do ${total}`);
    for (const kind of ['basic', 'fast', 'power', 'armor']) {
      assert.equal(typeof mix[kind], 'number', `plansza ${index + 1}: brak liczby ${kind}`);
      assert.ok(mix[kind] >= 0, `plansza ${index + 1}: ujemna liczba ${kind}`);
    }
  });
});

// UWAGA: ten test opisuje łuk trudności TEGO zestawu danych, nie oryginału —
// prawdziwe składy wrogów z Battle City nie są monotoniczne. Przy podmianie
// `js/levels-data.js` na wierne dane trzeba go przepisać albo usunąć.
test('trudność rośnie — udział słabych wrogów maleje, mocnych rośnie', () => {
  const weak = STAGE_ENEMY_MIX.map((m) => m.basic);
  const strong = STAGE_ENEMY_MIX.map((m) => m.power + m.armor);
  assert.ok(weak[0] > weak[STAGE_COUNT - 1], 'zwykłych wrogów jest coraz mniej');
  assert.ok(strong[STAGE_COUNT - 1] > strong[0], 'mocnych wrogów jest coraz więcej');
  // Monotoniczność z tolerancją — kolejna plansza nie może być wyraźnie łatwiejsza.
  for (let i = 1; i < STAGE_COUNT; i += 1) {
    assert.ok(strong[i] >= strong[i - 1] - 1,
      `plansza ${i + 1} jest łatwiejsza od poprzedniej (${strong[i]} vs ${strong[i - 1]})`);
  }
});

test('żadna plansza nie jest identyczna z inną', () => {
  const seen = new Map();
  STAGE_MAPS.forEach((text, index) => {
    if (seen.has(text)) {
      assert.fail(`plansza ${index + 1} jest kopią planszy ${seen.get(text) + 1}`);
    }
    seen.set(text, index);
  });
});

// UWAGA: kolejność wprowadzania terenu jest autorska dla TEGO zestawu danych.
// W oryginale las jest już na planszy 2, a lód na 4, więc po podmianie
// `js/levels-data.js` na wierne mapy ten test trzeba przepisać albo usunąć.
test('kolejne plansze wprowadzają nowe rodzaje terenu', () => {
  const has = (index, tile) => {
    const level = parseLevel(STAGE_MAPS[index - 1], index);
    return level.cells.includes(tile);
  };
  assert.ok(has(4, TILE.WATER), 'woda pojawia się od planszy 4');
  assert.ok(has(6, TILE.FOREST), 'las pojawia się od planszy 6');
  assert.ok(has(9, TILE.ICE), 'lód pojawia się od planszy 9');
  assert.ok(has(12, TILE.STEEL), 'stal na planszy 12');
  // Późne plansze mają mieć wyraźnie więcej stali niż wczesne.
  const steel = (index) => parseLevel(STAGE_MAPS[index - 1], index)
    .cells.filter((t) => t === TILE.STEEL).length;
  const early = [1, 2, 3, 4, 5].reduce((sum, i) => sum + steel(i), 0);
  const late = [31, 32, 33, 34, 35].reduce((sum, i) => sum + steel(i), 0);
  assert.ok(late > early, `stali na końcu ${late}, na początku ${early}`);
});

test('mur bazy pochodzi z nietkniętej mapy — dziura po strzale go nie zmniejsza', () => {
  const level = parseLevel(STAGE_MAPS[0], 1);
  const before = level.wallCells.map(({ cx, cy }) => `${cx},${cy}`);
  const { cx, cy } = level.wallCells[0];
  assert.equal(destroyCell(level, cx, cy, false), true);
  assert.equal(tileAt(level, cx, cy), TILE.EMPTY);
  assert.deepEqual(level.wallCells.map((c) => `${c.cx},${c.cy}`), before);
});
