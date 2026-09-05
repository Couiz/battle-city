export const CONNECT_TIMEOUT_MS = 10_000;
export const WRITE_TIMEOUT_MS = 2_000;
export const RELIABLE_QUEUE_LIMIT = 16;

function timeoutError(operation, timeoutMs) {
  return new Error(`${operation} przekroczył ${timeoutMs} ms`);
}

function createCancellation() {
  let cancelled = false;
  let reason;
  const listeners = new Set();
  return {
    cancel(error) {
      if (cancelled) return;
      cancelled = true;
      reason = error;
      for (const listener of listeners) listener(reason);
      listeners.clear();
    },
    subscribe(listener) {
      if (cancelled) {
        listener(reason);
        return () => {};
      }
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function withTimeout(operation, timeoutMs, label, cancellation) {
  let timer;
  let unsubscribe = () => {};
  const work = Promise.resolve().then(operation);
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(timeoutError(label, timeoutMs)), timeoutMs);
  });
  const cancelled = cancellation && new Promise((_, reject) => {
    unsubscribe = cancellation.subscribe(reject);
  });
  return Promise.race(cancelled ? [work, timeout, cancelled] : [work, timeout])
    .finally(() => {
      clearTimeout(timer);
      unsubscribe();
    });
}

export function createTransport({
  url,
  certificateHash,
  createWebTransport,
  codec,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
  writeTimeoutMs = WRITE_TIMEOUT_MS,
}) {
  const listeners = new Map();
  let state = 'idle';
  let session;
  let reliableReader;
  let datagramReader;
  let reliableWriter;
  let datagramWriter;
  let codecFreed = false;
  let terminalError;
  const cancellation = createCancellation();

  const reliableQueue = [];
  let activeReliable;
  let drainingReliable = false;
  let activeDatagram;
  let pendingDatagram;
  let drainingDatagrams = false;

  const emit = (type, value) => {
    for (const listener of listeners.get(type) ?? []) listener(value);
  };

  const releaseReader = (reader) => {
    if (!reader) return;
    let cancellation;
    try { cancellation = reader.cancel(terminalError); } catch { /* reader mógł już się zakończyć */ }
    void Promise.resolve(cancellation).catch(() => undefined);
    try { reader.releaseLock(); } catch { /* reader może już nie mieć blokady */ }
  };

  const releaseWriter = (writer) => {
    if (!writer) return;
    let abort;
    try { abort = writer.abort(terminalError); } catch { /* writer mógł już się zakończyć */ }
    void Promise.resolve(abort).catch(() => undefined);
    try { writer.releaseLock(); } catch { /* writer może już nie mieć blokady */ }
  };

  const settleWrites = () => {
    activeReliable?.resolve(false);
    activeReliable = undefined;
    for (const entry of reliableQueue.splice(0)) entry.resolve(false);
    activeDatagram?.resolve(false);
    activeDatagram = undefined;
    pendingDatagram?.resolve(false);
    pendingDatagram = undefined;
  };

  function terminate(type, error) {
    if (state === 'terminal') return;
    state = 'terminal';
    terminalError = error ?? new Error('transport został zamknięty');
    cancellation.cancel(terminalError);
    settleWrites();

    releaseReader(reliableReader);
    releaseReader(datagramReader);
    releaseWriter(reliableWriter);
    releaseWriter(datagramWriter);
    reliableReader = undefined;
    datagramReader = undefined;
    reliableWriter = undefined;
    datagramWriter = undefined;

    if (!codecFreed) {
      codecFreed = true;
      try { codec.free(); } catch { /* cleanup nie może utworzyć drugiego terminala */ }
    }
    try { session?.close({ closeCode: 0, reason: 'client leave' }); } catch { /* sesja mogła już zniknąć */ }
    session = undefined;

    if (type === 'error') emit('error', terminalError);
    if (type === 'closed') emit('closed');
  }

  const guard = (expectedState) => {
    if (state !== expectedState) throw terminalError ?? new Error('transport został zamknięty');
  };

  async function pumpReliable() {
    try {
      while (state === 'connecting' || state === 'active') {
        const { value, done } = await reliableReader.read();
        if (state === 'terminal') return;
        if (done) {
          terminate('closed');
          return;
        }
        for (const message of codec.pushReliable(value)) {
          if (state === 'terminal') return;
          emit('reliable', message);
        }
      }
    } catch (error) {
      if (state !== 'terminal') terminate('error', error);
    }
  }

  async function pumpDatagrams() {
    try {
      while (state === 'connecting' || state === 'active') {
        const { value, done } = await datagramReader.read();
        if (state === 'terminal') return;
        if (done) {
          terminate('closed');
          return;
        }
        try {
          const snapshot = codec.decodeSnapshot(value);
          if (state !== 'terminal') emit('snapshot', snapshot);
        } catch (error) {
          if (state !== 'terminal') emit('droppedDatagram', error);
        }
      }
    } catch (error) {
      if (state !== 'terminal') terminate('error', error);
    }
  }

  async function drainReliable() {
    if (drainingReliable) return;
    drainingReliable = true;
    try {
      while (state === 'active' && reliableQueue.length > 0) {
        activeReliable = reliableQueue.shift();
        try {
          await withTimeout(
            () => reliableWriter.write(activeReliable.bytes),
            writeTimeoutMs,
            'zapis reliable',
            cancellation,
          );
          if (state === 'active') activeReliable.resolve(true);
        } catch (error) {
          if (state !== 'terminal') terminate('error', error);
        } finally {
          activeReliable = undefined;
        }
      }
    } finally {
      drainingReliable = false;
    }
  }

  async function drainDatagrams() {
    if (drainingDatagrams) return;
    drainingDatagrams = true;
    try {
      while (state === 'active' && pendingDatagram) {
        activeDatagram = pendingDatagram;
        pendingDatagram = undefined;
        try {
          await withTimeout(
            () => datagramWriter.write(activeDatagram.bytes),
            writeTimeoutMs,
            'zapis datagramu',
            cancellation,
          );
          if (state === 'active') activeDatagram.resolve(true);
        } catch (error) {
          if (state !== 'terminal') terminate('error', error);
        } finally {
          activeDatagram = undefined;
        }
      }
    } finally {
      drainingDatagrams = false;
    }
  }

  async function initialize(token) {
    guard('connecting');
    const options = certificateHash ? {
      serverCertificateHashes: [{ algorithm: 'sha-256', value: certificateHash }],
    } : undefined;
    session = createWebTransport(url, options);

    Promise.resolve(session.closed).then(
      () => { if (state !== 'terminal') terminate('closed'); },
      (error) => { if (state !== 'terminal') terminate('error', error); },
    );

    await session.ready;
    guard('connecting');
    const stream = await session.createBidirectionalStream();
    guard('connecting');

    reliableReader = stream.readable.getReader();
    datagramReader = session.datagrams.readable.getReader();
    reliableWriter = stream.writable.getWriter();
    datagramWriter = session.datagrams.writable.getWriter();
    void reliableWriter.closed.catch((error) => {
      if (state !== 'terminal') terminate('error', error);
    });
    void datagramWriter.closed.catch((error) => {
      if (state !== 'terminal') terminate('error', error);
    });
    void pumpReliable();
    void pumpDatagrams();

    await withTimeout(
      () => reliableWriter.write(codec.hello(token)),
      writeTimeoutMs,
      'zapis Hello',
      cancellation,
    );
    guard('connecting');
  }

  return {
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },

    async connect(token) {
      if (state !== 'idle') throw new Error('transport jest jednorazowy');
      state = 'connecting';
      const connection = withTimeout(
        () => initialize(token),
        connectTimeoutMs,
        'połączenie WebTransport',
        cancellation,
      );
      try {
        await connection;
        guard('connecting');
        state = 'active';
      } catch (error) {
        if (state !== 'terminal') terminate('error', error);
        throw error;
      }
    },

    sendReliable(bytes) {
      if (state !== 'active') return Promise.resolve(false);
      const queued = reliableQueue.length + (activeReliable ? 1 : 0);
      if (queued >= RELIABLE_QUEUE_LIMIT) {
        terminate('error', new Error(`kolejka reliable przekroczyła ${RELIABLE_QUEUE_LIMIT} zapisów`));
        return Promise.resolve(false);
      }
      const result = new Promise((resolve) => reliableQueue.push({ bytes, resolve }));
      void drainReliable();
      return result;
    },

    sendInput(bytes) {
      if (state !== 'active') return Promise.resolve(false);
      pendingDatagram?.resolve(false);
      const result = new Promise((resolve) => { pendingDatagram = { bytes, resolve }; });
      void drainDatagrams();
      return result;
    },

    close() {
      terminate(null);
    },
  };
}
