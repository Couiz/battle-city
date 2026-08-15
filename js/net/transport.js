// Transport WebTransport: jeden strumień dwukierunkowy na kanał niezawodny
// plus datagramy na migawki. Konstruktor sesji wstrzykujemy, więc całość da się
// przetestować bez przeglądarki. Transport nie interpretuje treści wiadomości —
// oddaje to, co zwrócił kodek, jako zdarzenia.
//
// Zdarzenia: `reliable`, `snapshot`, `droppedDatagram`, `closed`, `error`,
// `listenerError`.
//
// Każde połączenie dostaje własną epokę. Wszystko, co żyje dłużej niż sesja
// (pompy odczytu, obietnica `closed`), przepuszcza zdarzenie tylko wtedy, gdy
// jego epoka jest wciąż bieżąca — inaczej reconnect potrafiłby wystrzelić
// `closed` ze starej sesji w twarz świeżemu połączeniu.

export function createTransport({ url, certificateHash, createWebTransport, codec }) {
  const listeners = new Map();
  let sessionEpoch = 0;
  let session;
  let reliableWriter;
  let datagramWriter;

  // Wyjątek słuchacza to bug konsumenta, nie błąd protokołu — nie wolno mu ani
  // ubić pompy, ani podszyć się pod `error`/`droppedDatagram`. Zgłaszamy go
  // osobno; wyjątek ze słuchacza `listenerError` nie ma już gdzie pójść.
  const emit = (type, value) => {
    for (const listener of listeners.get(type) ?? []) {
      try {
        listener(value);
      } catch (error) {
        if (type !== 'listenerError') emit('listenerError', { type, error });
      }
    }
  };

  /** Zamyka bieżącą sesję i unieważnia jej epokę. */
  const closeSession = (reason) => {
    sessionEpoch += 1;
    reliableWriter?.releaseLock();
    datagramWriter?.releaseLock();
    session?.close({ closeCode: 0, reason });
    reliableWriter = undefined;
    datagramWriter = undefined;
    session = undefined;
  };

  // Błąd kodeka na kanale niezawodnym jest fatalny: czytnik ramek jest po nim
  // zatruty, więc przerywamy pompę i zgłaszamy `error` zamiast czytać dalej.
  async function pumpReliable(reader, epoch) {
    const alive = () => epoch === sessionEpoch;
    try {
      while (alive()) {
        const { value, done } = await reader.read();
        if (done || !alive()) break;
        for (const message of codec.pushReliable(value)) emit('reliable', message);
      }
    } catch (error) {
      if (alive()) emit('error', error);
    }
  }

  // Datagramy są zawodne z definicji: zniekształcona migawka leci do kosza
  // jako `droppedDatagram`, a pompa czyta dalej.
  async function pumpDatagrams(reader, epoch) {
    const alive = () => epoch === sessionEpoch;
    try {
      while (alive()) {
        const { value, done } = await reader.read();
        if (done || !alive()) break;
        let snapshot;
        try {
          snapshot = codec.decodeSnapshot(value);
        } catch (error) {
          emit('droppedDatagram', error);
          continue;
        }
        emit('snapshot', snapshot);
      }
    } catch (error) {
      if (alive()) emit('error', error);
    }
  }

  return {
    /** Rejestruje słuchacza i oddaje funkcję odsubskrybowania. */
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },

    /** Nawiązuje sesję, otwiera kanał niezawodny i wysyła Hello. */
    async connect(token) {
      closeSession('client reconnect');
      const epoch = sessionEpoch;
      // Sesję trzymamy też lokalnie: `close()` w trakcie łączenia zeruje pole
      // modułowe, a my musimy dokończyć na własnej referencji i zawieść jawnie.
      const current = createWebTransport(url, certificateHash
        ? { serverCertificateHashes: [{ algorithm: 'sha-256', value: certificateHash }] }
        : undefined);
      session = current;
      const abortIfStale = () => {
        if (epoch !== sessionEpoch) throw new Error('transport zamknięty w trakcie łączenia');
      };
      await current.ready;
      abortIfStale();
      const stream = await current.createBidirectionalStream();
      abortIfStale();
      reliableWriter = stream.writable.getWriter();
      datagramWriter = current.datagrams.writable.getWriter();
      void pumpReliable(stream.readable.getReader(), epoch);
      void pumpDatagrams(current.datagrams.readable.getReader(), epoch);
      current.closed
        .then(() => { if (epoch === sessionEpoch) emit('closed'); })
        .catch((error) => { if (epoch === sessionEpoch) emit('error', error); });
      await reliableWriter.write(codec.hello(token));
      // Także tutaj: `close()` trafiony w okno powyższego await nie może
      // skończyć się spełnioną obietnicą — konsument zawisłby na Welcome
      // zamiast wejść w backoff.
      abortIfStale();
    },

    /** Wysyła gotową ramkę kanałem niezawodnym. */
    sendReliable(bytes) {
      if (!reliableWriter) return Promise.reject(new Error('transport nie jest połączony'));
      return reliableWriter.write(bytes);
    },

    /** Wysyła wejście gracza datagramem — wolno je zgubić. */
    sendInput(bytes) {
      if (!datagramWriter) return Promise.reject(new Error('transport nie jest połączony'));
      return datagramWriter.write(bytes);
    },

    /** Zamyka sesję po naszej stronie; dalsze zdarzenia są tłumione. */
    close() {
      closeSession('client leave');
    },
  };
}
