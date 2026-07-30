export const HISCORE_KEY = 'tank1990.hiscore';

function defaultStore() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Dostęp do localStorage może rzucać w trybie prywatnym.
    return null;
  }
}

// Jedna reguła poprawności dla odczytu i zapisu — inaczej rozjeżdżają się i zepsuta
// wartość potrafi zablokować rekord. Tylko takie liczby da się narysować czcionką HUD
// (String() daje wtedy same cyfry, bez kropki, minusa i notacji wykładniczej).
function isValidScore(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function loadHiScore(store = defaultStore()) {
  if (!store) return 0;
  try {
    const raw = store.getItem(HISCORE_KEY);
    // Number, a nie parseInt: parseInt('1e999', 10) daje 1, więc przepuszczałby śmieci.
    const value = Number(raw ?? '');
    return isValidScore(value) ? value : 0;
  } catch {
    return 0;
  }
}

export function saveHiScore(store = defaultStore(), value) {
  if (!store) return false;
  if (!isValidScore(value)) return false;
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
      if (!isValidScore(value)) return false;
      // Magazyn dzielimy z całą domeną, więc rekord czytamy ponownie przez tę samą
      // walidację: zepsuta wartość liczy się jak zero i nie blokuje nowych rekordów.
      const current = Math.max(best, loadHiScore(store));
      if (value <= current) {
        best = current;
        return false;
      }
      best = value;
      saveHiScore(store, best);
      return true;
    },
  };
}
