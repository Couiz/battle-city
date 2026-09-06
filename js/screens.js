import {
  STAGE_COUNT, CURTAIN_MS, CLEARED_HOLD_MS, GAMEOVER_MS,
  CANVAS_W, CANVAS_H, FIELD_PX, PAUSE_BLINK_MS, GLYPH_PX, DIR,
} from './constants.js';
import { createGameState, tick, startStage, stageNumber, stageTally, totalPoints } from './core.js';
import { ink } from './sprites/palette.js';

// Akcje jednorazowe, które przy zmianie ekranu tracą ważność. `consumeAction`
// jest kolejką: klawisz wciśnięty i nieskonsumowany czeka w nieskończoność, więc
// bez tego Enter z kurtyny zapauzowałby planszę zaraz po jej starcie, a strzałki
// z rozgrywki przesuwałyby wybór planszy po powrocie na ekran tytułowy.
// `mute` celowo poza listą — wyciszenie jest globalne i nie należy do żadnego
// ekranu, więc wciśnięte w trakcie przejścia musi dojść do warstwy audio.
export const SCREEN_ACTIONS = ['start', 'up', 'down', 'left', 'right', 'back', 'erase'];

const ONLINE_SCREEN = Object.freeze({
  lobby: 'lobby', playing: 'coop-playing', paused: 'coop-paused',
  reconnecting: 'reconnecting', 'peer-gone': 'peer-gone',
  cleared: 'coop-cleared', gameover: 'coop-gameover', error: 'multiplayer-error',
});

const unavailableMultiplayer = () => ({
  available: false,
  status: () => ({ kind: 'idle' }),
  subscribe: () => () => {},
  view: () => null,
  leave: () => Promise.resolve(),
});

