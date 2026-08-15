import { DIR } from './constants.js';

const DIRECTION_KEYS = {
  ArrowUp: DIR.UP, KeyW: DIR.UP,
  ArrowRight: DIR.RIGHT, KeyD: DIR.RIGHT,
  ArrowDown: DIR.DOWN, KeyS: DIR.DOWN,
  ArrowLeft: DIR.LEFT, KeyA: DIR.LEFT,
};

// Alfabet kodu pokoju: te same znaki, którymi serwer koduje kod czteroznakowy.
// Bez 0/O i 1/I, bo na ekranie i w dyktowaniu koledze mylą się nawzajem.
const ROOM_ALPHABET = new Set('ABCDEFGHJKLMNPQRSTUVWXYZ23456789');

// Kod klawisza -> znak kodu pokoju. Bierzemy `code`, nie `key`: układ klawiatury
// gracza nie może zmieniać liter kodu, a Shift nie ma tu nic do rzeczy.
const TEXT_KEYS = Object.fromEntries([
  ...Array.from({ length: 26 }, (_, i) => [`Key${String.fromCharCode(65 + i)}`, String.fromCharCode(65 + i)]),
  ...Array.from({ length: 8 }, (_, i) => [`Digit${i + 2}`, String(i + 2)]),
].filter(([, char]) => ROOM_ALPHABET.has(char)));

// Eksportowane, żeby test mógł sprawdzić, czy maszyna ekranów zna cały słownik
// akcji — nowa pozycja tutaj nie może po cichu ominąć czyszczenia na granicy ekranu.
export const ACTION_KEYS = {
  Enter: 'start',
  Escape: 'back',
  Backspace: 'erase',
  KeyM: 'mute',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  KeyW: 'up',
  KeyS: 'down',
  KeyA: 'left',
  KeyD: 'right',
};

const HANDLED = new Set([
  ...Object.keys(DIRECTION_KEYS), ...Object.keys(ACTION_KEYS),
  ...Object.keys(TEXT_KEYS), 'Space',
]);

export function createInput(target) {
  // Stos wciśniętych kierunków: ostatni element wygrywa, co daje regułę
  // „ostatnio wciśnięty klawisz" przy przeciwnych kierunkach.
  const stack = [];
  const held = new Set();
  const pending = new Set();
  // Kolejka znaków kodu pokoju — czytana raz na krok maszyny ekranów.
  const text = [];

  const input = {
    press(code) {
      // onKeyDown filtruje powtórzenia, więc press zawsze znaczy nowe wciśnięcie.
      const wasHeld = held.has(code);

      if (code in DIRECTION_KEYS) {
        if (wasHeld) {
          const index = stack.indexOf(code);
          if (index !== -1) stack.splice(index, 1);
        }
        stack.push(code);
      }

      held.add(code);

      // Akcje są kolejkowane tylko przy pierwszym wciśnięciu, nie przy powtórzeniach.
      if (!wasHeld) {
        const action = ACTION_KEYS[code];
        if (action) pending.add(action);
        // Znak kodu pokoju dopisujemy tylko przy nowym wciśnięciu — trzymany
        // klawisz ma dać jedną literę, nie cztery takie same.
        if (TEXT_KEYS[code]) text.push(TEXT_KEYS[code]);
        // Strzał celowo poza ACTION_KEYS: to akcja rozgrywki, nie menu —
        // maszyna ekranów nie musi go znać ani czyścić.
        if (code === 'Space') pending.add('shoot');
      }
    },

    release(code) {
      held.delete(code);
      const index = stack.lastIndexOf(code);
      if (index !== -1) stack.splice(index, 1);
    },

    direction() {
      if (!stack.length) return null;
      return DIRECTION_KEYS[stack[stack.length - 1]];
    },

    consumeAction(name) {
      if (!pending.has(name)) return false;
      pending.delete(name);
      return true;
    },

    // Znaki wpisane od poprzedniego odczytu, w kolejności wciśnięć. Maszyna
    // ekranów czyta je w każdym kroku, więc litery sterowania z rozgrywki nie
    // zalegają do następnego wejścia na ekran kodu pokoju.
    consumeText() {
      const out = text.join('');
      text.length = 0;
      return out;
    },

    // Zapomina wszystko, co jest akurat trzymane. Wołane przy utracie focusu
    // i przy odłączeniu — w obu wypadkach keyup już nie dotrze.
    clear() {
      held.clear();
      stack.length = 0;
      pending.clear();
      text.length = 0;
    },

    attach() {
      target.addEventListener('keydown', onKeyDown);
      target.addEventListener('keyup', onKeyUp);
      // Gdy okno traci focus (Alt+Tab, przełączenie karty), przeglądarka nie
      // dostarcza keyup trzymanych klawiszy — czołg jechałby i strzelał dalej
      // po powrocie. `blur` i `visibilitychange` przychodzą z tego samego
      // źródła zdarzeń co klawiatura, więc moduł nadal nie zna DOM-u.
      target.addEventListener('blur', onLostFocus);
      target.addEventListener('visibilitychange', onLostFocus);
    },

    detach() {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onLostFocus);
      target.removeEventListener('visibilitychange', onLostFocus);
      // Klawisz zwolniony podczas odłączenia nigdy nie dostarczy keyup,
      // więc czyszczenie stanu zapobiega utknięciu kierunku po ponownym podłączeniu.
      input.clear();
    },
  };

  function onKeyDown(event) {
    if (!HANDLED.has(event.code)) return;
    event.preventDefault();
    // Auto-repeat zdarzenia keydown nie są nowym wciśnięciem — ignoruj je.
    if (event.repeat) return;
    input.press(event.code);
  }

  // Czyścimy bezwarunkowo, także przy powrocie widoczności: stan trzymanych
  // klawiszy sprzed przerwy nie jest już wiarygodny. Klawisz faktycznie nadal
  // wciśnięty trzeba wcisnąć ponownie — lepsze to niż czołg jadący sam.
  function onLostFocus() {
    input.clear();
  }

  function onKeyUp(event) {
    if (!HANDLED.has(event.code)) return;
    event.preventDefault();
    input.release(event.code);
  }

  return input;
}
