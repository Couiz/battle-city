import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TILE, CELL, GRID, DIR, MAX_TIER, PLAYER_LIVES, POWERUP_POINTS,
  SHIELD_MS, CLOCK_FREEZE_MS, SHOVEL_MS, TANK_PX,
  ARMOR_HITS, KILL_POINTS, SPAWN_BLINK_MS,
} from '../js/constants.js';
import { parseLevel, tileAt, setTile, destroyCell } from '../js/level.js';
import { createTank } from '../js/entities/tank.js';
import {
  POWERUP_KINDS, createPowerup, randomPowerupSpot, dropPowerup, applyPowerup, updateShovel,
} from '../js/entities/powerup.js';
import { createGameState, hitTank, tick } from '../js/game.js';

test('istnieje sześć rodzajów bonusów', () => {
  assert.deepEqual(POWERUP_KINDS, ['star', 'grenade', 'helmet', 'clock', 'shovel', 'tank']);
});

test('gwiazdka podnosi stopień, każdy bonus daje 500 punktów', () => {
  const state = createGameState({ stageIndex: 0 });
  applyPowerup(state, 'star');
  assert.equal(state.player.tier, 1);
  assert.equal(state.score, POWERUP_POINTS);
  for (let i = 0; i < 5; i += 1) applyPowerup(state, 'star');
  assert.equal(state.player.tier, MAX_TIER);
});

test('granat niszczy wszystkich wrogów na ekranie i dolicza za nich punkty', () => {
  const state = createGameState({ stageIndex: 0 });
  const enemies = ['basic', 'fast'].map((kind, i) => {
    const tank = createTank({ side: 'enemy', kind, x: (4 + i * 3) * CELL, y: 4 * CELL, dir: DIR.DOWN });
    state.tanks.push(tank);
    return tank;
  });
  applyPowerup(state, 'grenade');
  for (const enemy of enemies) assert.equal(enemy.dead, true);
  assert.equal(state.score, POWERUP_POINTS + 100 + 200);
  assert.equal(state.kills.basic, 1);
  assert.equal(state.kills.fast, 1);
  assert.equal(state.player.dead, false, 'granat nie szkodzi graczowi');
});

test('granat po migającym wrogu zgłasza bonus do wystawienia', () => {
  const state = createGameState({ stageIndex: 0 });
  const enemy = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  enemy.flashing = true;
  state.tanks.push(enemy);
  applyPowerup(state, 'grenade');
  assert.equal(enemy.dead, true);
  assert.equal(state.pendingPowerup, true, 'bonus po błyskającym wrogu nie może przepaść');
});