export function createApp({ storage, rng = Math.random, multiplayer = unavailableMultiplayer() }) {
  let operationGeneration = 0;
  let networkActive = false;
  let onlineStatus = multiplayer.status?.() ?? { kind: 'idle' };
  let roomCode = null;
  let roomStageIndex = 0;
  let peers = 0;
  let localSlot = null;
  let coopTally = [];
  const pendingOnlineStatuses = [];
  let pendingError = null;

  const app = {
    screen: 'title',
    menuIndex: 0,
    startStageIndex: 0,
    roomInput: '',
    errorMessage: '',
    screenMs: 0,
    hiScore: storage.get(),
    state: null,
    rng,

    step(dtMs, input) {
      app.screenMs += dtMs;
      const from = app.screen;
      // Tekst ma ważność jednego kroku. Każdy ekran go odbiera, a tylko ekran
      // kodu wykorzystuje, więc litery nie mogą przeciec z wcześniejszego menu.
      const typed = input.consumeTextEdits();
      const handlers = {
        title: stepTitle, curtain: stepCurtain, playing: stepPlaying,
        paused: stepPaused, cleared: stepCleared, gameover: stepGameOver,
        multiplayer: stepMultiplayer, 'room-code': stepRoomCode,
        connecting: stepConnecting, lobby: stepLobby,
        reconnecting: stepReconnecting, 'peer-gone': stepPeerGone,
        'multiplayer-error': stepMultiplayerError,
        'coop-playing': stepCoopPlaying, 'coop-paused': stepCoopPaused,
        'coop-cleared': stepCoopCleared, 'coop-gameover': stepCoopGameOver,
      };
      handlers[app.screen](dtMs, input, typed);
      flushOnlineUpdates();
      // Rekord musi nadążać za bieżącym wynikiem. `storage.set` zapisuje go
      // dopiero na koniec gry, a ekran podsumowania gracz ogląda po każdej
      // planszy — bez tego pokazywałby HI-SCORE, który dawno pobił.
      if (app.state && app.state.score > app.hiScore) app.hiScore = app.state.score;
      // Wyłącznie na granicy ekranów: cokolwiek zostało w kolejce, wciśnięto
      // patrząc jeszcze na poprzedni ekran. Klawisz wciśnięty już po zmianie
      // trafia do kolejki później i zostanie odczytany normalnie.
      if (app.screen !== from) {
        for (const action of SCREEN_ACTIONS) input.consumeAction(action);
      }
    },

    view(now) {
      const coop = multiplayer.view?.(now) ?? null;
      const networkStage = coop?.stageNumber ?? roomStageIndex + 1;
      return {
        screen: app.screen,
        screenMs: app.screenMs,
        hiScore: app.hiScore,
        menuIndex: app.menuIndex,
        startStageNumber: app.screen === 'lobby' ? roomStageIndex + 1 : app.startStageIndex + 1,
        stageNumber: app.state ? stageNumber(app.state)
          : (networkActive ? networkStage : app.startStageIndex + 1),
        tally: app.state ? stageTally(app.state) : [],
        totalPoints: app.state ? totalPoints(app.state) : 0,
        score: app.state ? app.state.score : 0,
        roomCode,
        roomInput: app.roomInput,
        peers,
        localSlot,
        paused: onlineStatus.kind === 'cleared' ? onlineStatus.paused === true
          : onlineStatus.kind === 'paused',
        pausedBySlot: onlineStatus.bySlot,
        errorMessage: app.errorMessage,
        coopTally,
        coop,
      };
    },

    // Task 8 sprawdza ten predykat przed globalnym consumeAction('mute').
    // Na ekranie kodu app.step sam opróżnia mute, aby KeyM pozostał wyłącznie literą.
    consumesTextInput() {
      return app.screen === 'room-code';
    },
  };

  multiplayer.subscribe?.(handleOnlineStatus);

  function goTo(screen) {
    if (app.screen === screen) return;
    app.screen = screen;
    app.screenMs = 0;
  }

  function showMultiplayerError(error, fallback = 'NIE UDALO SIE WYKONAC POLECENIA') {
    app.errorMessage = error?.message || fallback;
    goTo('multiplayer-error');
  }

  function handleOnlineStatus(status) {
    if (!networkActive) return;
    pendingOnlineStatuses.push(status);
  }

  function applyOnlineStatus(status) {
    onlineStatus = status;
    if (status.kind === 'lobby' && status.code != null) {
      roomCode = status.code;
      roomStageIndex = status.stageIndex;
      peers = status.peers;
      localSlot = status.slot;
    }
    if (status.kind === 'cleared') coopTally = status.rows;
    if (status.kind === 'error') app.errorMessage = status.message || 'BLAD POLACZENIA';
    // Fresh Welcome publikuje lobby bez kodu, zanim create/join zostanie zapisane.
    // Nadal pokazujemy LACZENIE aż do autorytatywnego Room.
    if (status.kind === 'lobby' && status.code == null) return;
    const screen = ONLINE_SCREEN[status.kind];
    if (screen) goTo(screen);
  }

  function queueMultiplayerError(error, fallback) {
    pendingError = { error, fallback };
  }

  function flushOnlineUpdates() {
    while (networkActive && pendingOnlineStatuses.length) {
      applyOnlineStatus(pendingOnlineStatuses.shift());
    }
    pendingOnlineStatuses.length = 0;
    if (networkActive && pendingError) showMultiplayerError(pendingError.error, pendingError.fallback);
    pendingError = null;
  }

  function cancelNetwork() {
    operationGeneration += 1;
    networkActive = false;
    roomCode = null;
    peers = 0;
    localSlot = null;
    coopTally = [];
    pendingOnlineStatuses.length = 0;
    pendingError = null;
    onlineStatus = { kind: 'idle' };
    try { void Promise.resolve(multiplayer.leave?.()).catch(() => {}); } catch {}
    app.menuIndex = 0;
    app.roomInput = '';
    goTo('title');
  }

  function runCommand(command, fallback) {
    const generation = operationGeneration;
    try {
      void Promise.resolve(command()).then(ok => {
        if (networkActive && generation === operationGeneration && ok !== true) {
          queueMultiplayerError(null, fallback);
        }
      }, error => {
        if (networkActive && generation === operationGeneration) queueMultiplayerError(error, fallback);
      });
    } catch (error) {
      if (networkActive && generation === operationGeneration) showMultiplayerError(error, fallback);
    }
  }

  function connectThen(action) {
    const generation = ++operationGeneration;
    networkActive = true;
    app.errorMessage = '';
    goTo('connecting');
    let connection;
    try { connection = multiplayer.connect(); }
    catch (error) { showMultiplayerError(error, 'BLAD POLACZENIA'); return; }
    void Promise.resolve(connection).then(result => {
      if (!networkActive || generation !== operationGeneration) return null;
      if (result?.restored === true) return null;
      return Promise.resolve(action()).then(ok => {
        if (networkActive && generation === operationGeneration && ok !== true) {
          queueMultiplayerError(null, 'NIE UDALO SIE OTWORZYC POKOJU');
        }
      });
    }).catch(error => {
      if (networkActive && generation === operationGeneration) queueMultiplayerError(error, 'BLAD POLACZENIA');
    });
  }

  function stepTitle(dtMs, input) {
    if (input.consumeAction('up')) {
      app.startStageIndex = Math.max(0, app.startStageIndex - 1);
    }
    if (input.consumeAction('down')) {
      app.startStageIndex = Math.min(STAGE_COUNT - 1, app.startStageIndex + 1);
    }
    if (input.consumeAction('left')) app.menuIndex = 0;
    if (input.consumeAction('right')) app.menuIndex = 1;
    if (input.consumeAction('start')) {
      if (app.menuIndex === 1) {
        app.menuIndex = 0;
        goTo('multiplayer');
        return;
      }
      app.state = createGameState({
        stageIndex: app.startStageIndex,
        seed: (app.rng() * 2 ** 32) >>> 0,
      });
      goTo('curtain');
    }
  }

  function stepCurtain() {
    if (app.screenMs >= CURTAIN_MS) goTo('playing');
  }

  function stepPlaying(dtMs, input) {
    if (input.consumeAction('start')) {
      goTo('paused');
      // Mutujemy w miejscu, jak wszystkie pozostałe zapisy do `state.sounds` —
      // podmiana tablicy unieważniłaby referencję trzymaną gdzie indziej.
      app.state.sounds.length = 0;
      app.state.sounds.push('pause');
      return;
    }
    tick(app.state, dtMs);
    if (app.state.phase === 'gameover') {
      storage.set(app.state.score);
      goTo('gameover');
    } else if (app.state.phase === 'cleared') {
      goTo('cleared');
    }
  }

  function stepPaused(dtMs, input) {
    if (input.consumeAction('start')) goTo('playing');
  }

  function stepCleared(dtMs, input) {
    if (app.screenMs < CLEARED_HOLD_MS) return;
    // Numer planszy rośnie bez ograniczenia, mapa i numer wyświetlany zapętlają
    // się modulo 35 — dzięki temu wynik i życia przechodzą dalej.
    startStage(app.state, app.state.stageIndex + 1);
    goTo('curtain');
  }

  function stepGameOver(dtMs, input) {
    if (app.screenMs < GAMEOVER_MS) return;
    app.hiScore = storage.get();
    app.state = null;
    goTo('title');
  }

  function stepMultiplayer(dtMs, input) {
    if (input.consumeAction('up')) app.menuIndex = Math.max(0, app.menuIndex - 1);
    if (input.consumeAction('down')) app.menuIndex = Math.min(2, app.menuIndex + 1);
    if (input.consumeAction('back')) {
      app.menuIndex = 0;
      goTo('title');
      return;
    }
    if (!input.consumeAction('start')) return;
    if (app.menuIndex === 2) {
      app.menuIndex = 0;
      goTo('title');
    } else if (!multiplayer.available) {
      showMultiplayerError(null, 'MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI');
    } else if (app.menuIndex === 0) {
      connectThen(() => multiplayer.createRoom(app.startStageIndex));
    } else {
      app.roomInput = '';
      goTo('room-code');
    }
  }

  function stepRoomCode(dtMs, input, typed) {
    // W/S/M są jednocześnie literami i akcjami. W trybie kodu akcje są celowo
    // opróżniane, aby nie nawigowały i nie czekały na następny ekran.
    for (const action of ['up', 'down', 'left', 'right', 'mute']) input.consumeAction(action);
    for (const edit of typed) {
      app.roomInput = edit === 'Backspace'
        ? app.roomInput.slice(0, -1)
        : (app.roomInput + edit).slice(0, 4);
    }
    input.consumeAction('erase');
    if (input.consumeAction('back')) {
      app.roomInput = '';
      app.menuIndex = 1;
      goTo('multiplayer');
      return;
    }
    if (input.consumeAction('start') && app.roomInput.length === 4) {
      const code = app.roomInput;
      connectThen(() => multiplayer.joinRoom(code));
    }
  }

  function stepConnecting(dtMs, input) {
    if (input.consumeAction('back')) cancelNetwork();
  }

  function stepLobby(dtMs, input) {
    if (input.consumeAction('back')) { cancelNetwork(); return; }
    const up = input.consumeAction('up');
    const down = input.consumeAction('down');
    const start = input.consumeAction('start');
    if (localSlot !== 0) return;
    if (up) {
      const stage = Math.max(0, roomStageIndex - 1);
      if (stage !== roomStageIndex) runCommand(() => multiplayer.setStage(stage), 'NIE UDALO SIE ZMIENIC PLANSZY');
    }
    if (down) {
      const stage = Math.min(STAGE_COUNT - 1, roomStageIndex + 1);
      if (stage !== roomStageIndex) runCommand(() => multiplayer.setStage(stage), 'NIE UDALO SIE ZMIENIC PLANSZY');
    }
    if (peers === 2 && start) {
      runCommand(() => multiplayer.start(), 'NIE UDALO SIE URUCHOMIC GRY');
    }
  }

  function stepReconnecting() {}

  function stepPeerGone(dtMs, input) {
    if (input.consumeAction('back')) { cancelNetwork(); return; }
    if (input.consumeAction('start')) {
      runCommand(() => multiplayer.continueSolo(), 'NIE UDALO SIE KONTYNUOWAC GRY');
    }
  }

  function stepMultiplayerError(dtMs, input) {
    if (input.consumeAction('back')) cancelNetwork();
  }

  function stepCoopPlaying(dtMs, input) {
    if (input.consumeAction('start')) {
      runCommand(() => multiplayer.togglePause(), 'NIE UDALO SIE WLACZYC PAUZY');
    }
  }

  function stepCoopPaused(dtMs, input) {
    if (input.consumeAction('start')) {
      runCommand(() => multiplayer.togglePause(), 'NIE UDALO SIE WZNOWIC GRY');
    }
  }

  function stepCoopCleared(dtMs, input) {
    const start = input.consumeAction('start');
    if (onlineStatus.paused === true && start) {
      runCommand(() => multiplayer.togglePause(), 'NIE UDALO SIE WZNOWIC POKOJU');
    }
  }

  function stepCoopGameOver(dtMs, input) {
    if (input.consumeAction('back')) cancelNetwork();
  }

  return app;
}

