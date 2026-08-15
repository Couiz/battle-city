// Kontroler predykcji: historia wejść, uzgadnianie z migawką serwera i
// wygładzanie korekty. Cała fizyka siedzi w rdzeniu WASM (`PredictionCore`) —
// tutaj tylko pamięć ticków i arytmetyka przesunięcia obrazu.

/** Ile ticków wejść trzymamy do odtworzenia po korekcie. */
export const HISTORY_TICKS = 64;
/** Wygładzanie nie przesuwa obrazu szybciej niż o tyle pikseli na klatkę. */
export const MAX_VISUAL_STEP_PX = 1;
/** Poniżej pół kroku kwantyzacji pozycji rozjazd jest szumem, nie błędem. */
const EPSILON_PX = 1 / 32;

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const NO_CORRECTION = { x: 0, y: 0, frames: 0, total: 0 };

export function createPredictionController({
  core,
  historyTicks = HISTORY_TICKS,
  correctionFrames = 6,
}) {
  const history = [];
  let correction = { ...NO_CORRECTION };
  let lastAppliedTick = -1;

  function remember(tick, frame, remoteTanks) {
    const view = core.view();
    history.push({ tick, frame, remoteTanks, tank: view.tank });
    while (history.length > historyTicks) history.shift();
    return view;
  }

  /** Przesunięcie, które pokaże najbliższe `view()` — reszta wygładzania. */
  function pendingOffset() {
    if (correction.frames <= 0) return { x: 0, y: 0 };
    return {
      x: (correction.x * correction.frames) / correction.total,
      y: (correction.y * correction.frames) / correction.total,
    };
  }

  /** Skok bez wygładzania: obraz i tak ląduje gdzie indziej. */
  function hardReset(tick, authoritative) {
    history.length = 0;
    correction = { ...NO_CORRECTION };
    if (authoritative) core.reset(tick, authoritative, true);
    else core.clearPlayer(tick, true);
  }

  return {
    start(tick, tank) {
      history.length = 0;
      correction = { ...NO_CORRECTION };
      lastAppliedTick = tick;
      core.reset(tick, tank, false);
    },

    tick(tick, frame, remoteTanks = []) {
      core.step(frame.dir ?? -1, frame.shoot, remoteTanks);
      return remember(tick, frame, remoteTanks);
    },

    reconcile(snapshot) {
      // Datagramy potrafią przyjść powtórzone albo nie po kolei. Po miękkiej
      // korekcie historia jest przycięta do ticków późniejszych niż migawka,
      // więc powtórka trafiłaby w brak checkpointu i cofnęła predykcję
      // twardym resetem — czyli dokładnie w widoczny rubber-band.
      if (snapshot.tick <= lastAppliedTick) {
        return { corrected: false, stale: true, errorPx: 0 };
      }
      lastAppliedTick = snapshot.tick;

      const authoritative = snapshot.localTank;
      if (!authoritative) {
        hardReset(snapshot.tick, undefined);
        return { corrected: true, hard: true, errorPx: 0 };
      }
      // Bez punktu odniesienia nie ma czego odtwarzać: migawka starsza niż
      // historia albo z okresu, gdy predykcja nie miała własnego czołgu.
      const checkpoint = history.find((entry) => entry.tick === snapshot.tick);
      if (!checkpoint?.tank) {
        hardReset(snapshot.tick, authoritative);
        return { corrected: true, hard: true, errorPx: Infinity };
      }

      const errorPx = distance(checkpoint.tank, authoritative);
      if (errorPx <= EPSILON_PX) {
        // Trafna predykcja też potrzebuje migawki: tarczy ani poziomu czołgu
        // nie da się wyprowadzić z wejść gracza, a flagi w rdzeniu żyją tylko
        // dwa ticki. Odświeżenie nie rusza pozycji, ticku ani historii.
        core.refreshFlags(authoritative);
        return { corrected: false, errorPx };
      }

      const pending = pendingOffset();
      const before = core.view().tank;
      core.reset(snapshot.tick, authoritative, true);
      const replay = history.filter((entry) => entry.tick > snapshot.tick);
      history.length = 0;
      for (const entry of replay) {
        core.step(entry.frame.dir ?? -1, entry.frame.shoot, entry.remoteTanks);
        remember(entry.tick, entry.frame, entry.remoteTanks);
      }

      // Obraz zostaje tam, gdzie był, i dopiero przez kilka klatek dojeżdża do
      // poprawionej pozycji — inaczej każda korekta byłaby widocznym skokiem.
      // Punktem wyjścia jest pozycja WYŚWIETLANA, czyli rdzeń plus reszta
      // poprzedniego wygładzania: migawki lecą co dwa ticki, a dojazd trwa co
      // najmniej sześć klatek, więc korekty prawie zawsze się nakładają.
      const after = core.view().tank;
      const x = before ? before.x + pending.x - after.x : 0;
      const y = before ? before.y + pending.y - after.y : 0;
      const frames = Math.max(
        correctionFrames,
        Math.ceil(Math.max(Math.abs(x), Math.abs(y)) / MAX_VISUAL_STEP_PX),
      );
      correction = { x, y, frames, total: frames };
      return { corrected: true, hard: false, errorPx };
    },

    applyTerrain(cells) {
      core.setCells(cells);
    },

    // Pociski ujęte w migawce przechodzą na własność serwera — rdzeń zapomina
    // ich predykowane bliźniaki, żeby po śmierci pocisku serwera nie wracały
    // do widoku jako duchy.
    confirmBullets(serverBullets) {
      core.confirmBullets(serverBullets);
    },

    view() {
      const view = core.view();
      const visual = { x: 0, y: 0 };
      if (correction.frames > 0) {
        visual.x = (correction.x * correction.frames) / correction.total;
        visual.y = (correction.y * correction.frames) / correction.total;
        correction.frames -= 1;
      }
      return { ...view, visualCorrection: visual };
    },

    clear() {
      history.length = 0;
      correction = { ...NO_CORRECTION };
      core.free();
    },
  };
}