test('granat zabija pancernego wroga za jednym razem, mimo pełnego pancerza', () => {
  const state = createGameState({ stageIndex: 0 });
  const armor = createTank({ side: 'enemy', kind: 'armor', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  state.tanks.push(armor);
  assert.equal(armor.armorHits, ARMOR_HITS, 'test ma sens tylko przy pełnym pancerzu');
  applyPowerup(state, 'grenade');
  assert.equal(armor.dead, true);
  assert.equal(state.kills.armor, 1);
  assert.equal(state.score, POWERUP_POINTS + KILL_POINTS.armor);
});

test('granat pomija wroga jeszcze migającego przy pojawianiu się', () => {
  const state = createGameState({ stageIndex: 0 });
  const blinking = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  blinking.spawnBlinkMs = SPAWN_BLINK_MS;
  blinking.flashing = true;
  state.tanks.push(blinking);
  applyPowerup(state, 'grenade');
  assert.equal(blinking.dead, false, 'w fazie pojawiania się czołg jest nietykalny');
  assert.equal(state.kills.basic, 0);
  assert.equal(state.score, POWERUP_POINTS, 'bez punktów za wroga, który nie zginął');
  assert.equal(state.pendingPowerup, false, 'jego bonus wciąż czeka na zestrzelenie');
});

// Granat i pocisk muszą liczyć tak samo — inaczej punktacja rozjedzie się po cichu.
test('granat nalicza punkty i zestrzelenia identycznie jak trafienia przez hitTank', () => {
  const kinds = ['basic', 'fast', 'power', 'armor'];

  const byGrenade = createGameState({ stageIndex: 0 });
  kinds.forEach((kind, i) => {
    byGrenade.tanks.push(createTank({
      side: 'enemy', kind, x: (2 + i * 3) * CELL, y: 2 * CELL, dir: DIR.DOWN,
    }));
  });
  applyPowerup(byGrenade, 'grenade');

  const byBullet = createGameState({ stageIndex: 0 });
  for (const kind of kinds) {
    const enemy = createTank({ side: 'enemy', kind, x: 2 * CELL, y: 2 * CELL, dir: DIR.DOWN });
    byBullet.tanks.push(enemy);
    while (!enemy.dead) hitTank(byBullet, enemy);
  }

  assert.deepEqual(byGrenade.kills, byBullet.kills);
  // Po odjęciu premii za sam bonus obie ścieżki dają ten sam wynik.
  assert.equal(byGrenade.score - POWERUP_POINTS, byBullet.score);
});

test('hełm daje tarczę na pełny czas', () => {
  const state = createGameState({ stageIndex: 0 });
  applyPowerup(state, 'helmet');
  assert.equal(state.player.shieldMs, SHIELD_MS);
});

test('zegar zamraża wszystkich wrogów, ale nie gracza', () => {
  const state = createGameState({ stageIndex: 0 });
  const enemy = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  state.tanks.push(enemy);
  applyPowerup(state, 'clock');
  assert.equal(enemy.frozenMs, CLOCK_FREEZE_MS);
  assert.equal(state.player.frozenMs, 0);
});

test('zamrożenie obejmuje też wrogów pojawiających się w trakcie jego trwania', () => {
  const state = createGameState({ stageIndex: 0 });
  applyPowerup(state, 'clock');
  assert.equal(state.freezeMs, CLOCK_FREEZE_MS);
});

test('łopata zmienia osłonę bazy na stal i przywraca cegłę po czasie', () => {
  const state = createGameState({ stageIndex: 0 });
  const wall = state.level.wallCells;
  // Oryginalna plansza 1 ma osłonę jednokomórkowej grubości — 8 cegieł w kształcie U.
  assert.equal(wall.length, 8, 'cała osłona planszy 1');
  applyPowerup(state, 'shovel');
  for (const { cx, cy } of wall) {
    assert.equal(tileAt(state.level, cx, cy), TILE.STEEL, `komórka ${cx},${cy}`);
  }
  assert.equal(state.shovelMs, SHOVEL_MS);
  updateShovel(state, SHOVEL_MS);
  for (const { cx, cy } of wall) {
    assert.equal(tileAt(state.level, cx, cy), TILE.BRICK, `komórka ${cx},${cy} po wygaśnięciu`);
  }
  assert.equal(state.shovelMs, 0);
});

test('łopata przywraca każdą komórkę muru do jej pierwotnego kafla, nie hurtem cegły', () => {
  const state = createGameState({ stageIndex: 0 });
  // Kawałek osłony ze stali — po wygaśnięciu ma wrócić stalą, a nie cegłą.
  const wall = state.level.wallCells;
  setTile(state.level, wall[0].cx, wall[0].cy, TILE.STEEL);
  const before = wall.map(({ cx, cy }) => tileAt(state.level, cx, cy));

  applyPowerup(state, 'shovel');
  assert.ok(
    wall.every(({ cx, cy }) => tileAt(state.level, cx, cy) === TILE.STEEL),
    'na czas bonusu cały mur jest stalowy',
  );
  updateShovel(state, SHOVEL_MS);

  const after = wall.map(({ cx, cy }) => tileAt(state.level, cx, cy));
  assert.deepEqual(after, before);
  assert.equal(tileAt(state.level, wall[0].cx, wall[0].cy), TILE.STEEL);
});

test('łopata nie odtwarza cegły tam, gdzie osłona była już zniszczona', () => {
  const state = createGameState({ stageIndex: 0 });
  const { cx, cy } = state.level.wallCells[0];
  state.level.cells[cy * GRID + cx] = TILE.EMPTY;
  applyPowerup(state, 'shovel');
  updateShovel(state, SHOVEL_MS);
  assert.equal(tileAt(state.level, cx, cy), TILE.EMPTY);
});

test('druga łopata w trakcie pierwszej przedłuża efekt, ale nie zamienia muru w stal na stałe', () => {
  const state = createGameState({ stageIndex: 0 });
  const wall = state.level.wallCells;
  const before = wall.map(({ cx, cy }) => tileAt(state.level, cx, cy));

  applyPowerup(state, 'shovel');
  updateShovel(state, SHOVEL_MS / 2);
  applyPowerup(state, 'shovel');
  assert.equal(state.shovelMs, SHOVEL_MS, 'druga łopata odnawia czas');

  updateShovel(state, SHOVEL_MS);
  const after = wall.map(({ cx, cy }) => tileAt(state.level, cx, cy));
  assert.deepEqual(after, before, 'mur wraca do stanu pierwotnego, nie zostaje stalowy');
  for (const { cx, cy } of wall) {
    assert.equal(tileAt(state.level, cx, cy), TILE.BRICK, `komórka ${cx},${cy}`);
  }
});

test('łopata zatyka stalą dziurę wystrzeloną w murze przed jej podniesieniem', () => {
  const state = createGameState({ stageIndex: 0 });
  const { cx, cy } = state.level.wallCells[0];
  destroyCell(state.level, cx, cy, false);
  assert.equal(tileAt(state.level, cx, cy), TILE.EMPTY);

  applyPowerup(state, 'shovel');
  assert.equal(tileAt(state.level, cx, cy), TILE.STEEL, 'dziura zatkana na czas bonusu');

  updateShovel(state, SHOVEL_MS);
  assert.equal(tileAt(state.level, cx, cy), TILE.EMPTY, 'po wygaśnięciu znów dziura');
});

// Plansza bez ani jednego wolnego pola 2×2 — ścieżka wyczerpania prób.
function blockedLevel() {
  const rows = Array.from({ length: GRID }, () => Array(GRID).fill('@'));
  rows[24][12] = 'E'; rows[24][13] = 'E'; rows[25][12] = 'E'; rows[25][13] = 'E';
  return parseLevel(rows.map((r) => r.join('')).join('\n'), 1);
}

test('randomPowerupSpot zwraca null, gdy na planszy nie ma miejsca na bonus', () => {
  assert.equal(randomPowerupSpot(blockedLevel(), Math.random), null);
});

test('dropPowerup nic nie stawia, gdy nie ma wolnego miejsca', () => {
  const state = { level: blockedLevel(), powerups: [] };
  assert.equal(dropPowerup(state, Math.random), null);
  assert.deepEqual(state.powerups, []);
});

test('nieudane wystawienie bonusu nie gubi zgłoszenia — próba ponawia się', () => {
  // rng stałe na 0: losowanie zawsze wskazuje lewy górny róg, więc test nie
  // zależy od szczęścia — sprawdza wyłącznie logikę ponawiania.
  const state = createGameState({ stageIndex: 0, rng: () => 0 });
  state.level = blockedLevel();
  state.pendingPowerup = true;

  tick(state, 16);
  assert.deepEqual(state.powerups, [], 'nie ma gdzie postawić bonusu');
  assert.equal(state.pendingPowerup, true, 'zgłoszenie czeka na wolne miejsce');

  // Zwalniamy dokładnie to pole 2×2, które wskaże rng.
  for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) setTile(state.level, cx, cy, TILE.EMPTY);
  tick(state, 16);
  assert.equal(state.pendingPowerup, false, 'po zwolnieniu miejsca bonus zostaje wystawiony');
  assert.equal(state.powerups.length, 1);
  assert.deepEqual(
    { x: state.powerups[0].rect.x, y: state.powerups[0].rect.y },
    { x: 0, y: 0 },
  );
});

// Za podniesienie bonusu w oryginale wyskakuje białe „500" — ten sam efekt co
// przy zestrzeleniu, tylko z wartością POWERUP_POINTS i na pozycji bonusu.
test('podniesiony bonus zostawia wyskakujące punkty na swojej pozycji', () => {
  const state = createGameState({ stageIndex: 0 });

  applyPowerup(state, 'helmet', 3 * CELL, 5 * CELL);

  const score = state.effects.find((e) => e.kind === 'score');
  assert.ok(score, 'brak efektu punktów po bonusie');
  assert.equal(score.value, POWERUP_POINTS);
  assert.deepEqual([score.x, score.y], [3 * CELL, 5 * CELL]);
  assert.ok(score.msLeft > 0, 'efekt gaśnie natychmiast');
});

test('podniesienie bonusu w rozgrywce stawia punkty tam, gdzie leżał bonus', () => {
  const state = createGameState({ stageIndex: 0 });
  const { x, y } = state.player.rect;
  state.powerups.push(createPowerup('clock', x, y));

  tick(state, 16);

  const score = state.effects.find((e) => e.kind === 'score');
  assert.ok(score, 'brak efektu punktów po podniesieniu bonusu');
  assert.deepEqual([score.x, score.y], [x, y]);
});

test('bonus czołgu dodaje życie', () => {
  const state = createGameState({ stageIndex: 0 });
  applyPowerup(state, 'tank');
  assert.equal(state.lives, PLAYER_LIVES + 1);
});

test('losowa pozycja bonusu jest w polu gry i nie na wodzie ani na bazie', () => {
  const rows = Array.from({ length: GRID }, () => Array(GRID).fill(' '));
  rows[24][12] = 'E'; rows[24][13] = 'E'; rows[25][12] = 'E'; rows[25][13] = 'E';
  for (let cx = 0; cx < GRID; cx += 1) { rows[10][cx] = '~'; rows[11][cx] = '~'; }
  const level = parseLevel(rows.map((r) => r.join('')).join('\n'), 1);
  for (let i = 0; i < 200; i += 1) {
    const spot = randomPowerupSpot(level, Math.random);
    assert.ok(spot.x >= 0 && spot.x + TANK_PX <= GRID * CELL);
    assert.ok(spot.y >= 0 && spot.y + TANK_PX <= GRID * CELL);
    const cy = Math.floor(spot.y / CELL);
    assert.ok(tileAt(level, Math.floor(spot.x / CELL), cy) !== TILE.WATER);
    assert.ok(tileAt(level, Math.floor(spot.x / CELL), cy) !== TILE.EAGLE);
  }
});

test('createPowerup ustawia rozmiar i rodzaj', () => {
  const powerup = createPowerup('star', 32, 48);
  assert.equal(powerup.kind, 'star');
  assert.deepEqual(powerup.rect, { x: 32, y: 48, w: TANK_PX, h: TANK_PX });
  assert.equal(powerup.taken, false);
});