// --- układ ekranu tytułowego ------------------------------------------------
// Zdjęty piksel po pikselu z $REF/hg101-nes01.png (256×224, czyli nasz kadr 1:1;
// rip $REF/title.png pokazuje ten sam ekran w pełnej klatce NES 256×240, więc jego
// współrzędne są o 8 większe). Górna linia „I- 00  HI- 20000" stoi w wierszu y=16
// z kafla x=16, logo w (28,40), menu w kolumnie x=88 co 16 px od y=128, a kursor
// w kształcie czołgu gracza (zwrócony w prawo) w (64,124).
//
// ŚWIADOME ODSTĘPSTWA od oryginału:
//   * pomijamy trzy dolne linie („namcot", „© 1980 1985 NAMCO LTD.", „ALL RIGHTS
//     RESERVED") — to cudzy znak towarowy i cudza nota prawna, nie nasze;
//   * zamiast pozycji „1 PLAYER / 2 PLAYERS / CONSTRUCTION" (tryb dwuosobowy
//     i edytor plansz, których nie mamy) wypisujemy w tej samej kolumnie, tą samą
//     czcionką i w tym samym rytmie 16 px własne pozycje: START, wybór planszy
//     startowej i przypomnienie o wyciszeniu.
const TITLE_TOP_Y = 16;
const TITLE_ROMAN_X = 16;
const TITLE_LOGO = { x: 28, y: 40 };
const TITLE_MODE_X = [56, 112];
const TITLE_CURSOR_X = [32, 88];
const TITLE_MENU_X = 88;
const TITLE_MENU_Y = 128;
const TITLE_MENU_STEP = 16;
const TITLE_CURSOR_Y = 124;

