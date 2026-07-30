import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISCORE_KEY, loadHiScore, saveHiScore, createStorage } from '../js/storage.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem(key) { return key in data ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
  };
}

const throwingStore = {
  getItem() { throw new Error('dostęp zablokowany'); },
  setItem() { throw new Error('dostęp zablokowany'); },
};

test('brak zapisanego rekordu daje zero', () => {
  assert.equal(loadHiScore(memoryStore()), 0);
});

test('zapisany rekord jest odczytywany jako liczba', () => {
  assert.equal(loadHiScore(memoryStore({ [HISCORE_KEY]: '12500' })), 12500);
});

test('uszkodzona wartość jest traktowana jak brak rekordu', () => {
  for (const raw of ['abc', '', '-5', 'NaN', '1e999']) {
    assert.equal(loadHiScore(memoryStore({ [HISCORE_KEY]: raw })), 0, `wartość '${raw}'`);
  }
});

test('zapis utrwala wartość i zwraca true', () => {
  const store = memoryStore();
  assert.equal(saveHiScore(store, 4200), true);
  assert.equal(store.data[HISCORE_KEY], '4200');
  assert.equal(loadHiScore(store), 4200);
});

test('zablokowany localStorage nie wywala gry', () => {
  assert.equal(loadHiScore(throwingStore), 0);
  assert.equal(saveHiScore(throwingStore, 100), false);
});

test('brak localStorage w środowisku nie wywala gry', () => {
  assert.equal(loadHiScore(null), 0);
  assert.equal(saveHiScore(null, 100), false);
});

test('createStorage zapisuje tylko wyniki wyższe od rekordu', () => {
  const storage = createStorage(memoryStore());
  assert.equal(storage.get(), 0);
  assert.equal(storage.set(1000), true);
  assert.equal(storage.get(), 1000);
  assert.equal(storage.set(500), false, 'niższy wynik nie nadpisuje rekordu');
  assert.equal(storage.get(), 1000);
  assert.equal(storage.set(1500), true);
  assert.equal(storage.get(), 1500);
});

test('createStorage odrzuca wartości niebędące skończonymi liczbami', () => {
  const storage = createStorage(memoryStore());
  for (const value of [NaN, Infinity, '1000', null, undefined]) {
    assert.equal(storage.set(value), false, `wartość ${String(value)}`);
  }
  assert.equal(storage.get(), 0);
});

// --- Dodatkowe pokrycie: wrogie środowiska i śmieci w magazynie ---

test('klucz rekordu ma umówioną nazwę', () => {
  assert.equal(HISCORE_KEY, 'tank1990.hiscore');
});

test('pominięty magazyn korzysta z domyślnego i nie wywala gry', () => {
  // W Node nie ma localStorage, więc domyślny magazyn jest pusty.
  assert.equal(loadHiScore(), 0);
  assert.equal(loadHiScore(undefined), 0);
  assert.equal(saveHiScore(undefined, 100), false);
  const storage = createStorage();
  assert.equal(storage.get(), 0);
  assert.equal(storage.set(500), true, 'rekord trzymany w pamięci mimo braku magazynu');
  assert.equal(storage.get(), 500);
});

test('rzucający getter globalThis.localStorage nie wywala gry', () => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const previous = had ? Object.getOwnPropertyDescriptor(globalThis, 'localStorage') : null;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('SecurityError: dostęp zablokowany'); },
  });
  try {
    assert.throws(() => globalThis.localStorage, /SecurityError/, 'getter faktycznie rzuca');
    assert.equal(loadHiScore(), 0);
    assert.equal(saveHiScore(undefined, 100), false);
    assert.equal(createStorage().get(), 0);
  } finally {
    delete globalThis.localStorage;
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
  }
});

test('magazyn rzucający przy samym odczycie właściwości nie wywala gry', () => {
  const hostile = {};
  Object.defineProperty(hostile, 'getItem', {
    get() { throw new Error('SecurityError: dostęp zablokowany'); },
  });
  Object.defineProperty(hostile, 'setItem', {
    get() { throw new Error('SecurityError: dostęp zablokowany'); },
  });
  assert.equal(loadHiScore(hostile), 0);
  assert.equal(saveHiScore(hostile, 100), false);
  assert.equal(createStorage(hostile).get(), 0);
});

