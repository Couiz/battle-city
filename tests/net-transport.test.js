import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport } from '../js/net/transport.js';
import { FakeWebTransport } from './helpers/fake-webtransport.mjs';

/**
 * Buduje transport podpięty do atrap sesji. Kolejne wywołania `connect()`
 * dostają kolejne atrapy z `sessions` — tak testujemy reconnect.
 */
function setup(codecOverrides = {}, sessionCount = 1) {
  const sessions = Array.from({ length: sessionCount }, () => new FakeWebTransport());
  const fake = sessions[0];
  const codec = fake.codec(codecOverrides);
  const options = [];
  let next = 0;
  const transport = createTransport({
    url: 'https://localhost:4433',
    certificateHash: new Uint8Array(32),
    createWebTransport: (url, opts) => {
      options.push([url, opts]);
      return sessions[next++];
    },
    codec,
  });
  return { fake, sessions, codec, transport, options };
}

test('connect otwiera dokładnie jeden strumień bi i wysyła Hello', async () => {
  const fake = new FakeWebTransport();
  const codec = fake.codec();
  const transport = createTransport({
    url: 'https://localhost:4433',
    certificateHash: new Uint8Array(32),
    createWebTransport: () => fake,
    codec,
  });
  await transport.connect(null);
  assert.equal(fake.openBiCalls, 1);
  assert.deepEqual(fake.reliableWrites[0], codec.hello(null));
  transport.close();
});

test('connect przekazuje adres i odcisk certyfikatu do konstruktora sesji', async () => {
  const { transport, options } = setup();
  await transport.connect(null);
  const [url, opts] = options[0];
  assert.equal(url, 'https://localhost:4433');
  assert.equal(opts.serverCertificateHashes[0].algorithm, 'sha-256');
  assert.equal(opts.serverCertificateHashes[0].value.length, 32);
  transport.close();
});

test('datagram snapshot i zamknięcie emitują osobne zdarzenia', async () => {
  const fake = new FakeWebTransport();
  const events = [];
  const transport = createTransport({
    url: 'https://localhost:4433',
    certificateHash: new Uint8Array(32),
    createWebTransport: () => fake,
    codec: fake.codec(),
  });
  transport.on('snapshot', (value) => events.push(value));
  transport.on('closed', () => events.push('closed'));
  await transport.connect(null);
  fake.pushDatagram(Uint8Array.of(0x02, 0, 0, 0, 1));
  fake.finish();
  await fake.flush();
  assert.equal(events[0].tick, 1);
  assert.equal(events.at(-1), 'closed');
});

test('ramki ze strumienia niezawodnego lecą jako zdarzenia reliable', async () => {
  const { fake, transport } = setup();
  const messages = [];
  transport.on('reliable', (value) => messages.push(value));
  await transport.connect(null);
  fake.pushReliable(Uint8Array.of(1, 2));
  fake.pushReliable(Uint8Array.of(3));
  await fake.flush();
  assert.deepEqual(messages, [
    { type: 'test', bytes: [1, 2] },
    { type: 'test', bytes: [3] },
  ]);
  transport.close();
});

test('błąd kodeka na strumieniu niezawodnym jest fatalny i przerywa pompę', async () => {
  let calls = 0;
  const { fake, transport } = setup({
    pushReliable: () => {
      calls += 1;
      throw new Error('zatruta ramka');
    },
  });
  const errors = [];
  const messages = [];
  transport.on('error', (value) => errors.push(value));
  transport.on('reliable', (value) => messages.push(value));
  await transport.connect(null);
  fake.pushReliable(Uint8Array.of(9));
  await fake.flush();
  fake.pushReliable(Uint8Array.of(9));
  await fake.flush();
  assert.equal(calls, 1, 'po zatrutej ramce kodek nie jest już wołany');
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /zatruta ramka/);
  assert.deepEqual(messages, []);
  transport.close();
});

