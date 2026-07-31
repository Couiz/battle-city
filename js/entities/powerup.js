import {
  TANK_PX, CELL, GRID, TILE, SHIELD_MS, CLOCK_FREEZE_MS, SHOVEL_MS, POWERUP_POINTS,
  SCORE_POPUP_MS,
} from '../constants.js';
import { tileAt, setTile } from '../level.js';
import { destroyTank } from '../kill.js';
import { upgradeTank, giveShield } from './tank.js';

export const POWERUP_KINDS = ['star', 'grenade', 'helmet', 'clock', 'shovel', 'tank'];

export function createPowerup(kind, x, y) {
  return { kind, rect: { x, y, w: TANK_PX, h: TANK_PX }, taken: false };
}

// Losuje wolne miejsce: czołg musi móc tam wjechać, więc odrzucamy wodę,
// stal, cegłę i bazę. Las i lód są dozwolone.
// Zwraca `null`, jeśli po wyczerpaniu prób nic nie znaleziono — żadnego miejsca
// „awaryjnego” nie zgadujemy, bo bonus postawiony w murze jest nie do zebrania.
export function randomPowerupSpot(level, rng = Math.random) {
  const allowed = new Set([TILE.EMPTY, TILE.FOREST, TILE.ICE]);
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const cx = Math.floor(rng() * (GRID - 2));
    const cy = Math.floor(rng() * (GRID - 2));
    const fits = [[0, 0], [1, 0], [0, 1], [1, 1]]
      .every(([dx, dy]) => allowed.has(tileAt(level, cx + dx, cy + dy)));
    if (fits) return { x: cx * CELL, y: cy * CELL };
  }
  return null;
}

// Zwraca `null`, gdy nie ma gdzie postawić bonusu. Wołający zostawia wtedy
// zgłoszenie w mocy i spróbuje w następnym kroku — plansza się zmienia, więc
// miejsce może się zwolnić.
export function dropPowerup(state, rng = Math.random) {
  const kind = POWERUP_KINDS[Math.floor(rng() * POWERUP_KINDS.length)];
  const spot = randomPowerupSpot(state.level, rng);
  if (!spot) return null;
  // Na planszy jest najwyżej jeden bonus, jak w oryginale.
  state.powerups.length = 0;
  const powerup = createPowerup(kind, spot.x, spot.y);
  state.powerups.push(powerup);
  return powerup;
}

// `x`/`y` to lewy górny róg podniesionego bonusu — stąd wyskakuje biała liczba
// punktów. Domyślne zero zostawiamy dla wywołań, które sprawdzają wyłącznie
// skutek bonusu i nie mają planszy pod ręką.
export function applyPowerup(state, kind, x = 0, y = 0) {
  state.score += POWERUP_POINTS;
  state.effects.push({
    kind: 'score', value: POWERUP_POINTS, x, y, msLeft: SCORE_POPUP_MS,
  });

  if (kind === 'star') {
    upgradeTank(state.player);
  } else if (kind === 'grenade') {
    for (const tank of state.tanks) {
      // Wróg jeszcze migający przy pojawianiu się jest nietykalny tak samo jak
      // dla pocisków — granat go pomija, więc bonus po nim nie przepada.
      if (tank.side !== 'enemy' || tank.dead || tank.spawnBlinkMs > 0) continue;
      // Pancerz nie chroni przed granatem: ginie od razu, bez odliczania
      // `armorHits`. Punkty i licznik zestrzeleń idą tą samą drogą co trafienie
      // pociskiem, razem ze zgłoszeniem bonusu po migającym wrogu.
      destroyTank(state, tank);
    }
  } else if (kind === 'helmet') {
    giveShield(state.player, SHIELD_MS);
  } else if (kind === 'clock') {
    state.freezeMs = CLOCK_FREEZE_MS;
    for (const tank of state.tanks) {
      if (tank.side === 'enemy' && !tank.dead) tank.frozenMs = CLOCK_FREEZE_MS;
    }
  } else if (kind === 'shovel') {
    // Mur bierzemy z `level.wallCells`, wyznaczonego z nietkniętej mapy, więc
    // łopata działa na każdej planszy i zatyka też dziury wystrzelone wcześniej.
    // Migawkę robimy tylko wtedy, gdy żadna łopata nie działa: druga łopata
    // podniesiona w trakcie pierwszej ma jedynie przedłużyć efekt. Gdyby
    // zapisała stan bieżący, zapamiętałaby stal postawioną przez pierwszą
    // łopatę jako stan pierwotny i mur zostałby stalowy na zawsze.
    if (state.shovelMs <= 0) {
      state.shovelRestore = state.level.wallCells
        .map(({ cx, cy }) => ({ cx, cy, tile: tileAt(state.level, cx, cy) }));
    }
    for (const { cx, cy } of state.level.wallCells) setTile(state.level, cx, cy, TILE.STEEL);
    state.shovelMs = SHOVEL_MS;
  } else if (kind === 'tank') {
    state.lives += 1;
  }

  // Tylko dopisanie nazwy do `state.sounds` — moduł audio pozostaje nieznany
  // logice gry, więc kierunek zależności się nie odwraca.
  state.sounds.push(kind === 'tank' ? 'extra-life' : 'powerup-take');
}

export function updateShovel(state, dtMs) {
  if (state.shovelMs <= 0) return;
  state.shovelMs = Math.max(0, state.shovelMs - dtMs);
  if (state.shovelMs > 0) return;
  for (const { cx, cy, tile } of state.shovelRestore ?? []) setTile(state.level, cx, cy, tile);
  state.shovelRestore = null;
}