test('sam getItem rzucający daje zero, a zapis nadal działa', () => {
  const store = memoryStore();
  const halfBroken = {
    getItem() { throw new Error('SecurityError'); },
    setItem(key, value) { store.setItem(key, value); },
  };
  assert.equal(loadHiScore(halfBroken), 0);
  assert.equal(saveHiScore(halfBroken, 700), true);
  assert.equal(store.data[HISCORE_KEY], '700');
});

test('setItem rzucający QuotaExceededError daje false przy zapisie', () => {
  const full = {
    getItem() { return '900'; },
    setItem() {
      const error = new Error('QuotaExceededError');
      error.name = 'QuotaExceededError';
      throw error;
    },
  };
  assert.equal(loadHiScore(full), 900);
  assert.equal(saveHiScore(full, 1000), false);
  // Rekord w pamięci rośnie mimo nieudanego zapisu na dysk.
  const storage = createStorage(full);
  assert.equal(storage.set(1000), true);
  assert.equal(storage.get(), 1000);
});

test('setItem rzucający SecurityError (tryb prywatny) daje false', () => {
  const privateMode = {
    getItem() { return null; },
    setItem() {
      const error = new Error('SecurityError');
      error.name = 'SecurityError';
      throw error;
    },
  };
  assert.equal(saveHiScore(privateMode, 1), false);
});

test('śmieci w magazynie zawsze dają bezpieczną liczbę całkowitą', () => {
  const cases = [
    [null, 0],
    [undefined, 0],
    ['', 0],
    ['   ', 0],
    ['abc', 0],
    ['NaN', 0],
    ['Infinity', 0],
    ['-Infinity', 0],
    ['1e999', 0],
    ['-5', 0],
    ['-0', 0],
    ['0', 0],
    ['12.5', 0],
    ['1200.0', 1200],
    ['9007199254740993', 0],
    ['12500abc', 0],
    ['{"score":10}', 0],
    ['  12500  ', 12500],
    ['12500', 12500],
    ['1', 1],
  ];
  for (const [raw, expected] of cases) {
    const store = memoryStore(raw === undefined ? {} : { [HISCORE_KEY]: raw });
    const value = loadHiScore(store);
    assert.equal(value, expected, `wartość ${JSON.stringify(raw)}`);
    assert.equal(Number.isSafeInteger(value), true, `wynik dla ${JSON.stringify(raw)} musi być liczbą całkowitą`);
    assert.match(String(value), /^[A-Z0-9\- ]+$/, `wynik dla ${JSON.stringify(raw)} musi dać się narysować czcionką HUD`);
    // Ta sama gwarancja musi obowiązywać po stronie createStorage, bo to ono zasila ekrany.
    assert.match(String(createStorage(store).get()), /^[0-9]+$/, `createStorage dla ${JSON.stringify(raw)} musi dać się narysować`);
  }
});

test('zapisana wartość wraca z magazynu bez zmian', () => {
  const store = memoryStore();
  assert.equal(saveHiScore(store, 31337), true);
  assert.equal(loadHiScore(store), 31337);
  assert.equal(saveHiScore(store, 8), true);
  assert.equal(loadHiScore(store), 8);
});

test('createStorage utrwala rekord w magazynie i odczytuje go po restarcie', () => {
  const store = memoryStore();
  const first = createStorage(store);
  assert.equal(first.set(2400), true);
  assert.equal(store.data[HISCORE_KEY], '2400');
  const second = createStorage(store);
  assert.equal(second.get(), 2400);
  assert.equal(second.set(2400), false, 'równy wynik nie jest nowym rekordem');
});

test('createStorage odrzuca ułamki i nic nie zapisuje', () => {
  const store = memoryStore();
  const storage = createStorage(store);
  assert.equal(storage.set(1500.75), false, 'ułamek nie jest poprawnym rekordem');
  assert.equal(storage.get(), 0);
  assert.equal(HISCORE_KEY in store.data, false, 'nic nie trafiło do magazynu');
});