// --- układ ekranu podsumowania planszy --------------------------------------
// Zdjęty z $REF/score-tally-frame.png (klatka wideo 154×144 — służy WYŁĄCZNIE za
// referencję układu, nie kolorów). Klatka pokrywa pełne 256×240 NES, więc skala to
// 256/154 w poziomie i 240/144 w pionie; przeliczone pozycje wypadają równo na
// siatce kafli 8 px, a po odjęciu 8 wierszy overscanu dają współrzędne naszego
// kadru 256×224: wiersze 16, 32, 48, 64, potem cztery wiersze zestrzeleń co 24 px
// od 88, kreska w 172 i „TOTAL" w 176.
const TALLY = {
  hiScoreX: 64,        // „HI-SCORE" (czerwone)
  valueX: 152,         // kolumna wartości: rekord i numer planszy
  stageX: 96,          // „STAGE"
  playerX: 24,         // „I-PLAYER" (czerwone, z rzymską jedynką)
  scoreRight: 88,      // wynik gracza dosunięty do prawej krawędzi „I-PLAYER"
  pointsRight: 56,     // punkty za rodzaj wroga, dosunięte do prawej
  ptsX: 64,            // „PTS"
  countRight: 112,     // liczba zestrzeleń, dosunięta do prawej
  iconX: 120,          // ikona czołgu 16×16
  rowY: 88,
  rowStep: 24,
  ruleX: 96,
  ruleW: 64,
  ruleY: 172,
  totalX: 48,
  totalRight: 160,     // suma dosunięta do prawego końca kreski
  totalY: 176,
};

