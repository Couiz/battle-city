import { PredictionCore } from '../pkg/tank_core.js';
import { createCodec } from './net/codec.js';
import { createPredictionController } from './net/prediction.js';
import { createMultiplayerSession } from './net/session.js';
import { createNetworkState } from './net/state.js';
import { createTransport } from './net/transport.js';

const CANCELLED = 'ANULOWANO POLACZENIE';

function endpoint(value, base) {
  const url = new URL(value, base);
  url.hash = '';
  if (url.protocol !== 'https:') throw new Error('SERWER MULTIPLAYER WYMAGA HTTPS');
  return url.href;
}

function certificate(config) {
  const value = config?.value;
  const hex = config?.hex;
  if (config?.algorithm !== 'sha-256'
      || !Array.isArray(value) || value.length !== 32
      || !value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
      || typeof hex !== 'string' || !/^[0-9a-f]{64}$/i.test(hex)
      || value.map(byte => byte.toString(16).padStart(2, '0')).join('') !== hex.toLowerCase()
      || typeof config.url !== 'string' || config.url.length === 0) {
    throw new Error('NIEPOPRAWNA KONFIGURACJA CERTYFIKATU SERWERA');
  }
  return { endpoint: endpoint(config.url), certificateHash: Uint8Array.from(value) };
}

/** Czyta konfigurację dopiero przy wejściu do multiplayer. */
export async function loadMultiplayerConfig({ pageHref, loadHash }) {
  const page = new URL(pageHref);
  const explicit = page.searchParams.get('server');
  const hashURL = new URL('dev-cert-hash.json', page);
  if (explicit) {
    const chosen = endpoint(explicit, page);
    try {
      const pinned = certificate(await loadHash(hashURL));
      return pinned.endpoint === chosen
        ? { endpoint: chosen, certificateHash: pinned.certificateHash }
        : { endpoint: chosen };
    } catch {
      // Jawny serwer może używać publicznie zaufanego certyfikatu i nie wymaga
      // lokalnego pliku developerskiego.
      return { endpoint: chosen };
    }
  }
  try {
    return certificate(await loadHash(hashURL));
  } catch (error) {
    if (String(error?.message).includes('KONFIGURACJA CERTYFIKATU')) throw error;
    throw new Error('NIE MOZNA WCZYTAC KONFIGURACJI SERWERA');
  }
}

/** Stabilny obiekt dla maszyny ekranów; właściwa sesja powstaje po connect(). */
export function createLazyMultiplayer({ available, loadConfig, createSession }) {
  const listeners = new Set();
  let generation = 0;
  let session = null;
  let unsubscribe = () => {};
  let connection = null;
  let latest = { kind: 'idle' };

  function publish(status) {
    latest = { ...status };
    for (const listener of listeners) listener({ ...latest });
  }

  function command(method, ...args) {
    if (!session) return Promise.resolve(false);
    return session[method](...args);
  }

  const facade = {
    available: available === true,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    status: () => ({ ...latest }),

    connect() {
      if (!facade.available) return Promise.reject(new Error('MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI'));
      if (connection) return connection;
      if (session) return session.connect();
      const ownGeneration = ++generation;
      const pending = (async () => {
        const config = await loadConfig();
        if (generation !== ownGeneration) throw new Error(CANCELLED);
        const candidate = createSession(config);
        if (generation !== ownGeneration) {
          await candidate.leave();
          throw new Error(CANCELLED);
        }
        session = candidate;
        latest = candidate.status?.() ?? latest;
        unsubscribe = candidate.subscribe(status => {
          if (session === candidate && generation === ownGeneration) publish(status);
        });
        const result = await candidate.connect();
        if (session !== candidate || generation !== ownGeneration) throw new Error(CANCELLED);
        return result;
      })();
      const wrapped = pending.finally(() => {
        if (connection === wrapped) connection = null;
      });
      connection = wrapped;
      return wrapped;
    },

    createRoom(value) { return command('createRoom', value); },
    joinRoom(value) { return command('joinRoom', value); },
    setStage(value) { return command('setStage', value); },
    start() { return command('start'); },
    togglePause() { return command('togglePause'); },
    continueSolo() { return command('continueSolo'); },
    tick(frame, now) { session?.tick(frame, now); },
    view(now) { return session?.view(now) ?? null; },
    advanceRender(now) { session?.advanceRender(now); },
    drainSounds() { return session?.drainSounds() ?? []; },

    async leave() {
      generation += 1;
      const leaving = session;
      session = null;
      unsubscribe();
      unsubscribe = () => {};
      connection = null;
      if (latest.kind !== 'idle') publish({ kind: 'idle' });
      if (leaving) await leaving.leave();
    },
  };
  return facade;
}

export function safeSessionStore(browser) {
  try { return browser.sessionStorage; } catch { return null; }
}

/** Składa prawdziwe zależności przeglądarki, zachowując lazy configuration. */
export function createBrowserMultiplayer({
  pageHref,
  createWebTransport,
  sessionStore,
  loadHash,
  codecFactory = createCodec,
  transportFactory = createTransport,
  predictionFactory = ({ cells, tankId }) => createPredictionController({
    core: new PredictionCore(Uint8Array.from(cells), tankId),
  }),
  stateFactory = createNetworkState,
  sessionFactory = createMultiplayerSession,
}) {
  return createLazyMultiplayer({
    available: typeof createWebTransport === 'function',
    loadConfig: () => loadMultiplayerConfig({ pageHref, loadHash }),
    createSession: config => sessionFactory({
      endpoint: config.endpoint,
      codecFactory,
      transportFactory: ({ codec, url }) => transportFactory({
        codec, url, certificateHash: config.certificateHash, createWebTransport,
      }),
      predictionFactory,
      stateFactory,
      sessionStore,
    }),
  });
}
