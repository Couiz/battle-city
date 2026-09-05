import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIR } from '../js/constants.js';
import { createInput, ACTION_KEYS } from '../js/input.js';
import { SCREEN_ACTIONS } from '../js/screens.js';

// Atrapa źródła zdarzeń — pozwala testować wejście bez DOM.
function fakeTarget() {
  const handlers = {};
  return {
    addEventListener(type, fn) { (handlers[type] ??= []).push(fn); },
    removeEventListener(type, fn) {
      handlers[type] = (handlers[type] ?? []).filter((h) => h !== fn);
    },
    emit(type, event) { for (const fn of [...(handlers[type] ?? [])]) fn(event); },
    count(type) { return (handlers[type] ?? []).length; },
  };
}

test('kierunek odpowiada wciśniętym strzałkom i WSAD', () => {
  const input = createInput(fakeTarget());
  assert.equal(input.direction(), null);
  input.press('ArrowUp');
  assert.equal(input.direction(), DIR.UP);
  input.release('ArrowUp');
  input.press('KeyD');
  assert.equal(input.direction(), DIR.RIGHT);
});

test('przy przeciwnych kierunkach wygrywa ostatnio wciśnięty klawisz', () => {
  const input = createInput(fakeTarget());
  input.press('ArrowLeft');
  input.press('ArrowRight');
  assert.equal(input.direction(), DIR.RIGHT);
  input.press('ArrowLeft');
  assert.equal(input.direction(), DIR.LEFT);
  // Po puszczeniu późniejszego wraca wcześniej trzymany.
  input.release('ArrowLeft');
  assert.equal(input.direction(), DIR.RIGHT);
  input.release('ArrowRight');
  assert.equal(input.direction(), null);
});

test('Space kolejkuje jednorazową akcję shoot', () => {
  const input = createInput(fakeTarget());
  input.press('Space');
  assert.equal(input.consumeAction('shoot'), true);
  // Zdarzenie jest skonsumowane — trzymanie klawisza nie strzela ponownie.
  assert.equal(input.consumeAction('shoot'), false);
  input.release('Space');
  input.press('Space');
  assert.equal(input.consumeAction('shoot'), true, 'nowe wciśnięcie = nowy strzał');
});

test('akcje jednorazowe konsumują się przy odczycie', () => {
  const input = createInput(fakeTarget());
  input.press('Enter');
  assert.equal(input.consumeAction('start'), true);
  assert.equal(input.consumeAction('start'), false);
  input.press('KeyM');
  assert.equal(input.consumeAction('mute'), true);
  assert.equal(input.consumeAction('mute'), false);
});

test('kod pokoju przyjmuje cztery dozwolone znaki i normalizuje litery', () => {
  const input = createInput(fakeTarget());
  for (const code of ['KeyA', 'KeyB', 'Digit2', 'KeyX']) input.press(code);
  assert.equal(input.consumeText(), 'AB2X');
  assert.equal(input.consumeText(), '', 'tekst jest kolejką jednorazową');
});

test('kolejka kodu pokoju nie rośnie ponad cztery znaki między krokami', () => {
  const input = createInput(fakeTarget());
  for (const code of ['KeyA', 'KeyB', 'Digit2', 'KeyX', 'KeyY']) input.press(code);
  assert.equal(input.consumeText(), 'AB2X');
});

test('Backspace i Escape są akcjami jednorazowymi', () => {
  const input = createInput(fakeTarget());
  input.press('Backspace');
  input.press('Escape');
  assert.equal(input.consumeAction('erase'), true);
  assert.equal(input.consumeAction('back'), true);
  assert.equal(input.consumeAction('erase'), false);
  assert.equal(input.consumeAction('back'), false);
});

test('strzałki lewo i prawo wybierają tryb, a A i D zostają sterowaniem', () => {
  const input = createInput(fakeTarget());
  input.press('ArrowLeft');
  input.press('ArrowRight');
  input.press('KeyA');
  input.press('KeyD');
  assert.equal(input.consumeAction('left'), true);
  assert.equal(input.consumeAction('right'), true);
  assert.equal(input.consumeAction('left'), false, 'KeyA nie kolejkuje nawigacji ekranu');
  assert.equal(input.consumeAction('right'), false, 'KeyD nie kolejkuje nawigacji ekranu');
});

