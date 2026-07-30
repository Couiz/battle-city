import { DIR } from './constants.js';

const DIRECTION_KEYS = {
  ArrowUp: DIR.UP, KeyW: DIR.UP,
  ArrowRight: DIR.RIGHT, KeyD: DIR.RIGHT,
  ArrowDown: DIR.DOWN, KeyS: DIR.DOWN,
  ArrowLeft: DIR.LEFT, KeyA: DIR.LEFT,
};

// Eksportowane, żeby test mógł sprawdzić, czy maszyna ekranów zna cały słownik
// akcji — nowa pozycja tutaj nie może po cichu ominąć czyszczenia na granicy ekranu.
export const ACTION_KEYS = {
  Enter: 'start',
  KeyM: 'mute',
  ArrowUp: 'up',
  ArrowDown: 'down',
  KeyW: 'up',
  KeyS: 'down',
};

const HANDLED = new Set([...Object.keys(DIRECTION_KEYS), ...Object.keys(ACTION_KEYS), 'Space']);

export function createInput(target) {
  // Stos wciśniętych kierunków: ostatni element wygrywa, co daje regułę
  // „ostatnio wciśnięty klawisz" przy przeciwnych kierunkach.
  const stack = [];
  const held = new Set();
  const pending = new Set();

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

    isShooting() {
      return held.has('Space');
    },

    consumeAction(name) {
      if (!pending.has(name)) return false;
      pending.delete(name);
      return true;
    },

    attach() {
      target.addEventListener('keydown', onKeyDown);
      target.addEventListener('keyup', onKeyUp);
    },

    detach() {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      // Klawisz zwolniony podczas odłączenia nigdy nie dostarczy keyup,
      // więc czyszczenie stanu zapobiega utknięciu kierunku po ponownym podłączeniu.
      held.clear();
      stack.length = 0;
      pending.clear();
    },
  };

  function onKeyDown(event) {
    if (!HANDLED.has(event.code)) return;
    event.preventDefault();
    // Auto-repeat zdarzenia keydown nie są nowym wciśnięciem — ignoruj je.
    if (event.repeat) return;
    input.press(event.code);
  }

  function onKeyUp(event) {
    if (!HANDLED.has(event.code)) return;
    event.preventDefault();
    input.release(event.code);
  }

  return input;
}
