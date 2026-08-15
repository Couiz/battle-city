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

/** Pozycje ekranu tytułowego: gra lokalna i wejście w tryb sieciowy. */
const TITLE_ITEMS = 2;

/** Pozycje listy multiplayera; kolejność jest ta sama, co w `drawMultiplayer`. */
export const MULTIPLAYER_ITEMS = ['ZALOZ POKOJ', 'DOLACZ', 'WSTECZ'];

/** Kod pokoju ma dokładnie tyle znaków — krótszy nie ma czego szukać na serwerze. */
const ROOM_CODE_LENGTH = 4;

// Status fasady sesji -> ekran maszyny. `idle` i `connecting` celowo poza mapą:
// pierwszy publikuje samo `leave()` (ekran docelowy wybrał już ten, kto je
// zawołał), drugiego pilnuje `connectThen`, żeby Escape w trakcie łączenia nie
// wracał na ekran, z którego gracz właśnie uciekł.
const ONLINE_SCREEN = {
  lobby: 'lobby',
  playing: 'coop-playing',
  paused: 'coop-paused',
  reconnecting: 'reconnecting',
  'peer-gone': 'peer-gone',
  cleared: 'coop-cleared',
  gameover: 'coop-gameover',
  error: 'multiplayer-error',
};

// Ekrany gry lokalnej. Status sesji nie ma prawa wyrwać gracza z gry solo —
// po `leave()` transport jest zamknięty, ale spóźniona publikacja niczego
// wtedy nie kosztuje, bo nie zmienia ekranu.
const SOLO_SCREENS = new Set(['title', 'curtain', 'playing', 'paused', 'cleared', 'gameover']);

const BROWSER_TOO_OLD = 'MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI';
const CONNECT_FAILED = 'NIE UDALO SIE POLACZYC Z SERWEREM';

