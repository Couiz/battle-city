export const HISTORY_TICKS = 64;
export const MAX_RAW_CORRECTION_PX = 4;
export const MAX_VISUAL_STEP_PX = 1;

// Porządek u32 jest jednoznaczny dla odległości mniejszych niż pół zakresu.
const delta = (a, b) => (a - b) | 0;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const zeroCorrection = () => ({ x: 0, y: 0, frames: 0, total: 1 });
function checkTick(tick) {
  if (!Number.isInteger(tick) || tick < 0 || tick > 0xffffffff) {
    throw new RangeError('tick must be u32');
  }
}

/** Właściciel core. tick(N) konsumuje wejście N; view() nie zmienia stanu. */
export function createPredictionController({ core, historyTicks = HISTORY_TICKS, correctionFrames = 6 }) {
  if (!Number.isInteger(historyTicks) || historyTicks < 1 || historyTicks > HISTORY_TICKS
      || !Number.isInteger(correctionFrames) || correctionFrames < 1) {
    throw new RangeError('invalid prediction limits');
  }
  const history = [];
  let correction = zeroCorrection();
  let lastAccepted = null;
  let closed = false;
  let started = false;
  let closedTick = 0;

  function requireOpen() {
    if (closed) throw new Error('prediction is closed');
  }
  function offset() {
    return { x: correction.x * correction.frames / correction.total,
      y: correction.y * correction.frames / correction.total };
  }
  function reset(tick, tank, authoritativeBullets) {
    if (tank) core.reset(tick, tank, false);
    else core.clearPlayer(tick, false);
    core.setAuthoritativeBulletCount(tank
      ? authoritativeBullets.filter(b => b.ownerId === tank.id && !b.enemy).length : 0);
  }
  function step(tick, frame, remoteTanks) {
    const before = core.view();
    const input = { dir: frame.dir ?? -1, shoot: frame.shoot === true };
    if (!Number.isInteger(input.dir) || input.dir < -1 || input.dir > 3) {
      throw new RangeError('invalid direction');
    }
    const remotes = remoteTanks.map(tank => ({ ...tank }));
    const fired = core.step(input.dir, input.shoot, remotes);
    history.push({ tick, frame: input, remoteTanks: remotes, tank: before.tank });
    if (history.length > historyTicks) history.shift();
    return fired;
  }

  return {
    // Full, pauza/wznowienie, reconnect i resync wywołują start, również bez czołgu.
    start(tick, tank, authoritativeBullets = []) {
      requireOpen();
      checkTick(tick);
      reset(tick, tank, authoritativeBullets);
      history.length = 0;
      correction = zeroCorrection();
      lastAccepted = tick;
      started = true;
    },

    tick(tick, frame, remoteTanks = []) {
      requireOpen();
      checkTick(tick);
      if (!started || tick !== core.view().tick) {
        throw new RangeError('input tick must equal current checkpoint');
      }
      const fired = step(tick, frame, remoteTanks);
      const view = core.view();
      // Tylko nowe wejście zgłasza dźwięk; replay nie przechodzi przez tę metodę.
      return { ...view, events: fired ? [{ type: 'shoot', tick, ownerId: view.tank.id }] : [] };
    },

    reconcile({ tick, localTank, authoritativeBullets = [] }) {
      requireOpen();
      checkTick(tick);
      if (lastAccepted !== null && delta(tick, lastAccepted) < 0) {
        return { corrected: false, ignored: true, errorPx: 0 };
      }
      const before = core.view();
      const checkpoint = tick === before.tick ? before : history.find(entry => entry.tick === tick);
      const hard = !localTank || !checkpoint?.tank || checkpoint.tank.id !== localTank.id;
      const errorPx = localTank && checkpoint?.tank ? distance(checkpoint.tank, localTank)
        : localTank ? Infinity : 0;
      const previousOffset = offset();
      const replay = hard ? [] : history.filter(entry => delta(entry.tick, tick) >= 0);
      // Stan N już rozstrzyga strzały sprzed N, także te zakończone trafieniem.
      // Usuwamy je zamiast ponownie zgadywać tożsamość pocisku z pozycji.
      reset(tick, localTank, authoritativeBullets);
      history.length = 0;
      lastAccepted = tick;
      started = true;
      if (hard) {
        correction = zeroCorrection();
        return { corrected: true, hard: true, errorPx };
      }
      for (const entry of replay) step(entry.tick, entry.frame, entry.remoteTanks);
      const after = core.view();
      const x = before.tank.x + previousOffset.x - after.tank.x;
      const y = before.tank.y + previousOffset.y - after.tank.y;
      const frames = Math.max(correctionFrames, Math.ceil(Math.hypot(x, y) / MAX_VISUAL_STEP_PX));
      correction = { x, y, frames, total: frames };
      const propertiesChanged = Object.keys(localTank).some(key => key !== 'x' && key !== 'y'
        && checkpoint.tank[key] !== localTank[key]);
      return { corrected: errorPx > 1 / 32 || propertiesChanged, hard: false, errorPx };
    },

    applyTerrain(cells) { requireOpen(); core.setCells(cells); },

    // Wywołanie raz na klatkę renderowania, niezależnie od liczby odczytów widoku.
    advanceRender() {
      requireOpen();
      if (correction.frames > 0) correction.frames--;
    },

    view() {
      const view = closed ? { tick: closedTick, tank: null, bullets: [] } : core.view();
      return { ...view, visualCorrection: offset() };
    },

    clear() {
      if (closed) return;
      closedTick = core.view().tick;
      history.length = 0;
      correction = zeroCorrection();
      lastAccepted = null;
      closed = true;
      core.free();
    },
  };
}
