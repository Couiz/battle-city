export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export class FakeWebTransport {
  constructor({
    ready = Promise.resolve(),
    onReliableWrite = () => undefined,
    onDatagramWrite = () => undefined,
  } = {}) {
    this.ready = ready;
    this.openBiCalls = 0;
    this.closeCalls = 0;
    this.reliableWrites = [];
    this.datagramWrites = [];
    this.reliableCancels = [];
    this.datagramCancels = [];
    this.reliableAborts = [];
    this.datagramAborts = [];
    this.codecFreeCalls = 0;
    this.helloTokens = [];

    this.closedDeferred = deferred();
    this.closed = this.closedDeferred.promise;
    this.reliableReadable = new ReadableStream({
      start: (controller) => { this.reliable = controller; },
      cancel: (reason) => { this.reliableCancels.push(reason); },
    });
    this.datagramReadable = new ReadableStream({
      start: (controller) => { this.datagram = controller; },
      cancel: (reason) => { this.datagramCancels.push(reason); },
    });
    this.datagrams = {
      readable: this.datagramReadable,
      writable: new WritableStream({
        write: (value) => {
          this.datagramWrites.push(value);
          return onDatagramWrite(value, this.datagramWrites.length - 1);
        },
        abort: (reason) => { this.datagramAborts.push(reason); },
      }),
    };
    this.onReliableWrite = onReliableWrite;
  }

  async createBidirectionalStream() {
    this.openBiCalls += 1;
    this.reliableWritable = new WritableStream({
      start: (controller) => { this.reliableWriter = controller; },
      write: (value) => {
        this.reliableWrites.push(value);
        return this.onReliableWrite(value, this.reliableWrites.length - 1);
      },
      abort: (reason) => { this.reliableAborts.push(reason); },
    });
    return {
      readable: this.reliableReadable,
      writable: this.reliableWritable,
    };
  }

  pushReliable(value) { this.reliable.enqueue(value); }
  pushDatagram(value) { this.datagram.enqueue(value); }
  failReliable(error) { this.reliable.error(error); }
  failDatagram(error) { this.datagram.error(error); }
  failReliableWriter(error) { this.reliableWriter.error(error); }

  finish() {
    this.reliable.close();
    this.datagram.close();
    this.closedDeferred.resolve();
  }

  close() {
    this.closeCalls += 1;
    this.closedDeferred.resolve();
  }

  rejectClosed(error) { this.closedDeferred.reject(error); }

  async flush() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }

  codec() {
    return {
      hello: (token) => {
        this.helloTokens.push(token);
        return Uint8Array.of(0, 2, 0x10, token == null ? 0 : 1);
      },
      pushReliable: (bytes) => [{ type: 'test', bytes: [...bytes] }],
      decodeSnapshot: (bytes) => {
        if (bytes[0] === 0xff) throw new Error('uszkodzony datagram');
        return { tick: bytes[4] };
      },
      free: () => { this.codecFreeCalls += 1; },
    };
  }
}
