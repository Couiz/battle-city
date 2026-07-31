import {
  STAGE_COUNT, CURTAIN_MS, CLEARED_HOLD_MS, GAMEOVER_MS,
  CANVAS_W, CANVAS_H, FIELD_PX, KILL_POINTS, PAUSE_BLINK_MS, GLYPH_PX,
} from './constants.js';
import { createGameState, tick, startStage, stageNumber, stageTally, totalPoints } from './game.js';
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
      app.state = createGameState({ stageIndex: app.startStageIndex, rng: app.rng });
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

  return {
    drawTitle(view) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      centeredText('TANK 1990', 40);
      centeredText(`HI-SCORE ${view.hiScore}`, 70);
      centeredText(`STAGE ${view.startStageNumber}`, 100);
      centeredText('UP DOWN SELECT', 130);
      centeredText('ENTER START', 145);
      centeredText('M MUTE', 160);
    },

    // Kurtyna: dwie szare zasłony zjeżdżają się przez pierwszą połowę czasu
    // i zostają zamknięte do końca — numer planszy pokazujemy po domknięciu.
    // (Rozjeżdżania się nie ma; ekran po prostu ustępuje miejsca rozgrywce.)
    drawCurtain(view, curtainMs) {
      const half = CANVAS_H / 2;
      const progress = Math.min(1, view.screenMs / (curtainMs / 2));
      const cover = view.screenMs < curtainMs / 2 ? progress : 1;
      ctx.fillStyle = ink('darkGray');
      ctx.fillRect(0, 0, CANVAS_W, half * cover);
      ctx.fillRect(0, CANVAS_H - half * cover, CANVAS_W, half * cover);
      if (cover >= 1) centeredText(`STAGE ${view.stageNumber}`, half - 4);
    },

    drawPause(view) {
      if (Math.floor(view.screenMs / PAUSE_BLINK_MS) % 2 === 0) return;
      centeredFieldText('PAUSE', FIELD_PX / 2 - 4);
    },

    drawCleared(view) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      centeredText('HI-SCORE', 16);
      centeredText(String(view.hiScore), 28);
      centeredText(`STAGE ${view.stageNumber}`, 48);
      let y = 72;
      for (const row of view.tally) {
        // Kolumny przesunięte razem z całym ekranem, który urósł z 208 do 256 px
        // (docelowy układ podsumowania wg oryginału robi Task 10).
        sheet.text(ctx, `${row.points}`.padStart(5, ' '), 64, y);
        sheet.text(ctx, `PTS ${row.count} X ${KILL_POINTS[row.kind]}`, 116, y);
        y += 20;
      }
      centeredText(`TOTAL ${view.totalPoints}`, y + 8);
    },

    drawGameOver(view, gameOverMs) {
      // Napis wjeżdża z dołu ekranu.
      const from = FIELD_PX;
      const to = FIELD_PX / 2 - 4;
      const progress = Math.min(1, view.screenMs / (gameOverMs / 2));
      centeredFieldText('GAME OVER', Math.round(from + (to - from) * progress));
    },
  };
}