// Ikona rodzaju wroga w wierszu podsumowania. Pancerny ma cztery warianty barwne
// (po jednym na pozostałe trafienia) — w zestawieniu pokazujemy nietknięty.
function tallyIcon(kind) {
  return kind === 'armor' ? 'enemy-armor-4-a' : `enemy-${kind}-a`;
}

const COOP_TANK_KINDS = Object.freeze(['BASIC', 'FAST', 'POWER', 'ARMOR']);

export function createScreenRenderer(ctx, sheet) {
  // Glify to sąsiadujące kafle 8×8, więc szerokość napisu to liczba znaków razy
  // krok kursora — bez odejmowania odstępu na końcu. `spacing` z opcji też się
  // liczy, inaczej rozstrzelony napis uciekłby w lewo.
  function textWidth(text, options) {
    return text.length * (GLYPH_PX + (options?.spacing ?? 0));
  }

  // Ekrany zajmujące całą klatkę (tytuł, kurtyna, podsumowanie) rysują się
  // w układzie absolutnym 256×224…
  function centeredText(text, y, options) {
    sheet.text(ctx, text, Math.round((CANVAS_W - textWidth(text, options)) / 2), y, options);
  }

  // …a nakładki rozgrywki (PAUSE, GAME OVER) w układzie pola gry, bo main.js
  // rysuje je po translacji do (FIELD_X, FIELD_Y).
  function centeredFieldText(text, y, options) {
    sheet.text(ctx, text, Math.round((FIELD_PX - textWidth(text, options)) / 2), y, options);
  }

  // Liczby w podsumowaniu oryginał dosuwa do prawej krawędzi kolumny, a nie do lewej.
  function rightText(text, right, y, options) {
    sheet.text(ctx, text, right - textWidth(text, options), y, options);
  }

  function drawMenu(title, items, selected = -1) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    centeredText(title, 40, { color: 'red' });
    items.forEach((item, index) => {
      const y = 88 + index * 16;
      sheet.text(ctx, item, 72, y);
      if (index === selected) sheet.draw(ctx, 'player-0-a', 48, y - 4, DIR.RIGHT);
    });
  }

  function asciiText(value) {
    const text = String(value || 'BLAD POLACZENIA').toUpperCase()
      .replaceAll('Ł', 'L').replaceAll('Ż', 'Z').replaceAll('Ź', 'Z')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();
    return text || 'BLAD POLACZENIA';
  }

  function wrappedText(value, limit = Math.floor(CANVAS_W / GLYPH_PX)) {
    const words = asciiText(value).split(' ');
    const lines = [];
    let line = '';
    for (let word of words) {
      while (word.length > limit) {
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, limit));
        word = word.slice(limit);
      }
      const candidate = line ? `${line} ${word}` : word;
      if (candidate.length <= limit) line = candidate;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    return lines;
  }

  return {
    drawTitle(view) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      // „I- 00  HI- <rekord>". Rzymska jedynka (numer gracza) to osobny kafel, nie
      // litera I, więc idzie przez `draw`; „00" to wynik gracza 1, na ekranie
      // tytułowym zawsze zerowy. Odstępy w napisie odtwarzają puste kafle oryginału.
      sheet.draw(ctx, 'roman-1-white', TITLE_ROMAN_X, TITLE_TOP_Y);
      sheet.text(ctx, `-    00 HI- ${view.hiScore}`, TITLE_ROMAN_X + GLYPH_PX, TITLE_TOP_Y);

      sheet.draw(ctx, 'title-logo', TITLE_LOGO.x, TITLE_LOGO.y);

      sheet.text(ctx, 'SOLO', TITLE_MODE_X[0], TITLE_MENU_Y);
      sheet.text(ctx, 'MULTIPLAYER', TITLE_MODE_X[1], TITLE_MENU_Y);
      sheet.text(ctx, `STAGE ${view.startStageNumber}`, TITLE_MENU_X, TITLE_MENU_Y + TITLE_MENU_STEP);
      sheet.text(ctx, 'M MUTE', TITLE_MENU_X, TITLE_MENU_Y + 2 * TITLE_MENU_STEP);
      sheet.text(ctx, 'LEFT RIGHT TRYB  UP DOWN STAGE', 8, 208);
      sheet.draw(ctx, 'player-0-a', TITLE_CURSOR_X[view.menuIndex === 1 ? 1 : 0], TITLE_CURSOR_Y, DIR.RIGHT);
    },

    drawMultiplayer(view) {
      drawMenu('MULTIPLAYER', ['ZALOZ POKOJ', 'DOLACZ', 'WSTECZ'], view.menuIndex);
    },

    drawRoomCode(view) {
      drawMenu('KOD POKOJU', [view.roomInput.padEnd(4, '-')]);
    },

    drawConnecting() {
      drawMenu('MULTIPLAYER', ['LACZENIE']);
    },

    drawLobby(view) {
      drawMenu(`POKOJ ${view.roomCode}`, [
        `GRACZE ${view.peers} Z 2`,
        `STAGE ${view.startStageNumber}`,
        view.localSlot === 0 && view.peers === 2 ? 'ENTER START' : 'CZEKANIE',
      ]);
    },

    drawReconnecting() {
      drawMenu('UTRACONO POLACZENIE', ['PROBA POWROTU']);
    },

    drawPeerGone() {
      drawMenu('GRACZ ODSZEDL', ['ENTER GRAJ SOLO', 'ESC MENU']);
    },

    drawMultiplayerError(view) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      centeredText('BLAD MULTIPLAYER', 40, { color: 'red' });
      wrappedText(view.errorMessage).slice(0, 6)
        .forEach((line, index) => centeredText(line, 80 + index * 16));
      centeredText('ESC MENU', 192);
    },

    drawCoopCleared(view) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      centeredText(`STAGE ${view.stageNumber}`, 16);
      for (const column of view.coopTally ?? []) {
        const x = column.slot === 0 ? 16 : 136;
        sheet.text(ctx, `${column.slot + 1}P`, x, 40, { color: 'red' });
        sheet.text(ctx, String(column.total), x, 56, { color: 'orange' });
        column.tally.forEach((row, index) => {
          const kind = COOP_TANK_KINDS[row.kind] ?? 'BASIC';
          sheet.text(ctx, `${row.count} ${kind}`, x, 80 + index * 16);
        });
      }
      if (view.paused) centeredText('ENTER WZNOW', 176, { color: 'red' });
    },

    // Kurtyna: dwie szare zasłony zjeżdżają się przez pierwszą połowę czasu
    // i zostają zamknięte do końca — numer planszy pokazujemy po domknięciu.
    // (Rozjeżdżania się nie ma; ekran po prostu ustępuje miejsca rozgrywce.)
    // Zakrywa cały kadr razem z ramką i paskiem HUD, więc main.js rysuje ją poza
    // translacją pola gry. Napis „STAGE N" jest czarny — czytelny na szarym tle.
    drawCurtain(view, curtainMs) {
      const half = CANVAS_H / 2;
      const progress = Math.min(1, view.screenMs / (curtainMs / 2));
      const cover = view.screenMs < curtainMs / 2 ? progress : 1;
      // Oryginał zasuwa kurtynę skokami o cały kafel, nie o ułamek piksela —
      // stąd zaokrąglenie wysokości zasłony w dół do wielokrotności 8 px.
      const height = Math.floor((half * cover) / GLYPH_PX) * GLYPH_PX;
      ctx.fillStyle = ink('darkGray');
      ctx.fillRect(0, 0, CANVAS_W, height);
      ctx.fillRect(0, CANVAS_H - height, CANVAS_W, height);
      if (cover >= 1) centeredText(`STAGE ${view.stageNumber}`, half - 4, { color: 'black' });
    },

    drawPause(view) {
      if (Math.floor(view.screenMs / PAUSE_BLINK_MS) % 2 === 0) return;
      const label = view.screen === 'coop-paused' ? `PAUSE ${view.pausedBySlot + 1}P` : 'PAUSE';
      centeredFieldText(label, FIELD_PX / 2 - 4, { color: 'red' });
    },

    drawCleared(view) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      sheet.text(ctx, 'HI-SCORE', TALLY.hiScoreX, 16, { color: 'red' });
      sheet.text(ctx, String(view.hiScore), TALLY.valueX, 16, { color: 'orange' });
      sheet.text(ctx, 'STAGE', TALLY.stageX, 32);
      sheet.text(ctx, String(view.stageNumber), TALLY.valueX, 32);

      sheet.draw(ctx, 'roman-1-red', TALLY.playerX, 48);
      sheet.text(ctx, '-PLAYER', TALLY.playerX + GLYPH_PX, 48, { color: 'red' });
      rightText(String(view.score), TALLY.scoreRight, 64, { color: 'orange' });

      // Wiersz zestrzeleń: „<punkty> PTS <liczba> <ikona czołgu>". Oryginał wstawia
      // między liczbę a ikonę jeszcze mały grot — nie mamy takiego kafla, więc go
      // pomijamy. Ikony stoją zwrócone do góry (DIR.UP, czyli zero obrotów).
      let y = TALLY.rowY;
      for (const row of view.tally) {
        rightText(String(row.points), TALLY.pointsRight, y);
        sheet.text(ctx, 'PTS', TALLY.ptsX, y);
        rightText(String(row.count), TALLY.countRight, y);
        // Ikona ma 16 px, napis 8 — wyrównanie w pionie środkiem wiersza.
        sheet.draw(ctx, tallyIcon(row.kind), TALLY.iconX, y - 4, DIR.UP);
        y += TALLY.rowStep;
      }

      ctx.fillStyle = ink('white');
      ctx.fillRect(TALLY.ruleX, TALLY.ruleY, TALLY.ruleW, 2);
      sheet.text(ctx, 'TOTAL', TALLY.totalX, TALLY.totalY);
      // Oryginał sumuje tu ZESTRZELONE CZOŁGI; my sumujemy punkty, bo cała kolumna
      // po lewej wypisuje punkty, a liczbę czołgów widać wiersz w wiersz obok ikon.
      rightText(String(view.totalPoints), TALLY.totalRight, TALLY.totalY);
    },

    drawGameOver(view, gameOverMs) {
      // Napis wjeżdża z dołu ekranu, czerwoną czcionką jak w oryginale.
      const from = FIELD_PX;
      const to = FIELD_PX / 2 - 4;
      const progress = Math.min(1, view.screenMs / (gameOverMs / 2));
      centeredFieldText('GAME OVER', Math.round(from + (to - from) * progress), { color: 'red' });
    },
  };
}
