import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DIR, CELL, GRID, TILE, TICK_MS, MAX_TIER, SHIELD_MS, SPAWN_SHIELD_MS, PLAYER_LIVES,
  PLAYER_SPAWN, ARMOR_HITS, KILL_POINTS, SHOOT_COOLDOWN_MS,
} from '../js/constants.js';
import { setTile } from '../js/level.js';
import {
  createTank, upgradeTank, giveShield, isShielded, updateTimers,
} from '../js/entities/tank.js';
import {
  createGameState, hitTank, respawnPlayer, canShoot, shoot, tick,
} from '../js/game.js';
import { rectsOverlap } from '../js/collision.js';

const player = () => createTank({ side: 'player', kind: 'player', x: 0, y: 0, dir: DIR.UP });

test('nowy gracz ma stopień 0, wróg pancerny ma pełną wytrzymałość', () => {
  assert.equal(player().tier, 0);
  const armor = createTank({ side: 'enemy', kind: 'armor', x: 0, y: 0, dir: DIR.DOWN });
  assert.equal(armor.armorHits, ARMOR_HITS);
});

test('ulepszenia kumulują się i zatrzymują na maksimum', () => {
  const tank = player();
  for (let i = 0; i < 10; i += 1) upgradeTank(tank);
  assert.equal(tank.tier, MAX_TIER);
});

test('tarcza działa przez zadany czas i wygasa', () => {
  const tank = player();
  assert.equal(isShielded(tank), false);
  giveShield(tank, SHIELD_MS);
  assert.equal(isShielded(tank), true);
  updateTimers(tank, SHIELD_MS - 1);
  assert.equal(isShielded(tank), true);
  updateTimers(tank, 2);
  assert.equal(isShielded(tank), false);
});

test('gracz ma jeden pocisk do stopnia 1 i dwa od stopnia 2', () => {
  const state = createGameState({ stageIndex: 0 });
  assert.ok(shoot(state, state.player));
  // Cooldown to osobna bramka — przewijamy go, żeby test mierzył sam limit
  // pocisków w locie, a nie przerwę między strzałami.
  updateTimers(state.player, SHOOT_COOLDOWN_MS);
  assert.equal(canShoot(state, state.player), false);
  state.player.tier = 2;
  assert.equal(canShoot(state, state.player), true);
  assert.ok(shoot(state, state.player));
  updateTimers(state.player, SHOOT_COOLDOWN_MS);
  assert.equal(canShoot(state, state.player), false);
});

test('po strzale czołg ma przerwę, nawet gdy pocisk już zniknął', () => {
  const state = createGameState({ stageIndex: 0 });
  assert.ok(shoot(state, state.player));
  // Slot pocisku zwalnia się natychmiast — jedyną blokadą zostaje cooldown.
  state.bullets.length = 0;
  assert.equal(canShoot(state, state.player), false);
  updateTimers(state.player, SHOOT_COOLDOWN_MS - 1);
  assert.equal(canShoot(state, state.player), false);
  updateTimers(state.player, 2);
  assert.equal(canShoot(state, state.player), true);
});

// Regresja: bez cooldownu trzymana spacja przy ścianie tuż przed lufą dawała
// 60 strzałów na sekundę — pocisk ginął w tej samej klatce, w której powstał,
// więc limit „jeden pocisk w locie" nie hamował niczego.
test('trzymana spacja przy ścianie tuż przed lufą nie zamienia się w karabin', () => {
  const state = createGameState({ stageIndex: 0 });
  state.spawner.cooldownMs = Number.MAX_SAFE_INTEGER;   // izolujemy strzał gracza
  state.player.shieldMs = 0;
  // Stal tuż przed lufą: pocisk ginie natychmiast i nie da się jej zniszczyć.
  for (let cx = 0; cx < GRID; cx += 1) setTile(state.level, cx, 23, TILE.STEEL);
  state.player.dir = DIR.UP;
  state.controls.shoot = true;

  let shots = 0;
  for (let i = 0; i < 60; i += 1) {
    tick(state, TICK_MS);
    shots += state.sounds.filter((name) => name === 'shoot').length;
  }
  const limit = Math.ceil(1000 / SHOOT_COOLDOWN_MS);
  assert.ok(shots <= limit, `strzałów w sekundę: ${shots}, dopuszczalne najwyżej ${limit}`);
});

test('trafienie gracza z tarczą nie zabija', () => {
  const state = createGameState({ stageIndex: 0 });
  giveShield(state.player, SHIELD_MS);
  assert.equal(hitTank(state, state.player), false);
  assert.equal(state.player.dead, false);
  assert.equal(state.lives, PLAYER_LIVES);
});

test('trafienie gracza bez tarczy zabiera życie i planuje respawn', () => {
  const state = createGameState({ stageIndex: 0 });
  state.player.shieldMs = 0;
  assert.equal(hitTank(state, state.player), true);
  assert.equal(state.player.dead, true);
  assert.equal(state.lives, PLAYER_LIVES - 1);
  assert.ok(state.respawnMs > 0);
});

