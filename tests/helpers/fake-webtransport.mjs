// Atrapa sesji WebTransport oparta o prawdziwe strumienie z Node — transport
// widzi dokładnie ten sam kształt API co w przeglądarce, bez przeglądarki.
export class FakeWebTransport {
  constructor() {
    this.ready = Promise.resolve();
    this.openBiCalls = 0;
    this.reliableWrites = [];
    this.datagramWrites = [];
    this.closeCalls = [];
    this.finished = false;
    this.closed = new Promise((resolve) => { this.resolveClosed = resolve; });
    this.reliableReadable = new ReadableStream({
      start: (controller) => { this.reliable = controller; },
    });
    this.datagramReadable = new ReadableStream({
      start: (controller) => { this.datagram = controller; },
    });
    this.datagrams = {
      readable: this.datagramReadable,
      writable: new WritableStream({ write: (value) => { this.datagramWrites.push(value); } }),
    };
  }

  async createBidirectionalStream() {
    this.openBiCalls += 1;
    return {
      readable: this.reliableReadable,
      writable: new WritableStream({ write: (value) => { this.reliableWrites.push(value); } }),
    };
  }

  pushReliable(value) { this.reliable.enqueue(value); }

  pushDatagram(value) { this.datagram.enqueue(value); }

  /** Zamyka oba strumienie i sesję; wielokrotne wywołanie jest bezpieczne. */
  finish() {
    if (this.finished) return;
    this.finished = true;
    this.reliable.close();
    this.datagram.close();
    this.resolveClosed();
  }

  close(info) {
    this.closeCalls.push(info);
    this.finish();
  }

  /** Przepuszcza zaległe mikrozadania strumieni, żeby pompy zdążyły zareagować. */
  async flush() {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  }

  /** Kodek-atrapa: `overrides` pozwala wstrzyknąć zachowanie błędne. */
  codec(overrides = {}) {
    return {
      hello: () => Uint8Array.of(0, 2, 0x10, 1),
      pushReliable: (bytes) => [{ type: 'test', bytes: [...bytes] }],
      decodeSnapshot: (bytes) => ({ tick: bytes[4] }),
      ...overrides,
    };
  }
}
