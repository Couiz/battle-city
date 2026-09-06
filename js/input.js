import { DIR } from './constants.js';

const DIRECTION_KEYS = {
  ArrowUp: DIR.UP, KeyW: DIR.UP,
  ArrowRight: DIR.RIGHT, KeyD: DIR.RIGHT,
  ArrowDown: DIR.DOWN, KeyS: DIR.DOWN,
  ArrowLeft: DIR.LEFT, KeyA: DIR.LEFT,
};

const ROOM_ALPHABET = new Set('ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
const TEXT_KEYS = Object.fromEntries([
  ...Array.from({ length: 26 }, (_, index) => {
    const char = String.fromCharCode(65 + index);
    return [`Key${char}`, char];
  }),
  ...Array.from({ length: 8 }, (_, index) => [`Digit${index + 2}`, String(index + 2)]),
].filter(([, char]) => ROOM_ALPHABET.has(char)));
const TEXT_LIMIT = 4;
const EDIT_LIMIT = 32;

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
};

const HANDLED = new Set([
  ...Object.keys(DIRECTION_KEYS), ...Object.keys(ACTION_KEYS), ...Object.keys(TEXT_KEYS), 'Space',
]);

export function createInput(target) {
  // Stos wciśniętych kierunków: ostatni element wygrywa, co daje regułę
  // „ostatnio wciśnięty klawisz" przy przeciwnych kierunkach.
  const stack = [];
  const held = new Set();
  const pending = new Set();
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
        const edit = code === 'Backspace' ? code : TEXT_KEYS[code];
        if (edit && text.length < EDIT_LIMIT) text.push(edit);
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

    consumeText() {
      const value = text.filter(edit => edit !== 'Backspace').slice(0, TEXT_LIMIT).join('');
      text.length = 0;
      return value;
    },

    consumeTextEdits() { return text.splice(0); },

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