export function createApp({ storage, rng = Math.random, multiplayer = null }) {
  // Ostatni status fasady i ostatnie znane dane pokoju. Slot i obsadę czytamy
  // wyłącznie z lobby: `peer-gone` niesie slot gracza, KTÓRY ODSZEDŁ, więc
  // wzięcie go tutaj podmieniłoby graczowi jego własny numer.
  let status = { kind: 'idle' };
  let room = {
    code: '', peers: 0, slot: null, stageIndex: 0,
  };
  // Ekran obsłużony w poprzednim kroku. Zmiana ekranu przychodzi też spoza
  // `step` (status sesji), a zaległe akcje trzeba skasować, ZANIM zobaczy je
  // nowy ekran — stąd osobny licznik zamiast porównania w środku kroku.
  let handledScreen = 'title';

  const app = {
    screen: 'title',
    startStageIndex: 0,
    screenMs: 0,
    hiScore: storage.get(),
    state: null,
    menuIndex: 0,
    roomInput: '',
    errorMessage: '',
    rng,

    step(dtMs, input) {
      app.screenMs += dtMs;
      // Litery czytamy w każdym kroku, także poza ekranem kodu: inaczej „W"
      // i „S" z jazdy czołgiem czekałyby w kolejce na najbliższe wejście
      // do pokoju i same wpisałyby się w kod.
      const typed = input.consumeText();
      dropStaleActions(input);
      HANDLERS[app.screen](dtMs, input, typed);
      // Rekord musi nadążać za bieżącym wynikiem. `storage.set` zapisuje go
      // dopiero na koniec gry, a ekran podsumowania gracz ogląda po każdej
      // planszy — bez tego pokazywałby HI-SCORE, który dawno pobił.
      if (app.state && app.state.score > app.hiScore) app.hiScore = app.state.score;
      dropStaleActions(input);
    },

    view() {
      return {
        screen: app.screen,
        screenMs: app.screenMs,
        hiScore: app.hiScore,
        // W lobby o planszy decyduje serwer, nie lokalny wybór z tytułu.
        startStageNumber: (app.screen === 'lobby' ? room.stageIndex : app.startStageIndex) + 1,
        stageNumber: app.state ? stageNumber(app.state) : app.startStageIndex + 1,
        tally: app.state ? stageTally(app.state) : [],
        totalPoints: app.state ? totalPoints(app.state) : 0,
        score: app.state ? app.state.score : 0,
        // Tryb sieciowy pokazujemy tylko wtedy, gdy fasadę w ogóle wstrzyknięto.
        // O wsparciu przeglądarki mówi dopiero próba wejścia — inaczej gracz
        // nie dowiedziałby się, dlaczego trybu nie ma.
        hasMultiplayer: Boolean(multiplayer),
        menuIndex: app.menuIndex,
        roomCode: room.code,
        roomInput: app.roomInput,
        peers: room.peers,
        localSlot: room.slot,
        pausedBySlot: status.kind === 'paused' ? status.bySlot : null,
        errorMessage: app.errorMessage,
      };
    },
  };

  // Zmiana ekranu unieważnia całą kolejkę akcji: to, co w niej zostało,
  // wciskano patrząc jeszcze na poprzedni ekran. Cena jest świadoma — klawisz
  // wciśnięty w oknie jednej klatki tuż PO zmianie też przepada (kolejka nie ma
  // znaczników czasu), tak samo jak Enter dobity w chwili zejścia kurtyny.
  function dropStaleActions(input) {
    if (app.screen === handledScreen) return;
    for (const action of SCREEN_ACTIONS) input.consumeAction(action);
    handledScreen = app.screen;
  }

  function goTo(screen) {
    app.screen = screen;
    app.screenMs = 0;
  }

  // `menuIndex` obsługuje oba menu, a lista sieciowa ma o pozycję więcej niż
  // tytuł. Bez normalizacji tytuł stawał z indeksem 2: kursor rysował się przy
  // SOLO, ale `left` przesuwał go na MULTIPLAYER — lewo działało jak prawo.
  function goToTitle(menuIndex = app.menuIndex) {
    app.menuIndex = Math.min(Math.max(0, menuIndex), TITLE_ITEMS - 1);
    goTo('title');
  }

  function startSoloGame() {
    app.state = createGameState({
      stageIndex: app.startStageIndex,
      seed: (app.rng() * 2 ** 32) >>> 0,
    });
    goTo('curtain');
  }

  function stepTitle(dtMs, input) {
    if (input.consumeAction('up')) {
      app.startStageIndex = Math.max(0, app.startStageIndex - 1);
    }
    if (input.consumeAction('down')) {
      app.startStageIndex = Math.min(STAGE_COUNT - 1, app.startStageIndex + 1);
    }
    // Kursor tytułu chodzi w bok, bo pion od zawsze wybiera planszę startową —
    // i wybiera ją także dla pokoju, który zakłada host.
    if (multiplayer) {
      if (input.consumeAction('left')) app.menuIndex = Math.max(0, app.menuIndex - 1);
      if (input.consumeAction('right')) {
        app.menuIndex = Math.min(TITLE_ITEMS - 1, app.menuIndex + 1);
      }
    }
    if (!input.consumeAction('start')) return;
    if (multiplayer && app.menuIndex === 1) openMultiplayer();
    else startSoloGame();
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
    goToTitle();
  }

  // --- tryb sieciowy -------------------------------------------------------

  /**
   * Komendy fasady są jednostronne: odrzucenie znaczy tyle, że transport padł,
   * a to fasada zgłosi własnym statusem (`reconnecting` albo `error`). Bez tego
   * przechwycenia nieobsłużone odrzucenie poszłoby prosto w pętlę gry.
   */
  const send = (promise) => { void Promise.resolve(promise).catch(() => {}); };

  function fail(message) {
    app.errorMessage = message;
    goTo('multiplayer-error');
  }

  /** Wyjście z trybu sieciowego: fasada zwalnia sesję, kursor wraca na tytuł. */
  function leaveToTitle() {
    multiplayer.leave();
    // Dane pokoju umierają razem z sesją — następne wejście zaczyna od zera.
    room = {
      code: '', peers: 0, slot: null, stageIndex: 0,
    };
    // Gracz wraca tam, skąd wszedł — kursor zostaje na pozycji MULTIPLAYER.
    goToTitle(1);
  }

  function openMultiplayer() {
    if (!multiplayer.available) {
      fail(BROWSER_TOO_OLD);
      return;
    }
    app.menuIndex = 0;
    goTo('multiplayer');
  }

  /** Łączy i dopiero potem wysyła komendę pokoju — bez blokowania pętli. */
  function connectThen(action) {
    goTo('connecting');
    void multiplayer.connect()
      .then(action)
      .catch(() => {
        // Escape w trakcie łączenia zdążył już zabrać gracza gdzie indziej;
        // fasada w razie prawdziwej awarii sama publikuje status błędu z
        // własnym komunikatem, a ten tutaj jest ostatnią deską ratunku.
        if (app.screen === 'connecting') fail(CONNECT_FAILED);
      });
  }

  function moveMenu(input, count) {
    if (input.consumeAction('up')) app.menuIndex = Math.max(0, app.menuIndex - 1);
    if (input.consumeAction('down')) app.menuIndex = Math.min(count - 1, app.menuIndex + 1);
  }

  function stepMultiplayerMenu(dtMs, input) {
    moveMenu(input, MULTIPLAYER_ITEMS.length);
    if (input.consumeAction('back')) {
      goToTitle(1);
      return;
    }
    if (!input.consumeAction('start')) return;
    if (app.menuIndex === 0) {
      connectThen(() => multiplayer.createRoom(app.startStageIndex));
    } else if (app.menuIndex === 1) {
      app.roomInput = '';
      goTo('room-code');
    } else {
      goToTitle(1);
    }
  }

  function stepRoomCode(dtMs, input, typed) {
    if (input.consumeAction('back')) {
      goTo('multiplayer');
      return;
    }
    if (input.consumeAction('erase')) app.roomInput = app.roomInput.slice(0, -1);
    if (typed) app.roomInput = (app.roomInput + typed).slice(0, ROOM_CODE_LENGTH);
    if (!input.consumeAction('start') || app.roomInput.length !== ROOM_CODE_LENGTH) return;
    const code = app.roomInput;
    connectThen(() => multiplayer.joinRoom(code));
  }

  function stepConnecting(dtMs, input) {
    // Jedyne, co gracz może zrobić w trakcie łączenia, to zrezygnować.
    if (input.consumeAction('back')) leaveToTitle();
  }

  /** Życzenie zmiany planszy; ekran idzie dopiero za echem Room od serwera. */
  function requestStage(next) {
    const stageIndex = Math.min(STAGE_COUNT - 1, Math.max(0, next));
    if (stageIndex === room.stageIndex) return;
    send(multiplayer.setStage(stageIndex));
  }

  function stepLobby(dtMs, input) {
    if (input.consumeAction('back')) {
      leaveToTitle();
      return;
    }
    // Gość widzi kod i czeka: planszę ustawia i grę startuje wyłącznie host.
    if (room.slot !== 0) return;
    if (input.consumeAction('up')) requestStage(room.stageIndex - 1);
    if (input.consumeAction('down')) requestStage(room.stageIndex + 1);
    if (input.consumeAction('start') && room.peers === 2) send(multiplayer.start());
  }

  // Fasadowe `connect()` w trakcie backoffu porzuca grę bezpowrotnie, więc ten
  // ekran NIE MA prawa oferować „połącz ponownie". Dozwolona jest wyłącznie
  // jawna rezygnacja; o powrót do gry walczy sama fasada.
  function stepReconnecting(dtMs, input) {
    if (input.consumeAction('back')) leaveToTitle();
  }

  function stepPeerGone(dtMs, input) {
    if (input.consumeAction('back')) {
      leaveToTitle();
      return;
    }
    if (input.consumeAction('start')) send(multiplayer.continueSolo());
  }

  function stepCoopPlaying(dtMs, input) {
    // Escape w ogniu walki niczego nie porzuca — wyjście prowadzi przez pauzę.
    if (input.consumeAction('start')) send(multiplayer.togglePause());
  }

  // Wznowienie idzie przez TogglePause także wtedy, gdy drugi gracz odszedł na
  // stałe: serwer dopuszcza w tej sytuacji TogglePause, a ContinueSolo już nie.
  function stepCoopPaused(dtMs, input) {
    if (input.consumeAction('back')) {
      leaveToTitle();
      return;
    }
    if (input.consumeAction('start')) send(multiplayer.togglePause());
  }

  /** Podsumowanie planszy zdejmuje serwer własnym StageStart — my tylko czekamy. */
  function stepCoopCleared(dtMs, input) {
    if (input.consumeAction('back')) leaveToTitle();
  }

  function stepCoopGameOver(dtMs, input) {
    if (input.consumeAction('start') || input.consumeAction('back')) leaveToTitle();
  }

  function stepMultiplayerError(dtMs, input) {
    if (input.consumeAction('start') || input.consumeAction('back')) leaveToTitle();
  }

  const HANDLERS = {
    title: stepTitle,
    curtain: stepCurtain,
    playing: stepPlaying,
    paused: stepPaused,
    cleared: stepCleared,
    gameover: stepGameOver,
    multiplayer: stepMultiplayerMenu,
    'room-code': stepRoomCode,
    connecting: stepConnecting,
    lobby: stepLobby,
    reconnecting: stepReconnecting,
    'peer-gone': stepPeerGone,
    'coop-playing': stepCoopPlaying,
    'coop-paused': stepCoopPaused,
    'coop-cleared': stepCoopCleared,
    'coop-gameover': stepCoopGameOver,
    'multiplayer-error': stepMultiplayerError,
  };

  // Ekran jest tylko odbiciem statusu fasady: to ona pilnuje, że `peer-gone`
  // nigdy nie wypiera `gameover`, i to ona decyduje o powrocie do gry po
  // reconnekcie. Maszyna ekranów nie ma własnej ścieżki, która mogłaby ten
  // porządek odwrócić.
  function onStatus(next) {
    status = next;
    if (next.kind === 'lobby') {
      room = {
        code: next.code, peers: next.peers, slot: next.slot, stageIndex: next.stageIndex,
      };
    }
    if (next.kind === 'error') app.errorMessage = next.message ?? 'BLAD MULTIPLAYER';
    const screen = ONLINE_SCREEN[next.kind];
    if (!screen || SOLO_SCREENS.has(app.screen) || app.screen === screen) return;
    goTo(screen);
  }

  if (multiplayer) multiplayer.subscribe(onStatus);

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
//     startowej i przypomnienie o wyciszeniu;
//   * w wersji z trybem sieciowym w wierszu START stoi obok druga pozycja,
//     MULTIPLAYER. Obie są wyborem poziomym, więc kursor jeździ między nimi
//     w bok — pion należy do wyboru planszy startowej.
const TITLE_TOP_Y = 16;
const TITLE_ROMAN_X = 16;
const TITLE_LOGO = { x: 28, y: 40 };
const TITLE_MENU_X = 88;
const TITLE_MENU_Y = 128;
const TITLE_MENU_STEP = 16;
const TITLE_CURSOR = { x: 64, y: 124 };
// Druga kolumna wiersza START: za napisem „START" (kończy się na 128) zostaje
// jeszcze kafel odstępu na kursor, a „MULTIPLAYER" domyka się na 248.
const TITLE_ONLINE_X = 160;
/** O tyle kursor-czołg wyprzedza swój napis. */
const TITLE_CURSOR_GAP = TITLE_MENU_X - TITLE_CURSOR.x;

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

// --- układ ekranów sieciowych ------------------------------------------------
// Tych ekranów oryginał nie ma — nie ma czego zdejmować z referencji. Trzymamy
// się rytmu ekranu tytułowego (tytuł u góry, pozycje co 16 px), żeby menu pokoju
// wyglądało jak z tej samej gry. Font ma wyłącznie wielkie litery ASCII, cyfry
// i myślnik, więc wszystkie napisy są bez polskich znaków.
const MENU = {
  titleY: 40, itemX: 72, itemY: 88, itemStep: 16, cursorX: 48,
};

/** Ile znaków mieści się w kadrze — dłuższy komunikat trzeba złamać. */
const MENU_COLUMNS = Math.floor(CANVAS_W / GLYPH_PX);

// Podsumowanie planszy online: dwie kolumny obok siebie, po jednej na slot.
const COOP_TALLY = {
  stageY: 24, columnX: [32, 144], headerY: 48, totalY: 64, rowY: 88, rowStep: 16,
};

/** Nazwy rodzajów czołgów w kolejności indeksów protokołu. */
const TANK_KINDS = ['PLAYER', 'BASIC', 'FAST', 'POWER', 'ARMOR'];

/** Łamie komunikat na słowach; słowo dłuższe niż wiersz tniemy twardo. */
function wrapText(text, columns) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(' ').filter(Boolean)) {
    if (!line) line = word;
    else if (line.length + 1 + word.length <= columns) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
    while (line.length > columns) {
      lines.push(line.slice(0, columns));
      line = line.slice(columns);
    }
  }
  if (line) lines.push(line);
  return lines;
}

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

  function clearFrame() {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  }

  // Wspólny szkielet ekranów sieciowych: nagłówek i kolumna pozycji, opcjonalnie
  // z kursorem-czołgiem przy wybranej — tym samym, co na ekranie tytułowym.
  function drawMenu(title, items, selected = -1) {
    clearFrame();
    centeredText(title, MENU.titleY, { color: 'red' });
    items.forEach((item, index) => {
      const y = MENU.itemY + index * MENU.itemStep;
      sheet.text(ctx, item, MENU.itemX, y);
      if (index === selected) sheet.draw(ctx, 'player-0-a', MENU.cursorX, y - 4, DIR.RIGHT);
    });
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

      sheet.text(ctx, 'START', TITLE_MENU_X, TITLE_MENU_Y);
      sheet.text(ctx, `STAGE ${view.startStageNumber}`, TITLE_MENU_X, TITLE_MENU_Y + TITLE_MENU_STEP);
      sheet.text(ctx, 'M MUTE', TITLE_MENU_X, TITLE_MENU_Y + 2 * TITLE_MENU_STEP);
      // Druga pozycja istnieje tylko w wersji z trybem sieciowym; bez fasady
      // ekran zostaje piksel w piksel taki, jak był. Stoi w wierszu START, bo
      // wybór między nimi jest poziomy — inaczej kursor skakałby o trzy wiersze
      // w dół po strzałce w bok i nic by tego nie zapowiadało.
      if (view.hasMultiplayer) {
        sheet.text(ctx, 'MULTIPLAYER', TITLE_ONLINE_X, TITLE_MENU_Y);
      }
      // Kursor stoi przy pierwszej pozycji, dokładnie jak w oryginale przy „1 PLAYER".
      const online = view.hasMultiplayer && view.menuIndex === 1;
      sheet.draw(ctx, 'player-0-a', (online ? TITLE_ONLINE_X : TITLE_MENU_X) - TITLE_CURSOR_GAP,
        TITLE_CURSOR.y, DIR.RIGHT);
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
      centeredFieldText('PAUSE', FIELD_PX / 2 - 4, { color: 'red' });
      // W co-opie pauzę może wcisnąć każdy — bez tej linii drugi gracz nie wie,
      // czy to on wstrzymał grę, czy kolega.
      if (view.pausedBySlot === 0 || view.pausedBySlot === 1) {
        centeredFieldText(`${view.pausedBySlot + 1}P`, FIELD_PX / 2 + 8, { color: 'red' });
      }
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

    // --- ekrany trybu sieciowego -------------------------------------------

    drawMultiplayer(view) {
      drawMenu('MULTIPLAYER', MULTIPLAYER_ITEMS, view.menuIndex);
    },

    // Puste pola kodu rysujemy myślnikami — gracz widzi, ile znaków zostało.
    drawRoomCode(view) {
      drawMenu('KOD POKOJU', [view.roomInput.padEnd(ROOM_CODE_LENGTH, '-')]);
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

    // Świadomie bez żadnej akcji: `connect()` w trakcie backoffu porzuciłby grę
    // bezpowrotnie, a o powrót do slotu walczy sama fasada sesji.
    drawReconnecting() {
      drawMenu('UTRACONO POLACZENIE', ['PROBA POWROTU']);
    },

    drawPeerGone() {
      drawMenu('GRACZ ODSZEDL', ['ENTER GRAJ SOLO', 'ESC MENU']);
    },

    drawMultiplayerError(view) {
      clearFrame();
      centeredText('BLAD MULTIPLAYER', MENU.titleY, { color: 'red' });
      // Komunikaty fasady bywają dłuższe niż kadr, więc łamiemy je na słowach
      // i centrujemy zamiast dosuwać do kolumny pozycji.
      const lines = wrapText(view.errorMessage, MENU_COLUMNS);
      lines.forEach((line, index) => centeredText(line, MENU.itemY + index * MENU.itemStep));
      centeredText('ESC MENU', MENU.itemY + (lines.length + 1) * MENU.itemStep);
    },

    // Podsumowanie planszy w co-opie: kolumna na slot, w niej suma punktów i
    // wiersze „ile sztuk którego czołgu". Wiersze przychodzą wprost z serwera.
    drawCoopCleared(coop) {
      clearFrame();
      centeredText(`STAGE ${coop.stageNumber}`, COOP_TALLY.stageY);
      for (const column of coop.tally) {
        const x = COOP_TALLY.columnX[column.slot] ?? COOP_TALLY.columnX[0];
        sheet.text(ctx, `${column.slot + 1}P`, x, COOP_TALLY.headerY, { color: 'red' });
        sheet.text(ctx, String(column.total), x, COOP_TALLY.totalY, { color: 'orange' });
        column.tally.forEach((row, index) => {
          sheet.text(ctx, `${row.count} ${TANK_KINDS[row.kind] ?? row.kind}`,
            x, COOP_TALLY.rowY + index * COOP_TALLY.rowStep);
        });
      }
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
