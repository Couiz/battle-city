import { DIR } from './constants.js';

const DIRECTION_KEYS = {
  ArrowUp: DIR.UP, KeyW: DIR.UP,
  ArrowRight: DIR.RIGHT, KeyD: DIR.RIGHT,
  ArrowDown: DIR.DOWN, KeyS: DIR.DOWN,
  ArrowLeft: DIR.LEFT, KeyA: DIR.LEFT,
};

const ACTION_KEYS = {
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
      // Dla klawiszy kierunków: wdrożyć regułę „ostatnio wciśnięty wygrywa"
      if (code in DIRECTION_KEYS) {
        // Jeśli klawisz jest już trzymany, przenieść go na koniec stosu
        if (held.has(code)) {
          const index = stack.indexOf(code);
          if (index !== -1) stack.splice(index, 1);
        } else {
          held.add(code);
        }
        stack.push(code);
      } else {
        // Dla pozostałych klawiszy: ignorować powtórzone wciśnięcia
        if (held.has(code)) return;
        held.add(code);
      }
      const action = ACTION_KEYS[code];
      if (action) pending.add(action);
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
    },
  };

  function onKeyDown(event) {
    if (!HANDLED.has(event.code)) return;
    event.preventDefault();
    input.press(event.code);
  }

  function onKeyUp(event) {
    if (!HANDLED.has(event.code)) return;
    event.preventDefault();
    input.release(event.code);
  }

  return input;
}
