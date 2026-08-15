// Fasada sesji multiplayer — jedyne publiczne wejście do netcode. Spina
// transport, kodek, kontroler predykcji i model stanu; tłumaczy błędy serwera
// na polskie copy, pilnuje tokenu w sessionStorage i wraca do swojego slotu
// do 60 sekund po zerwaniu połączenia. Wszystkie zależności są wstrzykiwane,
// więc całość testuje się bez WASM i bez WebTransportu.
import { TICK_MS } from '../constants.js';

/** Klucz tokenu rejoin — wyłącznie sessionStorage, nigdy localStorage. */
export const TOKEN_KEY = 'tank1990.multiplayer.token';

/**
 * Zapas wyprzedzenia ponad sam obrót po sieci. Trzy ticki mieszczą jitter
 * dostarczenia i granulację zaokrąglenia, a i tak zostawiają połowę
 * ośmiotickowego okna serwera na zapas z drugiej strony.
 */
export const INPUT_LEAD_MARGIN_TICKS = 3;

/**
 * Górny zacisk wyprzedzenia. Dwadzieścia ticków pokrywa RTT do mniej więcej
 * 340 ms; przy wyższym opóźnieniu wejścia znów zaczynają się spóźniać, ale
 * co-op w takiej sieci i tak nie nadaje się do grania.
 */
export const MAX_INPUT_LEAD_TICKS = 20;

/**
 * O ile ticków wyprzedzać ostatnią migawkę przy danym RTT.
 *
 * Pokój bierze ramkę na tick `T` w chwili, gdy zaczyna go wykonywać, i
 * przyjmuje wyłącznie ticki z okna `[T, T + 8]` — spóźnione odrzuca CICHO, bez
 * jednego bajtu odpowiedzi. Licznik odbijamy od migawki, która jest w locie pół
 * obrotu, a wysłane wejście leci kolejne pół, więc wyprzedzenie musi pokryć
 * PEŁNY obrót. Stała czwórka pokrywała go tylko do RTT około 67 ms; przy 150 ms
 * wszystkie ramki (razem z redundancją) lądowały pięć ticków po czasie, czyli
 * gracz tracił sterowanie bez żadnego komunikatu.
 */
export function leadTicksForRtt(rttMs) {
  const rtt = Number.isFinite(rttMs) && rttMs > 0 ? rttMs : 0;
  const ticks = Math.round(rtt / TICK_MS) + INPUT_LEAD_MARGIN_TICKS;
  return Math.min(MAX_INPUT_LEAD_TICKS, Math.max(INPUT_LEAD_MARGIN_TICKS, ticks));
}

/** Ile czasu serwer trzyma slot — po tym oknie reconnect nie ma sensu. */
export const RECONNECT_WINDOW_MS = 60_000;

/** Odstępy kolejnych prób reconnectu; ostatni obowiązuje aż do deadline'u. */
export const BACKOFF_MS = [250, 500, 1000, 2000];

/** Ile ostatnich ramek wejścia wysyłamy w każdym datagramie. */
const INPUT_REDUNDANCY = 3;

export const ERROR_TEXT = {
  1: 'POKOJ NIE ISTNIEJE',
  2: 'POKOJ JEST PELNY',
  3: 'ZAKTUALIZUJ GRE ODSWIEZ STRONE',
  4: 'NIEPOPRAWNE ZADANIE',
  5: 'TYLKO ZALOZYCIEL MOZE TO ZROBIC',
  6: 'POKOJ ZOSTAL ZAMKNIETY',
  7: 'GRA JUZ TRWA',
};

const CONNECTION_LOST_TEXT = 'UTRACONO POLACZENIE Z SERWEREM';
const CONNECT_FAILED_TEXT = 'NIE UDALO SIE POLACZYC Z SERWEREM';

/** Token z magazynu; uszkodzony zapis to brak tokenu, nie wyjątek. */
function readToken(store) {
  try {
    const raw = store.getItem(TOKEN_KEY);
    if (!raw) return null;
    const bytes = JSON.parse(raw);
    if (!Array.isArray(bytes)) return null;
    return Uint8Array.from(bytes);
  } catch {
    return null;
  }
}