test('zniekształcony datagram emituje droppedDatagram, pompa jedzie dalej', async () => {
  const { fake, transport } = setup({
    decodeSnapshot: (bytes) => {
      if (bytes[0] !== 0x02) throw new Error('zły tag migawki');
      return { tick: bytes[4] };
    },
  });
  const dropped = [];
  const snapshots = [];
  const errors = [];
  transport.on('droppedDatagram', (value) => dropped.push(value));
  transport.on('snapshot', (value) => snapshots.push(value));
  transport.on('error', (value) => errors.push(value));
  await transport.connect(null);
  fake.pushDatagram(Uint8Array.of(0xff));
  fake.pushDatagram(Uint8Array.of(0x02, 0, 0, 0, 7));
  await fake.flush();
  assert.equal(dropped.length, 1);
  assert.match(dropped[0].message, /zły tag migawki/);
  assert.deepEqual(snapshots, [{ tick: 7 }]);
  assert.deepEqual(errors, []);
  transport.close();
});

test('sendReliable i sendInput trafiają w odpowiednie kanały', async () => {
  const { fake, transport } = setup();
  await transport.connect(null);
  await transport.sendReliable(Uint8Array.of(0, 1, 0x14));
  await transport.sendInput(Uint8Array.of(0x01, 0, 0, 0, 5));
  assert.deepEqual(fake.reliableWrites.at(-1), Uint8Array.of(0, 1, 0x14));
  assert.deepEqual(fake.datagramWrites, [Uint8Array.of(0x01, 0, 0, 0, 5)]);
  transport.close();
});

test('wysyłka bez połączenia odrzuca obietnicę zamiast rzucać', async () => {
  const { transport } = setup();
  await assert.rejects(() => transport.sendReliable(Uint8Array.of(1)), /nie jest połączony/);
  await assert.rejects(() => transport.sendInput(Uint8Array.of(1)), /nie jest połączony/);
});

test('close zamyka sesję i tłumi zdarzenia closed oraz error', async () => {
  const { fake, transport } = setup();
  const events = [];
  transport.on('closed', () => events.push('closed'));
  transport.on('error', (value) => events.push(value));
  await transport.connect(null);
  transport.close();
  await fake.flush();
  assert.equal(fake.closeCalls.length, 1);
  assert.deepEqual(events, []);
  await assert.rejects(() => transport.sendReliable(Uint8Array.of(1)), /nie jest połączony/);
});

test('on zwraca funkcję odsubskrybowania', async () => {
  const { fake, transport } = setup();
  const messages = [];
  const off = transport.on('reliable', (value) => messages.push(value));
  await transport.connect(null);
  fake.pushReliable(Uint8Array.of(1));
  await fake.flush();
  off();
  fake.pushReliable(Uint8Array.of(2));
  await fake.flush();
  assert.equal(messages.length, 1);
  transport.close();
});

test('reconnect po close nie emituje closed ze starej sesji', async () => {
  const { sessions, transport } = setup({}, 2);
  const events = [];
  transport.on('closed', () => events.push('closed'));
  transport.on('error', (value) => events.push(value));
  await transport.connect(null);
  transport.close();
  await transport.connect(null);
  await sessions[1].flush();
  assert.deepEqual(events, [], 'obietnica closed starej sesji nie może ruszyć świeżej');
  sessions[1].pushReliable(Uint8Array.of(1));
  await sessions[1].flush();
  assert.deepEqual(events, []);
  transport.close();
});

test('drugi connect zamyka poprzednią sesję i ucisza jej pompy', async () => {
  const { sessions, transport } = setup({}, 2);
  const messages = [];
  const events = [];
  transport.on('reliable', (value) => messages.push(value));
  transport.on('closed', () => events.push('closed'));
  transport.on('error', (value) => events.push(value));
  await transport.connect(null);
  // Ramka w locie: dotarła przed reconnectem, pompa odczyta ją już po nim.
  sessions[0].pushReliable(Uint8Array.of(9));
  await transport.connect(null);
  await sessions[0].flush();
  assert.equal(sessions[0].closeCalls.length, 1, 'porzucona sesja musi zostać zamknięta');
  assert.deepEqual(messages, [], 'martwa sesja nie może już nic emitować');
  assert.deepEqual(events, [], 'zamknięcie porzuconej sesji to nie zdarzenie dla konsumenta');
  sessions[1].pushReliable(Uint8Array.of(1));
  await sessions[1].flush();
  assert.deepEqual(messages, [{ type: 'test', bytes: [1] }]);
  transport.close();
});