test('mylące znaki nie trafiają do kodu pokoju', () => {
  const input = createInput(fakeTarget());
  for (const code of ['Digit0', 'KeyO', 'Digit1', 'KeyI']) input.press(code);
  assert.equal(input.consumeText(), '');
});

test('powtórzone zdarzenie wciśnięcia nie kolejkuje akcji dwukrotnie', () => {
  const input = createInput(fakeTarget());
  input.press('Enter');
  input.press('Enter');
  assert.equal(input.consumeAction('start'), true);
  assert.equal(input.consumeAction('start'), false);
  // ArrowDown jest zarówno kierunkiem jak i akcją — sprawdź, że powtórzenie nie kolejkuje akcji.
  input.press('ArrowDown');
  assert.equal(input.consumeAction('down'), true);
  assert.equal(input.consumeAction('down'), false);
  input.press('ArrowDown');
  assert.equal(input.consumeAction('down'), false);
});

test('attach podłącza zdarzenia klawiatury i blokuje przewijanie strony', () => {
  const target = fakeTarget();
  const input = createInput(target);
  input.attach();
  let prevented = false;
  target.emit('keydown', { code: 'ArrowDown', preventDefault() { prevented = true; } });
  assert.equal(input.direction(), DIR.DOWN);
  assert.equal(prevented, true);
  target.emit('keyup', { code: 'ArrowDown', preventDefault() {} });
  assert.equal(input.direction(), null);
  input.detach();
  target.emit('keydown', { code: 'ArrowUp', preventDefault() {} });
  assert.equal(input.direction(), null);
});

test('powtórka przyciśnięcia kierunku (auto-repeat) nie zmienia aktywnego kierunku', () => {
  const target = fakeTarget();
  const input = createInput(target);
  input.attach();
  // Przeglądarka wysyła keydown ze statusem repeat=true, gdy klawisz jest trzymany.
  target.emit('keydown', { code: 'ArrowLeft', preventDefault() {} });
  target.emit('keydown', { code: 'ArrowUp', preventDefault() {} });
  assert.equal(input.direction(), DIR.UP);
  // Auto-repeat ArrowLeft: event.repeat=true, więc press() nie jest wywoływany.
  target.emit('keydown', { code: 'ArrowLeft', repeat: true, preventDefault() {} });
  assert.equal(input.direction(), DIR.UP);
  // Po puszczeniu Up wraca do Left.
  target.emit('keyup', { code: 'ArrowUp', preventDefault() {} });
  assert.equal(input.direction(), DIR.LEFT);
  input.detach();
});

test('detach czyści stan trzymanych klawiszy, stosu i akcji', () => {
  const target = fakeTarget();
  const input = createInput(target);
  input.attach();
  // Wciśnij ArrowLeft i akcję.
  target.emit('keydown', { code: 'ArrowLeft', preventDefault() {} });
  target.emit('keydown', { code: 'Enter', preventDefault() {} });
  assert.equal(input.direction(), DIR.LEFT);
  assert.equal(input.consumeAction('start'), true);
  // Odłącz bez zwolnienia klawiszy — keyup nigdy nie dotrze.
  input.detach();
  // Stan powinien być czysty.
  assert.equal(input.direction(), null);
  assert.equal(input.consumeAction('start'), false);
  assert.equal(input.consumeText(), '', 'tekst też znika przy odłączeniu');
  // Po ponownym podłączeniu, akcja nie powinna wrócić.
  input.attach();
  assert.equal(input.consumeAction('start'), false);
  assert.equal(input.direction(), null);
});