export function createMultiplayerSession({
  transportFactory,
  codec,
  predictionFactory,
  stateFactory,
  sessionStore,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = () => performance.now(),
  log = (...args) => console.error(...args),
}) {
  let transport = null;
  let state = null;
  let prediction = null;
  let status = { kind: 'idle' };
  let slot = null;
  let token = null;
  let inputTick = 0;
  let lastSnapshotTick = 0;
  let inputLeadTicks = INPUT_LEAD_MARGIN_TICKS;
  let helloSentAtMs = null;
  let inputHistory = [];
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let deadlineTimer = null;
  const listeners = new Set();

  const publish = (next) => {
    status = next;
    for (const listener of [...listeners]) {
      try {
        listener(status);
      } catch (error) {
        // Bug słuchacza UI nie może zatrzymać publikacji dla pozostałych.
        log('wyjątek słuchacza statusu sesji', error);
      }
    }
  };

  /** Kasuje oba timery reconnectu — wołane przy sukcesie, leave i connect. */
  function stopReconnect() {
    if (reconnectTimer !== null) clearTimer(reconnectTimer);
    if (deadlineTimer !== null) clearTimer(deadlineTimer);
    reconnectTimer = null;
    deadlineTimer = null;
  }

  /** Deadline minął, a gra nie wróciła — koniec prób, komunikat dla gracza. */
  function abandonReconnect() {
    deadlineTimer = null;
    if (status.kind !== 'reconnecting') return;
    stopReconnect();
    transport.close();
    publish({ kind: 'error', message: CONNECTION_LOST_TEXT });
  }

  function scheduleAttempt() {
    if (reconnectTimer !== null) return;
    const delay = BACKOFF_MS[Math.min(reconnectAttempt, BACKOFF_MS.length - 1)];
    reconnectAttempt += 1;
    reconnectTimer = setTimer(() => {
      reconnectTimer = null;
      void attemptReconnect();
    }, delay);
  }

  async function attemptReconnect() {
    if (status.kind !== 'reconnecting') return;
    try {
      // Kolejne `connect()` samo domyka poprzednią epokę transportu.
      await transport.connect(token);
      // Każdy reconnect to nowy handshake, czyli świeży pomiar RTT: sieć po
      // zerwaniu bywa zupełnie inna niż ta sprzed minuty.
      helloSentAtMs = now();
      // Sukces transportu to jeszcze nie powrót do gry — na to czeka handler
      // `full`; jeśli serwer nas nie wpuści, deadline i tak zamknie sprawę.
    } catch {
      // Obejmuje też jawne odrzucenie „transport zamknięty w trakcie
      // łączenia” po leave() — wtedy status nie jest już `reconnecting`.
      if (status.kind === 'reconnecting') scheduleAttempt();
    }
  }

  /** Zerwane połączenie: z tokenem walczymy o slot, bez tokenu to koniec. */
  function handleConnectionLoss() {
    if (status.kind === 'idle' || status.kind === 'error' || status.kind === 'gameover') return;
    if (status.kind === 'reconnecting') {
      // Udana próba padła przed `full` — kontynuujemy w ramach tego samego
      // deadline'u, backoff rośnie dalej.
      scheduleAttempt();
      return;
    }
    if (!token) {
      publish({ kind: 'error', message: CONNECTION_LOST_TEXT });
      return;
    }
    reconnectAttempt = 0;
    deadlineTimer = setTimer(abandonReconnect, RECONNECT_WINDOW_MS);
    publish({ kind: 'reconnecting' });
    scheduleAttempt();
  }

  function onSnapshot(snapshot) {
    // Jedyne źródło prawdy o ticku serwera — `sendInput` dociąga do niego
    // własny licznik. Spóźnione datagramy nie cofają zegara.
    if (snapshot.tick > lastSnapshotTick) lastSnapshotTick = snapshot.tick;
    state?.applySnapshot(snapshot, now());
  }

  function onReliable(message) {
    switch (message.type) {
      case 'welcome':
        // Jedyny darmowy pomiar RTT w tym protokole: Hello poszło w chwili, gdy
        // `transport.connect()` się rozwiązał, a Welcome jest pierwszą
        // odpowiedzią serwera. Wejść nikt nie potwierdza, więc adaptacja w
        // trakcie gry wymagałaby zmiany protokołu.
        if (helloSentAtMs !== null) {
          inputLeadTicks = leadTicksForRtt(now() - helloSentAtMs);
          helloSentAtMs = null;
        }
        if (message.version !== codec.protocolVersion) {
          // Token starego protokołu jest bezużyteczny: rejoin skończyłby się
          // kolejnym VersionMismatch, a gracz i tak musi odświeżyć stronę.
          token = null;
          sessionStore.removeItem(TOKEN_KEY);
          publish({ kind: 'error', message: ERROR_TEXT[3] });
          break;
        }
        token = message.token;
        slot = message.slot;
        sessionStore.setItem(TOKEN_KEY, JSON.stringify([...message.token]));
        break;
      case 'room':
        // Slot w Room jest per-odbiorca i to on rozstrzyga, którym czołgiem
        // gramy: Welcome po świeżym Hello niesie slot domyślny (miarodajny
        // tylko przy rejoinie z tokenem). Bez tego nadpisania gość budował
        // stan ze slotem hosta i predykcja prowadziła cudzy czołg. Przy
        // rejoinie Room powtarza slot z Welcome, więc niczego nie psuje.
        slot = message.slot;
        // Serwer wysyła Room w trakcie gry tylko wyjątkowo — ekran lobby wolno
        // pokazać wyłącznie, gdy sesja nie ma jeszcze stanu gry.
        if (!state) {
          publish({
            kind: 'lobby',
            code: message.code,
            stageIndex: message.stageIndex,
            slot: message.slot,
            peers: message.peers,
          });
        }
        break;
      case 'full': {
        inputTick = message.state.tick;
        inputHistory = [];
        if (!state) {
          // Rdzeń WASM powstaje raz — kolejne full-e (nowa plansza, powrót po
          // reconnekcie) resetują go przez model, nigdy przez nową fabrykę.
          const local = message.state.stats.find((item) => item.slot === slot);
          prediction = predictionFactory({
            cells: message.state.cells,
            tankId: local?.tankId ?? 0,
            tick: message.state.tick,
            dynamic: message.state.dynamic,
          });
          state = stateFactory({ slot, prediction });
        }
        state.applyReliable(message, now());
        // Pełny stan oznacza, że jesteśmy w grze — także po reconnekcie, więc
        // deadline i ewentualna zaplanowana próba idą do kosza.
        stopReconnect();
        publish({ kind: 'playing' });
        break;
      }
      case 'stageStart':
        inputTick = message.tick;
        inputHistory = [];
        if (state) {
          state.applyReliable(message, now());
          publish({ kind: 'playing' });
        }
        break;
      case 'pause':
        if (!state) break;
        state.applyReliable(message, now());
        publish(message.paused
          ? { kind: 'paused', bySlot: message.bySlot }
          : { kind: 'playing' });
        break;
      case 'stageCleared':
        if (!state) break;
        state.applyReliable(message, now());
        publish({ kind: 'cleared', rows: message.rows });
        break;
      case 'gameOver':
        if (!state) break;
        state.applyReliable(message, now());
        publish({ kind: 'gameover' });
        break;
      case 'peer':
        // Serwer emituje Gone tylko tam, gdzie ContinueSolo jest legalne,
        // ale klient i tak nie przechodzi na peer-gone z ekranu końca gry.
        if (message.event === 'gone') {
          if (status.kind !== 'gameover') publish({ kind: 'peer-gone', slot: message.slot });
        } else {
          publish({ ...status, peerEvent: message });
        }
        break;
      case 'error':
        publish({ kind: 'error', message: ERROR_TEXT[message.code] ?? 'BLAD SERWERA' });
        break;
      default:
        // Wiadomości stanu przed pierwszym Full są ignorowane — state powstaje
        // dopiero w gałęzi 'full', a kolejność reliable spoza Full nie jest
        // kontraktem, na którym wolno wieszać dereferencję.
        if (state) state.applyReliable(message, now());
    }
  }

  function ensureTransport() {
    if (transport) return;
    transport = transportFactory();
    transport.on('reliable', onReliable);
    transport.on('snapshot', onSnapshot);
    transport.on('closed', handleConnectionLoss);
    transport.on('error', (error) => {
      // Fatalny błąd pompy (np. zatruty kodek) — sesja jest nie do użytku,
      // domykamy ją i traktujemy jak zerwanie łącza.
      log('fatalny błąd transportu', error);
      transport.close();
      handleConnectionLoss();
    });
    transport.on('listenerError', ({ type, error }) => {
      // Bug konsumenta zdarzeń nie może być cichy — kontrakt transportu.
      log('nieobsłużony wyjątek słuchacza netcode', type, error);
    });
  }

  function sendInput(frame, nowMs) {
    // Resync z migawek: serwer przyjmuje wejścia tylko w oknie ośmiu ticków i
    // po stallu pomija zaległe, więc licznik dogania rzeczywisty tick serwera
    // zamiast dryfować w nieskończoność.
    //
    // `inputTick` to numer ticku, w którym POKÓJ wykona tę ramkę — dokładnie
    // tym znakujemy datagram. Pokój bierze ramkę na tick `T` i dopiero po
    // kroku podbija licznik, więc powstały stan nosi etykietę `T + 1`; pod nią
    // predykcja musi zapisać ten sam krok, inaczej uzgodnienie porównuje stany
    // różniące się o jedno wejście i każda zmiana kierunku kosztuje korektę.
    inputTick = Math.max((inputTick + 1) >>> 0, (lastSnapshotTick + inputLeadTicks) >>> 0);
    // Kodek rzuca przy kierunku spoza -1..3 — normalizujemy tutaj, żeby żadne
    // wejście z UI nie ubiło pętli gry.
    const dir = Number.isInteger(frame.dir) && frame.dir >= -1 && frame.dir <= 3 ? frame.dir : -1;
    const shoot = frame.shoot ? 1 : 0;
    inputHistory.unshift({ dir, shoot });
    inputHistory = inputHistory.slice(0, INPUT_REDUNDANCY);
    while (inputHistory.length < INPUT_REDUNDANCY) inputHistory.push({ dir: -1, shoot: 0 });
    // Datagram wolno zgubić — kolejne i tak niosą tę ramkę jako redundancję.
    transport.sendInput(codec.input(
      inputTick,
      inputHistory.map((item) => item.dir),
      inputHistory.map((item) => item.shoot),
    )).catch(() => {});
    state.tick(
      { tick: (inputTick + 1) >>> 0, frame: { dir, shoot: Boolean(frame.shoot) } },
      nowMs,
    );
  }

  /**
   * Komendy lobby wymagają żywego transportu; kodujemy dopiero po sprawdzeniu.
   * Async gwarantuje, że także wyjątek kodeka wraca odrzuceniem, nie rzutem.
   */
  const command = async (encode) => {
    if (!transport) throw new Error('transport nie jest połączony');
    return transport.sendReliable(encode());
  };

  return {
    async connect() {
      ensureTransport();
      stopReconnect();
      // Nowe połączenie porzuca stan poprzedniej gry (jak leave(), tylko bez
      // kasowania tokenu i publikacji idle) — inaczej guard `!state` blokuje
      // lobby po ponownym connect() bez leave(), a rdzeń WASM by wyciekł.
      prediction?.clear();
      prediction = null;
      state = null;
      // Liczniki resynca też są własnością starej gry: migawka tick ~5000
      // z poprzedniej sesji dociągałaby wejścia nowej (full tick ~12) daleko
      // poza okno [tick, tick+8] serwera — cicho odrzucane, gracz stoi.
      inputTick = 0;
      lastSnapshotTick = 0;
      inputHistory = [];
      inputLeadTicks = INPUT_LEAD_MARGIN_TICKS;
      helloSentAtMs = null;
      const saved = readToken(sessionStore);
      // Token sprzed odświeżenia strony liczy się jak własny — gdyby serwer
      // zamknął nas przed Welcome, wciąż mamy o co walczyć w reconnekcie.
      if (saved) token = saved;
      publish({ kind: 'connecting' });
      try {
        await transport.connect(saved);
        // `connect()` rozwiązuje się zaraz po zapisaniu Hello do strumienia,
        // więc to najbliższy moment nadania, jaki fasada widzi.
        helloSentAtMs = now();
      } catch (error) {
        // `leave()` w trakcie łączenia zdążył już opublikować `idle` — wtedy
        // jawne odrzucenie transportu nie jest błędem do pokazania graczowi.
        if (status.kind === 'connecting') {
          publish({ kind: 'error', message: CONNECT_FAILED_TEXT });
        }
        throw error;
      }
    },

    createRoom: (stage) => command(() => codec.createRoom(stage)),
    joinRoom: (code) => command(() => codec.joinRoom(code)),
    setStage: (stage) => command(() => codec.setStage(stage)),
    start: () => command(() => codec.start()),
    togglePause: () => command(() => codec.togglePause()),
    continueSolo: () => command(() => codec.continueSolo()),

    /** Wejście 60 Hz — wysyłane tylko w trakcie gry, nigdy w pauzie/reconnekcie. */
    tick(input, nowMs = now()) {
      if (status.kind !== 'playing' || !state) return;
      sendInput(input ?? {}, nowMs);
    },

    /** Widok klatki. Model zużywa dźwięki i krok smoothingu — wołamy go RAZ. */
    view: (nowMs = now()) => (state ? state.view(nowMs) : null),

    status: () => status,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Ostateczne zejście: jedyne miejsce, gdzie wolno zwolnić rdzeń WASM. */
    leave() {
      stopReconnect();
      transport?.close();
      sessionStore.removeItem(TOKEN_KEY);
      token = null;
      slot = null;
      inputTick = 0;
      lastSnapshotTick = 0;
      inputHistory = [];
      inputLeadTicks = INPUT_LEAD_MARGIN_TICKS;
      helloSentAtMs = null;
      prediction?.clear();
      prediction = null;
      state = null;
      publish({ kind: 'idle' });
    },
  };
}
