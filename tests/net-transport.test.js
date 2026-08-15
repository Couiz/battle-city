import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport } from '../js/net/transport.js';
import { FakeWebTransport } from './helpers/fake-webtransport.mjs';

/** Buduje transport podpięty do świeżej atrapy sesji. */
function setup(codecOverrides = {}) {
  const fake = new FakeWebTransport();
  const codec = fake.codec(codecOverrides);
  const options = [];
  const transport = createTransport({
    url: 'https://localhost:4433',
    certificateHash: new Uint8Array(32),
    createWebTransport: (url, opts) => { options.push([url, opts]); return fake; },
    codec,
  });
  return { fake, codec, transport, options };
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
