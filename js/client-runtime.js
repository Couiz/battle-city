import { TICK_MS, MAX_CATCHUP_TICKS } from './constants.js';

// Wszystkie kroki nadrabiane w jednej klatce dostają ten sam rzeczywisty czas.
// Numerowanie wejść i limit 60 Hz pozostają własnością MultiplayerSession.
export function startLoop(step, draw, {
  now = () => performance.now(),
  requestFrame = callback => requestAnimationFrame(callback),
} = {}) {
  let previous = now();
  let debt = 0;
  function frame(actualNow) {
    debt += actualNow - previous;
    previous = actualNow;
    let ticks = 0;
    while (debt >= TICK_MS && ticks < MAX_CATCHUP_TICKS) {
      step(TICK_MS, actualNow);
      debt -= TICK_MS;
      ticks += 1;
    }
    if (debt > TICK_MS * MAX_CATCHUP_TICKS) debt = 0;
    try {
      draw(actualNow);
    } finally {
      // Wyjątek nadal trafia do konsoli, lecz nie zabija kolejnych klatek.
      requestFrame(frame);
    }
  }
  requestFrame(frame);
}

/** Jeden krok wspólny dla solo i sesji autorytatywnej. */
export function stepClient({ app, input, multiplayer, audio, safeAudio }, dt, now) {
  const mute = input.consumeAction('mute');
  if (mute && !app.consumesTextInput()) safeAudio(() => audio.toggleMute());

  const frame = { dir: input.direction(), shoot: input.consumeAction('shoot') };
  if (app.screen === 'coop-playing') multiplayer.tick(frame, now);
  else if (app.state) {
    app.state.controls.dir = frame.dir;
    app.state.controls.shoot = frame.shoot;
  }

  // Statusy sesji zmieniają ekran dopiero na końcu tego kroku wewnątrz app.step.
  app.step(dt, input);
  const view = app.view(now);
  if (view.coop) {
    for (const name of multiplayer.drainSounds()) safeAudio(() => audio.play(name));
    const local = view.coop.tanks.find(tank => tank.slot === view.coop.localSlot);
    safeAudio(() => audio.setEngine(
      view.screen !== 'coop-playing' || !local || local.dead
        ? 'off'
        : (local.moving ? 'move' : 'idle'),
    ));
  } else if (app.state) {
    for (const name of app.state.sounds) safeAudio(() => audio.play(name));
    app.state.sounds.length = 0;
    safeAudio(() => audio.setEngine(
      view.screen !== 'playing' || app.state.player.dead
        ? 'off'
        : (app.state.player.moving ? 'move' : 'idle'),
    ));
  } else {
    safeAudio(() => audio.setEngine('off'));
  }
}