test('close w trakcie connect daje kontrolowany błąd, nie TypeError', async () => {
  const { fake, transport } = setup();
  let resolveReady;
  fake.ready = new Promise((resolve) => { resolveReady = resolve; });
  const pending = transport.connect(null);
  transport.close();
  resolveReady();
  await assert.rejects(pending, /transport zamknięty w trakcie łączenia/);
  assert.equal(fake.closeCalls.length, 1);
});

test('close trafiający w okno write(hello) też odrzuca connect', async () => {
  const { fake, transport } = setup();
  // Zawieszamy sink kanału niezawodnego, żeby `close()` trafił dokładnie
  // w `await write(hello)` — ostatni await w `connect()`.
  let releaseWrite;
  const gate = new Promise((resolve) => { releaseWrite = resolve; });
  const openBi = fake.createBidirectionalStream.bind(fake);
  fake.createBidirectionalStream = async () => {
    const stream = await openBi();
    return {
      readable: stream.readable,
      writable: new WritableStream({
        write: async (value) => { fake.reliableWrites.push(value); await gate; },
      }),
    };
  };
  const pending = transport.connect(null);
  await fake.flush();
  assert.equal(fake.reliableWrites.length, 1, 'connect ma wisieć na write(hello)');
  transport.close();
  releaseWrite();
  await assert.rejects(pending, /transport zamknięty w trakcie łączenia/);
});

test('wyjątek słuchacza reliable nie ubija pompy ani nie udaje błędu protokołu', async () => {
  const { fake, transport } = setup();
  const seen = [];
  const listenerErrors = [];
  const errors = [];
  transport.on('reliable', () => { throw new Error('bug konsumenta'); });
  transport.on('reliable', (value) => seen.push(value));
  transport.on('listenerError', (value) => listenerErrors.push(value));
  transport.on('error', (value) => errors.push(value));
  await transport.connect(null);
  fake.pushReliable(Uint8Array.of(1));
  await fake.flush();
  fake.pushReliable(Uint8Array.of(2));
  await fake.flush();
  assert.equal(seen.length, 2, 'pompa reliable ma przeżyć wyjątek słuchacza');
  assert.deepEqual(errors, [], 'błąd konsumenta to nie błąd protokołu');
  assert.equal(listenerErrors.length, 2);
  assert.equal(listenerErrors[0].type, 'reliable');
  assert.match(listenerErrors[0].error.message, /bug konsumenta/);
  transport.close();
});

test('wyjątek słuchacza snapshot nie liczy się jako droppedDatagram', async () => {
  const { fake, transport } = setup();
  const dropped = [];
  const listenerErrors = [];
  transport.on('snapshot', () => { throw new Error('bug konsumenta'); });
  transport.on('droppedDatagram', (value) => dropped.push(value));
  transport.on('listenerError', (value) => listenerErrors.push(value));
  await transport.connect(null);
  fake.pushDatagram(Uint8Array.of(0x02, 0, 0, 0, 3));
  await fake.flush();
  assert.deepEqual(dropped, []);
  assert.equal(listenerErrors.length, 1);
  assert.equal(listenerErrors[0].type, 'snapshot');
  transport.close();
});

test('zerwana sesja emituje error zamiast closed', async () => {
  const fake = new FakeWebTransport();
  fake.closed = Promise.reject(new Error('sesja zerwana'));
  const events = [];
  const transport = createTransport({
    url: 'https://localhost:4433',
    certificateHash: null,
    createWebTransport: () => fake,
    codec: fake.codec(),
  });
  transport.on('closed', () => events.push('closed'));
  transport.on('error', (value) => events.push(value.message));
  await transport.connect(null);
  await fake.flush();
  assert.deepEqual(events, ['sesja zerwana']);
  transport.close();
});