test('respawn stawia gracza na pozycji startowej, resetuje stopień i daje tarczę', () => {
  const state = createGameState({ stageIndex: 0 });
  state.player.tier = 3;
  state.player.shieldMs = 0;
  hitTank(state, state.player);
  respawnPlayer(state);
  assert.equal(state.player.dead, false);
  assert.equal(state.player.tier, 0);
  assert.deepEqual([state.player.rect.x, state.player.rect.y], [PLAYER_SPAWN.x, PLAYER_SPAWN.y]);
  assert.equal(state.player.shieldMs, SPAWN_SHIELD_MS);
  assert.equal(state.player.dir, DIR.UP);
});

test('wróg pancerny wymaga czterech trafień', () => {
  const state = createGameState({ stageIndex: 0 });
  const armor = createTank({ side: 'enemy', kind: 'armor', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  state.tanks.push(armor);
  for (let i = 0; i < ARMOR_HITS - 1; i += 1) {
    assert.equal(hitTank(state, armor), false, `trafienie ${i + 1}`);
    assert.equal(armor.dead, false);
  }
  assert.equal(hitTank(state, armor), true);
  assert.equal(armor.dead, true);
});

test('pozostałe typy wrogów giną od jednego trafienia', () => {
  for (const kind of ['basic', 'fast', 'power']) {
    const state = createGameState({ stageIndex: 0 });
    const enemy = createTank({ side: 'enemy', kind, x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
    state.tanks.push(enemy);
    assert.equal(hitTank(state, enemy), true, kind);
  }
});

// W oryginale nad zestrzelonym wrogiem przez chwilę wisi biała wartość jego
// punktów. Efekt musi wychodzić z tej samej ścieżki co wybuch i punktacja,
// czyli z `destroyTank` — inaczej granat rozjechałby się z trafieniem pociskiem.
test('zestrzelony wróg zostawia obok wybuchu wyskakujące punkty za swój typ', () => {
  for (const kind of ['basic', 'fast', 'power']) {
    const state = createGameState({ stageIndex: 0 });
    const enemy = createTank({
      side: 'enemy', kind, x: 4 * CELL, y: 6 * CELL, dir: DIR.DOWN,
    });
    state.tanks.push(enemy);

    hitTank(state, enemy);

    assert.ok(state.effects.some((e) => e.kind === 'boom'), `${kind}: brak wybuchu`);
    const score = state.effects.find((e) => e.kind === 'score');
    assert.ok(score, `${kind}: brak efektu punktów`);
    assert.equal(score.value, KILL_POINTS[kind], `${kind}: zła wartość punktów`);
    assert.deepEqual([score.x, score.y], [enemy.rect.x, enemy.rect.y], `${kind}: zła pozycja`);
    assert.ok(score.msLeft > 0, `${kind}: efekt gaśnie natychmiast`);
  }
});

test('zestrzelony gracz nie zostawia wyskakujących punktów', () => {
  const state = createGameState({ stageIndex: 0 });
  state.player.shieldMs = 0;

  hitTank(state, state.player);

  assert.equal(state.effects.filter((e) => e.kind === 'score').length, 0);
});

test('gracz bez żyć nie odradza się', () => {
  const state = createGameState({ stageIndex: 0 });
  state.lives = 1;
  state.player.shieldMs = 0;
  hitTank(state, state.player);
  assert.equal(state.lives, 0);
  respawnPlayer(state);
  assert.equal(state.player.dead, true);
});

test('respawn na zajętym punkcie startowym pozwala się rozjechać zamiast zamarznąć', () => {
  const state = createGameState({ stageIndex: 0 });
  const blocker = createTank({
    side: 'enemy', kind: 'basic', x: PLAYER_SPAWN.x, y: PLAYER_SPAWN.y, dir: DIR.DOWN,
  });
  // Blocker musi stać nieruchomo: od Zadania 10 wrogami steruje AI i goniłby
  // gracza, a ten test sprawdza wyłącznie wyjście z nałożenia, nie zachowanie AI.
  blocker.frozenMs = 10000;
  state.tanks.push(blocker);
  state.player.shieldMs = 0;
  hitTank(state, state.player);
  respawnPlayer(state);

  // Gracz wraca dokładnie na PLAYER_SPAWN, nakładając się na blocker.
  assert.deepEqual([state.player.rect.x, state.player.rect.y], [PLAYER_SPAWN.x, PLAYER_SPAWN.y]);
  assert.equal(rectsOverlap(state.player.rect, blocker.rect), true, 'test setup: nałożenie po respawnie');

  state.controls.dir = DIR.LEFT;
  for (let i = 0; i < 30; i += 1) tick(state, 16);

  assert.ok(state.player.rect.x < PLAYER_SPAWN.x, 'gracz faktycznie mógł odjechać od punktu startowego');
  assert.equal(
    rectsOverlap(state.player.rect, blocker.rect),
    false,
    'po kilku tickach gracz i blocker już się nie nakładają',
  );
});
