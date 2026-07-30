export const HISCORE_KEY = 'tank1990.hiscore';

function defaultStore() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Dostęp do localStorage może rzucać w trybie prywatnym.
    return null;
  }
}

export function loadHiScore(store = defaultStore()) {
  if (!store) return 0;
  try {
    const raw = store.getItem(HISCORE_KEY);
    // Number, a nie parseInt: parseInt('1e999', 10) daje 1, więc przepuszczałby śmieci.
    const value = Number(raw ?? '');
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function saveHiScore(store = defaultStore(), value) {
  if (!store) return false;
  try {
    store.setItem(HISCORE_KEY, String(value));
    return true;
  } catch {
    return false;
  }
}

// Rekord trzymany w pamięci, żeby gra działała także bez localStorage.
export function createStorage(store = defaultStore()) {
  let best = loadHiScore(store);
  return {
    get() {
      return best;
    },
    set(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (value <= best) return false;
      best = Math.floor(value);
      saveHiScore(store, best);
      return true;
    },
  };
}
