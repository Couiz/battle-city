import { KILL_POINTS, RESPAWN_DELAY_MS } from './constants.js';

// Jedno miejsce, w którym czołg faktycznie ginie: wybuch, odjęcie życia graczowi
// oraz punkty, licznik zestrzeleń i zgłoszenie bonusu po migającym wrogu.
// Wołają to zarówno trafienie pociskiem (`hitTank`), jak i granat, więc żadna
// ze ścieżek nie może po cichu rozjechać się z punktacją.
// Funkcja nie sprawdza tarczy, pancerza ani fazy pojawiania się — o tym decyduje
// strona wywołująca, bo granat celowo ignoruje pancerz.
export function destroyTank(state, tank) {
  tank.dead = true;
  state.effects.push({ kind: 'boom', x: tank.rect.x, y: tank.rect.y, msLeft: 150 });
  if (tank.side === 'player') {
    state.lives -= 1;
    state.respawnMs = RESPAWN_DELAY_MS;
  }
  if (tank.side === 'enemy') {
    state.kills[tank.kind] += 1;
    state.score += KILL_POINTS[tank.kind];
    if (tank.flashing) state.pendingPowerup = true;
  }
}
