import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport } from '../js/net/transport.js';
import { deferred, FakeWebTransport } from './helpers/fake-webtransport.mjs';

const URL = 'https://localhost:4433';
const HASH = new Uint8Array(32).fill(7);

function fixture(fake, overrides = {}) {
  const constructorCalls = [];
  const transport = createTransport({
    url: URL,
    certificateHash: HASH,
    createWebTransport: (...args) => {
      constructorCalls.push(args);
      return fake;
    },
    codec: fake.codec(),
    connectTimeoutMs: 50,
    writeTimeoutMs: 50,
    ...overrides,
  });
  return { transport, constructorCalls };
}

test('connect otwiera jeden strumień bi, przypina certyfikat i wysyła Hello', async () => {
  const fake = new FakeWebTransport();
  const { transport, constructorCalls } = fixture(fake);

  await transport.connect(null);

  assert.equal(fake.openBiCalls, 1);
  assert.deepEqual(fake.reliableWrites, [Uint8Array.of(0, 2, 0x10, 0)]);
  assert.deepEqual(fake.helloTokens, [null]);
  assert.deepEqual(constructorCalls, [[URL, {
    serverCertificateHashes: [{ algorithm: 'sha-256', value: HASH }],
  }]]);
  transport.close();
});

test('pompy emitują reliable, snapshot, odrzucony datagram i jedno zamknięcie po EOF', async () => {
  const fake = new FakeWebTransport();
  const { transport } = fixture(fake);
  const events = [];
  for (const type of ['reliable', 'snapshot', 'droppedDatagram', 'closed', 'error']) {
    transport.on(type, (value) => events.push({ type, value }));
  }
  await transport.connect(null);

  fake.pushReliable(Uint8Array.of(3, 4));
  fake.pushDatagram(Uint8Array.of(0x02, 0, 0, 0, 9));
  fake.pushDatagram(Uint8Array.of(0xff));
  await fake.flush();
  fake.finish();
  await fake.flush();

  assert.deepEqual(events.map(({ type }) => type), [
    'reliable', 'snapshot', 'droppedDatagram', 'closed',
  ]);
  assert.deepEqual(events[0].value, { type: 'test', bytes: [3, 4] });
  assert.deepEqual(events[1].value, { tick: 9 });
  assert.match(events[2].value.message, /uszkodzony datagram/);
  assert.equal(fake.codecFreeCalls, 1);
});

test('timeout połączenia kończy próbę i ignoruje spóźnione ready', async () => {
  const ready = deferred();
  const fake = new FakeWebTransport({ ready: ready.promise });
  const { transport } = fixture(fake, { connectTimeoutMs: 10 });
  const errors = [];
  transport.on('error', (error) => errors.push(error));

  await assert.rejects(transport.connect(null), /przekroczył 10 ms/);
  ready.resolve();
  await fake.flush();

  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /przekroczył 10 ms/);
  assert.equal(fake.openBiCalls, 0);
  assert.equal(fake.closeCalls, 1);
  assert.equal(fake.codecFreeCalls, 1);
});

test('adapter jest jednorazowy także po ręcznym close', async () => {
  const fake = new FakeWebTransport();
  const { transport, constructorCalls } = fixture(fake);
  await transport.connect(null);

  transport.close();

  await assert.rejects(transport.connect(null), /jednorazowy/);
  assert.equal(constructorCalls.length, 1);
  assert.equal(fake.codecFreeCalls, 1);
});

test('close przed startem initialize nie konstruuje spóźnionej sesji', async () => {
  const fake = new FakeWebTransport();
  const { transport, constructorCalls } = fixture(fake);

  const connection = transport.connect(null);
  transport.close();

  await assert.rejects(connection, /transport został zamknięty/);
  await fake.flush();
  assert.equal(constructorCalls.length, 0);
  assert.equal(fake.closeCalls, 0);
  assert.equal(fake.codecFreeCalls, 1);
});

test('błąd readera emituje jeden terminal i sprząta wszystkie zasoby', async () => {
  const fake = new FakeWebTransport();
  const { transport } = fixture(fake);
  const events = [];
  transport.on('closed', () => events.push('closed'));
  transport.on('error', (error) => events.push(error.message));
  await transport.connect(null);

  fake.failReliable(new Error('awaria reliable'));
  await fake.flush();
  fake.rejectClosed(new Error('spóźnione closed'));
  await fake.flush();

  assert.deepEqual(events, ['awaria reliable']);
  assert.equal(fake.datagramCancels.length, 1);
  assert.equal(fake.reliableAborts.length, 1);
  assert.equal(fake.datagramAborts.length, 1);
  assert.equal(fake.reliableReadable.locked, false);
  assert.equal(fake.datagramReadable.locked, false);
  assert.equal(fake.datagrams.writable.locked, false);
  assert.equal(fake.codecFreeCalls, 1);
});

test('błąd bezczynnego writera emituje terminal i sprząta transport', async () => {
  const fake = new FakeWebTransport();
  const { transport } = fixture(fake);
  const events = [];
  transport.on('error', (error) => events.push(error.message));
  transport.on('closed', () => events.push('closed'));
  await transport.connect(null);

  fake.failReliableWriter(new Error('reset writera reliable'));
  await fake.flush();

  assert.deepEqual(events, ['reset writera reliable']);
  assert.equal(fake.closeCalls, 1);
  assert.equal(fake.codecFreeCalls, 1);
  assert.equal(fake.reliableWritable.locked, false);
  assert.equal(fake.datagrams.writable.locked, false);
});