test('createStorage odrzuca -Infinity i wartości ujemne poniżej rekordu', () => {
  const storage = createStorage(memoryStore({ [HISCORE_KEY]: '100' }));
  assert.equal(storage.set(-Infinity), false);
  assert.equal(storage.set(-50), false);
  assert.equal(storage.get(), 100);
});

// --- Odporność na zatruty magazyn: zepsuta wartość nie może zablokować rekordu ---

test('set odrzuca wszystko, co nie jest bezpieczną liczbą całkowitą dodatnią', () => {
  for (const value of [NaN, Infinity, -Infinity, -1, 0, 0.5, 1500.75, Number.MAX_VALUE, 2 ** 53, '1000', null, undefined, {}]) {
    const store = memoryStore();
    const storage = createStorage(store);
    assert.equal(storage.set(value), false, `wartość ${String(value)}`);
    assert.equal(HISCORE_KEY in store.data, false, `wartość ${String(value)} nie może trafić do magazynu`);
    assert.equal(storage.get(), 0, `wartość ${String(value)} nie może zmienić rekordu`);
  }
});

test('set zapisuje wyższy wynik, a niższego nie utrwala', () => {
  const store = memoryStore();
  const storage = createStorage(store);
  assert.equal(storage.set(1000), true);
  assert.equal(store.data[HISCORE_KEY], '1000');
  assert.equal(storage.set(900), false);
  assert.equal(store.data[HISCORE_KEY], '1000', 'niższy wynik nie nadpisuje magazynu');
  assert.equal(storage.get(), 1000);
});

test('zatruta wartość w magazynie nie blokuje nowego rekordu', () => {
  // Magazyn dzielimy z całą domeną — ktoś mógł wpisać tam śmieci z devtools.
  for (const poison of ['1e30', '1e999', 'NaN', 'Infinity', '-1', '9007199254740993', 'ojej']) {
    const store = memoryStore({ [HISCORE_KEY]: poison });
    const storage = createStorage(store);
    assert.equal(storage.get(), 0, `zatrucie '${poison}' liczy się jak brak rekordu`);
    assert.equal(storage.set(12500), true, `zatrucie '${poison}' nie może blokować zapisu`);
    assert.equal(storage.get(), 12500);
    assert.equal(store.data[HISCORE_KEY], '12500');
    assert.equal(loadHiScore(store), 12500, `rekord po zatruciu '${poison}' jest odczytywalny`);
  }
});

test('zatrucie magazynu w trakcie gry nie blokuje kolejnych rekordów', () => {
  const store = memoryStore();
  const storage = createStorage(store);
  assert.equal(storage.set(1000), true);
  store.data[HISCORE_KEY] = '1e30'; // obcy skrypt psuje magazyn pod nami
  assert.equal(storage.set(2000), true, 'zepsuta wartość liczy się jak zero, więc 2000 wygrywa');
  assert.equal(store.data[HISCORE_KEY], '2000');
  assert.equal(storage.get(), 2000);
});

test('saveHiScore nie utrwala wartości, których nie da się odczytać', () => {
  for (const value of [NaN, Infinity, -1, 0.5, Number.MAX_VALUE, '1000', null, undefined]) {
    const store = memoryStore();
    assert.equal(saveHiScore(store, value), false, `wartość ${String(value)}`);
    assert.equal(HISCORE_KEY in store.data, false, `wartość ${String(value)} nie może trafić do magazynu`);
  }
});

test('każdy rekord z createStorage da się narysować czcionką HUD', () => {
  const store = memoryStore();
  const storage = createStorage(store);
  for (const value of [1, 12500, NaN, Infinity, -5, 0.5, 1e30, Number.MAX_SAFE_INTEGER]) {
    storage.set(value);
    assert.match(String(storage.get()), /^[0-9]+$/, `po set(${String(value)})`);
  }
  assert.equal(storage.get(), Number.MAX_SAFE_INTEGER);
  assert.match(String(loadHiScore(store)), /^[0-9]+$/);
});
