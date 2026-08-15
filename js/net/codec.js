// Cienki adapter kodeka protokołu. Cała robota bitowa siedzi w Ruście —
// tutaj tylko zamiana wyjątków WASM na jeden typ błędu domenowego.
import { NetCodec } from '../../pkg/tank_core.js';

export class ProtocolError extends Error {
  constructor(cause) {
    super(String(cause?.message ?? cause));
    this.name = 'ProtocolError';
  }
}

export function createCodec() {
  const wasm = new NetCodec();
  const call = (fn) => {
    try {
      return fn();
    } catch (error) {
      throw new ProtocolError(error);
    }
  };
  return {
    get protocolVersion() { return wasm.protocolVersion; },
    hello: (token) => call(() => wasm.hello(token)),
    createRoom: (stage) => call(() => wasm.createRoom(stage)),
    joinRoom: (code) => call(() => wasm.joinRoom(code)),
    setStage: (stage) => call(() => wasm.setStage(stage)),
    start: () => wasm.start(),
    togglePause: () => wasm.togglePause(),
    continueSolo: () => wasm.continueSolo(),
    leave: () => wasm.leave(),
    input: (tick, dirs, shoots) => call(() => wasm.input(
      tick,
      Int8Array.from(dirs),
      Uint8Array.from(shoots),
    )),
    pushReliable: (chunk) => call(() => wasm.pushReliable(chunk)),
    decodeSnapshot: (bytes) => call(() => wasm.decodeSnapshot(bytes)),
    free: () => wasm.free(),
  };
}