test('close jest cichy, anuluje readery i ignoruje późniejsze closed', async () => {
  const fake = new FakeWebTransport();
  const { transport } = fixture(fake);
  const events = [];
  transport.on('closed', () => events.push('closed'));
  transport.on('error', () => events.push('error'));
  await transport.connect(null);

  transport.close();
  fake.closedDeferred.resolve();
  await fake.flush();

  assert.deepEqual(events, []);
  assert.equal(fake.reliableCancels.length, 1);
  assert.equal(fake.datagramCancels.length, 1);
  assert.equal(fake.codecFreeCalls, 1);
});

test('close zwalnia lock writera mimo zapisu, który nigdy się nie kończy', async () => {
  const blocked = deferred();
  const fake = new FakeWebTransport({
    onReliableWrite: (_value, index) => index === 1 ? blocked.promise : undefined,
  });
  const { transport } = fixture(fake, { writeTimeoutMs: 60_000 });
  await transport.connect(null);
  const result = transport.sendReliable(Uint8Array.of(1));
  await fake.flush();

  transport.close();
  await fake.flush();

  assert.equal(await result, false);
  assert.equal(fake.reliableWritable.locked, false);
});

test('reliable zachowuje kolejność i czeka na wolny writer', async () => {
  const first = deferred();
  const fake = new FakeWebTransport({
    onReliableWrite: (_value, index) => index === 1 ? first.promise : undefined,
  });
  const { transport } = fixture(fake);
  await transport.connect(null);

  const firstResult = transport.sendReliable(Uint8Array.of(1));
  const secondResult = transport.sendReliable(Uint8Array.of(2));
  await fake.flush();
  assert.deepEqual(fake.reliableWrites.slice(1), [Uint8Array.of(1)]);

  first.resolve();
  assert.deepEqual(await Promise.all([firstResult, secondResult]), [true, true]);
  assert.deepEqual(fake.reliableWrites.slice(1), [Uint8Array.of(1), Uint8Array.of(2)]);
  transport.close();
});

test('siedemnaste oczekujące reliable kończy transport zamiast powiększać kolejkę', async () => {
  const blocked = deferred();
  const fake = new FakeWebTransport({
    onReliableWrite: (_value, index) => index === 1 ? blocked.promise : undefined,
  });
  const { transport } = fixture(fake, { writeTimeoutMs: 1_000 });
  const errors = [];
  transport.on('error', (error) => errors.push(error));
  await transport.connect(null);

  const writes = Array.from({ length: 17 }, (_, index) => (
    transport.sendReliable(Uint8Array.of(index))
  ));
  assert.deepEqual(await Promise.all(writes), Array(17).fill(false));
  blocked.resolve();
  await fake.flush();

  assert.equal(fake.reliableWrites.length, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /kolejka reliable/);
});

test('wolny writer datagramów zachowuje tylko zapis w toku i najnowsze wejście', async () => {
  const first = deferred();
  const fake = new FakeWebTransport({
    onDatagramWrite: (_value, index) => index === 0 ? first.promise : undefined,
  });
  const { transport } = fixture(fake);
  await transport.connect(null);

  const firstResult = transport.sendInput(Uint8Array.of(1));
  const supersededResult = transport.sendInput(Uint8Array.of(2));
  const latestResult = transport.sendInput(Uint8Array.of(3));
  assert.equal(await supersededResult, false);
  assert.deepEqual(fake.datagramWrites, [Uint8Array.of(1)]);

  first.resolve();
  assert.deepEqual(await Promise.all([firstResult, latestResult]), [true, true]);
  assert.deepEqual(fake.datagramWrites, [Uint8Array.of(1), Uint8Array.of(3)]);
  transport.close();
});

test('sto zakończonych datagramów nie zostawia rosnącej listy subskrypcji anulowania', async () => {
  const originalThen = Promise.prototype.then;
  const subscriptions = new WeakMap();
  let maximumSubscriptions = 0;
  Promise.prototype.then = function countedThen(...args) {
    const count = (subscriptions.get(this) ?? 0) + 1;
    subscriptions.set(this, count);
    maximumSubscriptions = Math.max(maximumSubscriptions, count);
    return Reflect.apply(originalThen, this, args);
  };

  const fake = new FakeWebTransport();
  const { transport } = fixture(fake);
  try {
    await transport.connect(null);
    for (let value = 0; value < 100; value += 1) {
      assert.equal(await transport.sendInput(Uint8Array.of(value)), true);
    }
  } finally {
    transport.close();
    Promise.prototype.then = originalThen;
  }

  assert.ok(maximumSubscriptions <= 4, `jeden Promise miał ${maximumSubscriptions} subskrypcji`);
});

test('timeout zapisu kończy transport, rozlicza kolejkę i obsługuje późne odrzucenie', async () => {
  const write = deferred();
  const fake = new FakeWebTransport({
    onReliableWrite: (_value, index) => index === 1 ? write.promise : undefined,
  });
  const { transport } = fixture(fake, { writeTimeoutMs: 10 });
  const errors = [];
  transport.on('error', (error) => errors.push(error));
  await transport.connect(null);

  const first = transport.sendReliable(Uint8Array.of(1));
  const second = transport.sendReliable(Uint8Array.of(2));
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  write.reject(new Error('spóźniona awaria sinka'));
  await fake.flush();

  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /zapis reliable przekroczył 10 ms/);
  assert.equal(fake.codecFreeCalls, 1);
});
