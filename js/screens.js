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
export const SCREEN_ACTIONS = ['start', 'up', 'down'];

export function createApp({ storage, rng = Math.random }) {
  const app = {
    screen: 'title',
    startStageIndex: 0,
    screenMs: 0,
    hiScore: storage.get(),
    state: null,
    rng,

    step(dtMs, input) {
      app.screenMs += dtMs;
      const from = app.screen;
      const handlers = {
        title: stepTitle, curtain: stepCurtain, playing: stepPlaying,
        paused: stepPaused, cleared: stepCleared, gameover: stepGameOver,
      };
      handlers[app.screen](dtMs, input);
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

    view() {
      return {
        screen: app.screen,
        screenMs: app.screenMs,
        hiScore: app.hiScore,
        startStageNumber: app.startStageIndex + 1,
        stageNumber: app.state ? stageNumber(app.state) : app.startStageIndex + 1,
        tally: app.state ? stageTally(app.state) : [],
        totalPoints: app.state ? totalPoints(app.state) : 0,
        score: app.state ? app.state.score : 0,
      };
    },
  };

  function goTo(screen) {
    app.screen = screen;
    app.screenMs = 0;
  }

  function stepTitle(dtMs, input) {
    if (input.consumeAction('up')) {
      app.startStageIndex = Math.max(0, app.startStageIndex - 1);
    }
    if (input.consumeAction('down')) {
      app.startStageIndex = Math.min(STAGE_COUNT - 1, app.startStageIndex + 1);
    }
    if (input.consumeAction('start')) {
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
const TITLE_MENU_X = 88;
const TITLE_MENU_Y = 128;
const TITLE_MENU_STEP = 16;
const TITLE_CURSOR = { x: 64, y: 124 };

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
      // Kursor stoi przy pierwszej pozycji, dokładnie jak w oryginale przy „1 PLAYER".
      sheet.draw(ctx, 'player-0-a', TITLE_CURSOR.x, TITLE_CURSOR.y, DIR.RIGHT);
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