// Przy utracie focusu przeglądarka nie dostarcza keyup trzymanych klawiszy —
// bez tego czyszczenia czołg jechałby i strzelał sam po powrocie do gry.
test('utrata focusu czyści trzymany kierunek i zakolejkowany strzał', () => {
  const target = fakeTarget();
  const input = createInput(target);
  input.attach();
  target.emit('keydown', { code: 'ArrowLeft', preventDefault() {} });
  // Zakolejkowanego strzału nie sprawdzamy tutaj przez consumeAction — odczyt
  // by go skonsumował i test przestałby mierzyć czyszczenie. Że Space kolejkuje
  // akcję, pilnuje osobny test wyżej.
  target.emit('keydown', { code: 'Space', preventDefault() {} });
  assert.equal(input.direction(), DIR.LEFT);

  target.emit('blur', {});
  assert.equal(input.direction(), null, 'kierunek nie zostaje wciśnięty');
  assert.equal(input.consumeAction('shoot'), false, 'zaległy strzał znika razem z resztą stanu');

  // Wejście działa dalej normalnie — nasłuchy klawiatury zostały podłączone.
  target.emit('keydown', { code: 'ArrowRight', preventDefault() {} });
  assert.equal(input.direction(), DIR.RIGHT);
  target.emit('keyup', { code: 'ArrowRight', preventDefault() {} });
  assert.equal(input.direction(), null);
  input.detach();
});

test('ukrycie karty czyści stan tak samo jak utrata focusu', () => {
  const target = fakeTarget();
  const input = createInput(target);
  input.attach();
  target.emit('keydown', { code: 'ArrowUp', preventDefault() {} });
  target.emit('keydown', { code: 'Enter', preventDefault() {} });
  target.emit('visibilitychange', {});
  assert.equal(input.direction(), null);
  assert.equal(input.consumeAction('start'), false, 'zaległa akcja też znika');
  input.detach();
});

test('attach i detach podpinają i odpinają nasłuch utraty focusu symetrycznie', () => {
  const target = fakeTarget();
  const input = createInput(target);
  assert.equal(target.count('blur'), 0);
  assert.equal(target.count('visibilitychange'), 0);
  input.attach();
  assert.equal(target.count('blur'), 1);
  assert.equal(target.count('visibilitychange'), 1);
  input.detach();
  assert.equal(target.count('blur'), 0, 'detach odpina blur');
  assert.equal(target.count('visibilitychange'), 0, 'detach odpina visibilitychange');
  // Po odłączeniu zdarzenie nie ma już do czego dotrzeć — i nic nie wybucha.
  target.emit('blur', {});
  assert.equal(input.direction(), null);
});

// Maszyna ekranów czyści zaległe akcje jednorazowe na granicy ekranu, ale robi
// to po własnej liście. Gdyby ktoś dopisał tu nową akcję, wymknęłaby się
// czyszczeniu i przeciekała między ekranami — bez ani jednego czerwonego testu.
// Test jest po stronie wejścia, bo tests/screens.test.js pilnuje, żeby maszyna
// ekranów nie wiedziała nic o module wejścia.
test('maszyna ekranów zna cały słownik akcji poza globalnym mute', () => {
  const vocabulary = new Set(Object.values(ACTION_KEYS));
  assert.deepEqual(
    [...vocabulary].sort(),
    [...new Set([...SCREEN_ACTIONS, 'mute'])].sort(),
    'nowa akcja musi trafić do SCREEN_ACTIONS albo zostać świadomie zwolniona jak mute',
  );
  assert.ok(!SCREEN_ACTIONS.includes('mute'),
    'mute jest globalne — zmiana ekranu nie może go kasować');
  for (const action of SCREEN_ACTIONS) {
    assert.ok(vocabulary.has(action), `SCREEN_ACTIONS wymienia nieistniejącą akcję ${action}`);
  }
});

test('kolejka edycji zachowuje kolejność i skończony limit przy szybkich zdarzeniach', () => {
  const input = createInput(fakeTarget());
  for (let i = 0; i < 1000; i++) {
    for (const code of ['KeyA', 'Backspace']) { input.press(code); input.release(code); }
  }
  assert.equal(typeof input.consumeTextEdits, 'function');
  const edits = input.consumeTextEdits();
  assert.ok(edits.length > 0 && edits.length <= 32);
  assert.deepEqual(edits.slice(0, 4), ['A', 'Backspace', 'A', 'Backspace']);
  assert.deepEqual(input.consumeTextEdits(), []);
  input.press('KeyB'); input.clear();
  assert.deepEqual(input.consumeTextEdits(), []);
});
