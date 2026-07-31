import { KILL_POINTS, RESPAWN_DELAY_MS, SCORE_POPUP_MS } from './constants.js';

// Jedno miejsce, w którym czołg faktycznie ginie: wybuch, odjęcie życia graczowi
// oraz punkty, licznik zestrzeleń i zgłoszenie bonusu po migającym wrogu.
// Wołają to zarówno trafienie pociskiem (`hitTank`), jak i granat, więc żadna
// ze ścieżek nie może po cichu rozjechać się z punktacją.
// Funkcja nie sprawdza tarczy, pancerza ani fazy pojawiania się — o tym decyduje
// strona wywołująca, bo granat celowo ignoruje pancerz.
export function destroyTank(state, tank) {
  tank.dead = true;
  state.effects.push({ kind: 'boom', x: tank.rect.x, y: tank.rect.y, msLeft: 150 });
  // Dźwięk wybuchu idzie tą samą drogą co punkty i licznik zestrzeleń, więc
  // granat brzmi tak samo jak trafienie pociskiem. Wołający nie dokłada go
  // po swojej stronie — inaczej jedna ze ścieżek znowu by się rozjechała.
  state.sounds.push(tank.side === 'player' ? 'explode-player' : 'explode-enemy');
  if (tank.side === 'player') {
    state.lives -= 1;
    state.respawnMs = RESPAWN_DELAY_MS;
  }
  if (tank.side === 'enemy') {
    state.kills[tank.kind] += 1;
    state.score += KILL_POINTS[tank.kind];
    // Biała wartość punktów wyskakuje na miejscu wraku, tak jak w oryginale.
    // Idzie tą samą drogą co punkty, więc granat i pocisk pokazują to samo.
    state.effects.push({
      kind: 'score',
      value: KILL_POINTS[tank.kind],
      x: tank.rect.x,
      y: tank.rect.y,
      msLeft: SCORE_POPUP_MS,
    });
    if (tank.flashing) state.pendingPowerup = true;
  }
}
