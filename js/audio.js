export const SOUND_NAMES = [
  'stage-start', 'shoot', 'hit-brick', 'hit-steel', 'explode-enemy', 'explode-player',
  'powerup-appear', 'powerup-take', 'extra-life', 'base-destroyed', 'pause', 'game-over',
];

// Definicje dźwięków: sekwencje tonów prostokątnych i uderzeń szumu,
// w duchu układu dźwiękowego NES.
const SOUNDS = {
  'stage-start': { tones: [[392, 0.09], [523, 0.09], [659, 0.14]], gain: 0.18 },
  shoot: { tones: [[880, 0.03], [440, 0.04]], gain: 0.12 },
  'hit-brick': { noise: 0.05, gain: 0.12 },
  'hit-steel': { tones: [[1200, 0.03]], noise: 0.04, gain: 0.14 },
  'explode-enemy': { noise: 0.22, gain: 0.24 },
  'explode-player': { noise: 0.4, gain: 0.3, tones: [[180, 0.3]] },
  'powerup-appear': { tones: [[1046, 0.06], [1318, 0.06]], gain: 0.14 },
  'powerup-take': { tones: [[659, 0.05], [880, 0.05], [1318, 0.1]], gain: 0.18 },
  'extra-life': { tones: [[523, 0.08], [659, 0.08], [784, 0.08], [1046, 0.16]], gain: 0.18 },
  'base-destroyed': { noise: 0.6, tones: [[140, 0.5]], gain: 0.3 },
  pause: { tones: [[659, 0.08], [523, 0.08]], gain: 0.16 },
  'game-over': { tones: [[392, 0.18], [311, 0.18], [262, 0.32]], gain: 0.2 },
};

const ENGINE_FREQ = { idle: 70, move: 105 };

export function createAudio({ createContext }) {
  let context = null;
  let master = null;
  let muted = false;
  let engineState = 'off';
  let engineNodes = null;

  // `resume()` potrafi rzucić na zamkniętym kontekście i bywa odrzucone, gdy
  // wołamy je poza gestem użytkownika. Cisza jest do przyjęcia, wywrócona
  // klatka i nieobsłużone odrzucenie promise'a już nie. Stare Safari zwraca
  // `undefined` zamiast promise'a, stąd sprawdzenie przed `catch`.
  function resumeQuietly() {
    try {
      const pending = context.resume();
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      // Nie ma jak wznowić — gra leci dalej bez dźwięku.
    }
  }

  function ensureNoise(seconds) {
    const length = Math.max(1, Math.floor(context.sampleRate ? context.sampleRate * seconds : 4410));
    const buffer = context.createBuffer(1, length, context.sampleRate ?? 44100);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  function playTone(freq, duration, gainValue, startAt) {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, startAt);
    gain.gain.setValueAtTime(gainValue, startAt);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
    osc.connect(gain);
    gain.connect(master);
    osc.start(startAt);
    osc.stop(startAt + duration);
  }

  function playNoise(duration, gainValue, startAt) {
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = ensureNoise(duration);
    gain.gain.setValueAtTime(gainValue, startAt);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
    source.connect(gain);
    gain.connect(master);
    source.start(startAt);
    source.stop(startAt + duration);
  }

  const audio = {
    // Kontekst tworzymy dopiero po pierwszej interakcji użytkownika —
    // przeglądarki blokują autoplay.
    unlock() {
      if (context) {
        if (context.state === 'suspended') resumeQuietly();
        return;
      }
      try {
        context = createContext();
        master = context.createGain();
        master.gain.value = 1;
        master.connect(context.destination);
        if (context.state === 'suspended') resumeQuietly();
      } catch {
        context = null;
        master = null;
      }
    },

    isReady() {
      return context !== null;
    },

    isMuted() {
      return muted;
    },

    toggleMute() {
      muted = !muted;
      if (muted) audio.setEngine('off');
      return muted;
    },

    play(name) {
      if (!(name in SOUNDS)) throw new Error(`nieznany dźwięk: ${name}`);
      if (!context || muted) return;
      const spec = SOUNDS[name];
      let at = context.currentTime;
      for (const [freq, duration] of spec.tones ?? []) {
        playTone(freq, duration, spec.gain, at);
        at += duration;
      }
      if (spec.noise) playNoise(spec.noise, spec.gain, context.currentTime);
    },

    setEngine(next) {
      if (!context || (muted && next !== 'off')) return;
      if (next === engineState) return;
      engineState = next;
      if (engineNodes) {
        engineNodes.osc.stop();
        engineNodes.osc.disconnect();
        engineNodes.gain.disconnect();
        engineNodes = null;
      }
      if (next === 'off') return;
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(ENGINE_FREQ[next], context.currentTime);
      gain.gain.setValueAtTime(0.06, context.currentTime);
      osc.connect(gain);
      gain.connect(master);
      osc.start(context.currentTime);
      engineNodes = { osc, gain };
    },
  };

  return audio;
}
