// Transport WebTransport: jeden strumień dwukierunkowy na kanał niezawodny
// plus datagramy na migawki. Konstruktor sesji wstrzykujemy, więc całość da się
// przetestować bez przeglądarki. Transport nie interpretuje treści wiadomości —
// oddaje to, co zwrócił kodek, jako zdarzenia.
//
// Zdarzenia: `reliable`, `snapshot`, `droppedDatagram`, `closed`, `error`.

export function createTransport({ url, certificateHash, createWebTransport, codec }) {
  const listeners = new Map();
  let session;
  let reliableWriter;
  let datagramWriter;
  let stopped = false;

  const emit = (type, value) => {
    for (const listener of listeners.get(type) ?? []) listener(value);
  };

  // Błąd kodeka na kanale niezawodnym jest fatalny: czytnik ramek jest po nim
  // zatruty, więc przerywamy pompę i zgłaszamy `error` zamiast czytać dalej.
  async function pumpReliable(reader) {
    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const message of codec.pushReliable(value)) emit('reliable', message);
      }
    } catch (error) {
      if (!stopped) emit('error', error);
    }
  }

  // Datagramy są zawodne z definicji: zniekształcona migawka leci do kosza
  // jako `droppedDatagram`, a pompa czyta dalej.
  async function pumpDatagrams(reader) {
    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        try {
          emit('snapshot', codec.decodeSnapshot(value));
        } catch (error) {
          emit('droppedDatagram', error);
        }
      }
    } catch (error) {
      if (!stopped) emit('error', error);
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
      stopped = false;
      const options = certificateHash
        ? { serverCertificateHashes: [{ algorithm: 'sha-256', value: certificateHash }] }
        : undefined;
      session = createWebTransport(url, options);
      await session.ready;
      const stream = await session.createBidirectionalStream();
      reliableWriter = stream.writable.getWriter();
      datagramWriter = session.datagrams.writable.getWriter();
      void pumpReliable(stream.readable.getReader());
      void pumpDatagrams(session.datagrams.readable.getReader());
      session.closed
        .then(() => { if (!stopped) emit('closed'); })
        .catch((error) => { if (!stopped) emit('error', error); });
      await reliableWriter.write(codec.hello(token));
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
      stopped = true;
      reliableWriter?.releaseLock();
      datagramWriter?.releaseLock();
      session?.close({ closeCode: 0, reason: 'client leave' });
      reliableWriter = undefined;
      datagramWriter = undefined;
      session = undefined;
    },
  };
}
