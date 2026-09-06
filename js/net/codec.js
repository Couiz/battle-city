import { NetCodec } from '../../pkg/tank_core.js';

export class ProtocolError extends Error {
  constructor(cause) {
    super(String(cause?.message ?? cause));
    this.name = 'ProtocolError';
  }
}

function fail(message) {
  throw new ProtocolError(message);
}

function integer(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(`${name} musi być liczbą całkowitą od ${min} do ${max}`);
  }
  return value;
}

function sequence(value, name) {
  if (value == null || typeof value === 'string' || typeof value[Symbol.iterator] !== 'function') {
    fail(`${name} musi być tablicą liczb`);
  }
  return [...value];
}

function bytes(value, name, length) {
  const values = sequence(value, name);
  if (length !== undefined && values.length !== length) {
    fail(`${name} musi mieć ${length} bajtów`);
  }
  for (const value of values) integer(value, 0, 255, `${name}: bajt`);
  return Uint8Array.from(values);
}

function roomCode(value) {
  if (typeof value !== 'string' || !/^[\x00-\x7F]{4}$/.test(value)) {
    fail('kod pokoju ma mieć 4 znaki ASCII');
  }
  return value;
}

export function createCodec() {
  const wasm = new NetCodec();
  const call = (operation) => {
    try {
      return operation();
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      throw new ProtocolError(error);
    }
  };

  return {
    get protocolVersion() { return wasm.protocolVersion; },
    hello: (token) => call(() => wasm.hello(token == null ? undefined : bytes(token, 'token', 16))),
    createRoom: (stageIndex) => call(() => wasm.createRoom(integer(stageIndex, 0, 255, 'indeks planszy'))),
    joinRoom: (code) => call(() => wasm.joinRoom(roomCode(code))),
    setStage: (stageIndex) => call(() => wasm.setStage(integer(stageIndex, 0, 255, 'indeks planszy'))),
    start: () => call(() => wasm.start()),
    togglePause: () => call(() => wasm.togglePause()),
    continueSolo: () => call(() => wasm.continueSolo()),
    leave: () => call(() => wasm.leave()),
    ping: (nonce) => call(() => wasm.ping(integer(nonce, 0, 0xFFFFFFFF, 'nonce'))),
    input: (tick, dirs, shoots) => call(() => {
      const directions = sequence(dirs, 'kierunki');
      const shots = sequence(shoots, 'strzały');
      if (directions.length !== 3 || shots.length !== 3) {
        fail('wejście wymaga trzech ramek');
      }
      directions.forEach((dir) => integer(dir, -1, 3, 'kierunek'));
      shots.forEach((shoot) => {
        if (shoot !== false && shoot !== true && shoot !== 0 && shoot !== 1) {
          fail('strzał musi być wartością boolowską albo 0/1');
        }
      });
      return wasm.input(
        integer(tick, 0, 0xFFFFFFFF, 'tick'),
        Int8Array.from(directions),
        Uint8Array.from(shots, Number),
      );
    }),
    pushReliable: (chunk) => call(() => wasm.pushReliable(bytes(chunk, 'fragment reliable'))),
    decodeSnapshot: (value) => call(() => wasm.decodeSnapshot(bytes(value, 'migawka'))),
    free: () => wasm.free(),
  };
}
