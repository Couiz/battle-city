// Paleta w duchu NES. Indeks w bitmapach zapisywany jest w systemie 36:
// 0-9 to indeksy 0-9, 'a' to 10 itd. Kropka oznacza piksel przezroczysty.
export const PALETTE = [
  '#000000', // 0 czarny
  '#e7c25b', // 1 żółty korpus gracza
  '#a67c23', // 2 ciemny żółty
  '#ffffff', // 3 biały
  '#adadad', // 4 szary jasny
  '#6b6b6b', // 5 szary ciemny
  '#b53121', // 6 czerwony
  '#7d1f14', // 7 ciemna czerwień
  '#2c7f2c', // 8 zielony
  '#1c4f1c', // 9 ciemna zieleń
  '#3050c8', // a niebieski
  '#8fd8ff', // b błękit
  '#d8a058', // c cegła jasna
  '#8b4513', // d cegła ciemna
];

export function bitmapSize(bitmap) {
  return { w: bitmap[0].length, h: bitmap.length };
}

// Obrót o wielokrotność 90° zgodnie z ruchem wskazówek zegara.
export function rotateBitmap(bitmap, quarterTurns) {
  let result = bitmap;
  const turns = ((quarterTurns % 4) + 4) % 4;
  for (let i = 0; i < turns; i += 1) {
    const { w, h } = bitmapSize(result);
    const next = [];
    for (let x = 0; x < w; x += 1) {
      let row = '';
      for (let y = h - 1; y >= 0; y -= 1) row += result[y][x];
      next.push(row);
    }
    result = next;
  }
  return result;
}

export function drawBitmap(ctx, bitmap, ox, oy) {
  bitmap.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      const char = row[x];
      if (char === '.') continue;
      ctx.fillStyle = PALETTE[parseInt(char, 36)];
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  });
}

const TILES = {
  'tile-brick': [
    'cccccccc', 'cddccddc', 'cccccccc', 'ddccddcc',
    'cccccccc', 'cddccddc', 'cccccccc', 'ddccddcc',
  ],
  'tile-steel': [
    '44444444', '43333334', '43555534', '43533534',
    '43533534', '43555534', '43333334', '44444444',
  ],
  'tile-water-0': [
    'aaaaaaaa', 'abbaaaaa', 'aaaabbaa', 'aaaaaaaa',
    'aaaaaaaa', 'aabbaaaa', 'aaaaaabb', 'aaaaaaaa',
  ],
  'tile-water-1': [
    'aaaaaaaa', 'aaaabbaa', 'abbaaaaa', 'aaaaaaaa',
    'aaaaaaaa', 'aaaaaabb', 'aabbaaaa', 'aaaaaaaa',
  ],
  'tile-forest': [
    '89898989', '98989898', '89898989', '98989898',
    '89898989', '98989898', '89898989', '98989898',
  ],
  'tile-ice': [
    'bbbbbbbb', 'b333bbbb', 'bbbbbbbb', 'bbbb333b',
    'bbbbbbbb', 'b333bbbb', 'bbbbbbbb', 'bbbb333b',
  ],
};

const BULLET = ['.33.', '3333', '3333', '.33.'];

// Orzeł: głowa z dziobem (żółty), przewężona szyja, rozpostarte skrzydła
// (z przerwą pośrodku, żeby sylwetka czytała się jako skrzydła a nie
// jednolity trójkąt) i zwężający się ku dołowi tułów/ogon.
const EAGLE = [
  '................',
  '.......55.......',
  '......5335......',
  '.....533335.....',
  '.....543345.....',
  '.......11.......',
  '.....543345.....',
  '...5433333345...',
  '.5433......3345.',
  '543..........345',
  '......5335......',
  '.....543345.....',
  '.....543345.....',
  '......5335......',
  '......5335......',
  '.......33.......',
];

// Wrak orła: ta sama sylwetka co EAGLE, ale przemalowana na szarości/czerń
// (biel i dziób spalone), z wybitymi ubytkami i odłamkami leżącymi obok
// głównej bryły - żeby czytało się jako zniszczenie tego samego godła.
const EAGLE_DEAD = [
  '................',
  '................',
  '.....0.440......',
  '.....044440.....',
  '.....054450.....',
  '.......00.......',
  '.....054450.....',
  '...0544444450...',
  '.0.44......44.0.',
  '055..........450',
  '......0440...4..',
  '.....0.44505....',
  '....0054450.....',
  '......044.......',
  '.......440......',
  '.......44.......',
];

const SHIELD_0 = [
  '.3.3.3.3.3.3.3..', '3..............3', '.3............3.',
  '3..............3', '.3............3.', '3..............3',
  '.3............3.', '3..............3', '.3............3.',
  '3..............3', '.3............3.', '3..............3',
  '.3............3.', '3..............3', '.3............3.',
  '.3.3.3.3.3.3.3..',
];
const SHIELD_1 = SHIELD_0.map((row) => row.split('').map((c) => (c === '3' ? 'b' : c)).join(''));

// Szablon czołgu: 'B' korpus, 'D' ciemny detal korpusu, 'T' gąsienice.
const TANK_A = [
  '..T........T....', '.TBT......TBT...', '.TBT.DDDD.TBT...',
  '.TBT.DBBD.TBT...', '.TBTDDBBDDTBT...', '.TBTDBBBBDTBT...',
  '.TBTDBBBBDTBT...', '.TBTDBBBBDTBT...', '.TBTDDBBDDTBT...',
  '.TBT.DBBD.TBT...', '.TBT.DBBD.TBT...', '.TBT.DDDD.TBT...',
  '.TBT......TBT...', '..T........T....', '................',
  '................',
].map((row) => row.padEnd(16, '.').slice(0, 16));

const TANK_B = TANK_A.map((row) => row.split('')
  .map((c, i) => (c === 'T' && i % 2 === 0 ? 'D' : c)).join(''));

// Kolory: [korpus, detal, gąsienice] jako indeksy palety w systemie 36.
const TANK_COLORS = {
  'player-0': ['1', '2', '4'],
  'player-1': ['1', '2', '3'],
  'player-2': ['1', '3', '4'],
  'player-3': ['3', '1', '4'],
  'enemy-basic': ['4', '5', '4'],
  'enemy-fast': ['b', 'a', '4'],
  'enemy-power': ['8', '9', '4'],
  'enemy-armor': ['6', '7', '4'],
};

function paintTank(template, [body, detail, tread]) {
  return template.map((row) => row.split('')
    .map((c) => ({ B: body, D: detail, T: tread }[c] ?? c)).join(''));
}

// Bonusy: ramka + symbol. Symbol to dokładnie 10 wierszy po 10 znaków,
// wstawianych w środek ramki 16×16 przez buildPowerup.
const POWERUP_SYMBOLS = {
  star: [
    '....11....', '...1111...', '1111111111', '.11111111.', '..111111..',
    '.11.11.11.', '11.....11.', '..........', '..........', '..........',
  ],
  grenade: [
    '....55....', '...5555...', '..555555..', '..555555..', '..555555..',
    '...5555...', '....55....', '..........', '..........', '..........',
  ],
  helmet: [
    '..333333..', '.33333333.', '3333333333', '3300000033', '3000000003',
    '..........', '..........', '..........', '..........', '..........',
  ],
  clock: [
    '..333333..', '.33000033.', '3300330033', '3300330033', '3300333333',
    '3300000033', '.33000033.', '..333333..', '..........', '..........',
  ],
  shovel: [
    '....44....', '....44....', '....44....', '...4444...', '..444444..',
    '..444444..', '...4444...', '..........', '..........', '..........',
  ],
  tank: [
    '.4......4.', '.4.4444.4.', '.4.4444.4.', '.4.4444.4.', '.4.4444.4.',
    '.4......4.', '..........', '..........', '..........', '..........',
  ],
};

function buildPowerup(symbol) {
  const rows = [];
  rows.push('6'.repeat(16));
  rows.push(`6${'0'.repeat(14)}6`);
  rows.push(`60${'3'.repeat(12)}06`);
  for (const line of symbol) {
    rows.push(`603${line.padEnd(10, '.')}306`);
  }
  rows.push(`60${'3'.repeat(12)}06`);
  rows.push(`6${'0'.repeat(14)}6`);
  rows.push('6'.repeat(16));
  return rows.slice(0, 16).map((r) => r.padEnd(16, '6').slice(0, 16));
}

const BOOM_0 = [
  '................', '................', '................',
  '................', '.......66.......', '......6116......',
  '.....611116.....', '.....611116.....', '.....611116.....',
  '......6116......', '.......66.......', '................',
  '................', '................', '................', '................',
];
const BOOM_1 = [
  '................', '................', '.......66.......',
  '......6666......', '....66111166....', '...6611111166...',
  '..661111111166..', '..661111111166..', '..661111111166..',
  '...6611111166...', '....66111166....', '......6666......',
  '.......66.......', '................', '................', '................',
];
const BOOM_2 = [
  '................', '.....6....6.....', '..6..6633..6..6.',
  '...66633113666..', '..6663111113666.', '.66311111111136.',
  '.63111111111136.', '.63111111111136.', '.63111111111136.',
  '.66311111111136.', '..6663111113666.', '...66633113666..',
  '..6..6633..6..6.', '.....6....6.....', '................', '................',
];

function scale2x(bitmap) {
  return bitmap.flatMap((row) => {
    const doubled = row.split('').map((c) => c + c).join('');
    return [doubled, doubled];
  });
}

// Ikona wroga w HUD: 12×8 px, uproszczony czołg widziany z góry.
const HUD_ENEMY = [
  '..44....44..',
  '.4444444444.',
  '.4444444444.',
  '.44..44..44.',
  '.4444444444.',
  '..44444444..',
  '..44....44..',
  '............',
];

const FONT = {
  A: '.###./#...#/#...#/#####/#...#/#...#/#...#',
  B: '####./#...#/####./#...#/#...#/#...#/####.',
  C: '.###./#...#/#..../#..../#..../#...#/.###.',
  D: '####./#...#/#...#/#...#/#...#/#...#/####.',
  E: '#####/#..../#..../####./#..../#..../#####',
  F: '#####/#..../#..../####./#..../#..../#....',
  G: '.###./#...#/#..../#.###/#...#/#...#/.###.',
  H: '#...#/#...#/#...#/#####/#...#/#...#/#...#',
  I: '#####/..#../..#../..#../..#../..#../#####',
  J: '..###/...#./...#./...#./...#./#..#./.##..',
  K: '#...#/#..#./#.#../##.../#.#../#..#./#...#',
  L: '#..../#..../#..../#..../#..../#..../#####',
  M: '#...#/##.##/#.#.#/#...#/#...#/#...#/#...#',
  N: '#...#/##..#/#.#.#/#..##/#...#/#...#/#...#',
  O: '.###./#...#/#...#/#...#/#...#/#...#/.###.',
  P: '####./#...#/#...#/####./#..../#..../#....',
  Q: '.###./#...#/#...#/#...#/#.#.#/#..#./.##.#',
  R: '####./#...#/#...#/####./#.#../#..#./#...#',
  S: '.####/#..../#..../.###./....#/....#/####.',
  T: '#####/..#../..#../..#../..#../..#../..#..',
  U: '#...#/#...#/#...#/#...#/#...#/#...#/.###.',
  V: '#...#/#...#/#...#/#...#/#...#/.#.#./..#..',
  W: '#...#/#...#/#...#/#...#/#.#.#/##.##/#...#',
  X: '#...#/#...#/.#.#./..#../.#.#./#...#/#...#',
  Y: '#...#/#...#/.#.#./..#../..#../..#../..#..',
  Z: '#####/....#/...#./..#../.#.../#..../#####',
  0: '.###./#...#/#..##/#.#.#/##..#/#...#/.###.',
  1: '..#../.##../#.#../..#../..#../..#../#####',
  2: '.###./#...#/....#/...#./..#../.#.../#####',
  3: '####./....#/....#/.###./....#/....#/####.',
  4: '#...#/#...#/#...#/#####/....#/....#/....#',
  5: '#####/#..../####./....#/....#/#...#/.###.',
  6: '..##./.#.../#..../####./#...#/#...#/.###.',
  7: '#####/....#/...#./..#../.#.../.#.../.#...',
  8: '.###./#...#/#...#/.###./#...#/#...#/.###.',
  9: '.###./#...#/#...#/.####/....#/...#./.##..',
  '-': '...../...../...../#####/...../...../.....',
};

function buildGlyph(pattern) {
  return pattern.split('/').map((row) => row.replace(/#/g, '3').padEnd(5, '.').slice(0, 5));
}

export const BITMAPS = {
  ...TILES,
  bullet: BULLET,
  eagle: EAGLE,
  'eagle-dead': EAGLE_DEAD,
  'shield-0': SHIELD_0,
  'shield-1': SHIELD_1,
  'hud-enemy': HUD_ENEMY,
  'boom-0': BOOM_0,
  'boom-1': BOOM_1,
  'boom-2': BOOM_2,
  'bigboom-0': scale2x(BOOM_1),
  'bigboom-1': scale2x(BOOM_2),
  ...Object.fromEntries(Object.entries(TANK_COLORS).flatMap(([key, colors]) => [
    [`${key}-a`, paintTank(TANK_A, colors)],
    [`${key}-b`, paintTank(TANK_B, colors)],
  ])),
  ...Object.fromEntries(Object.entries(POWERUP_SYMBOLS)
    .map(([key, symbol]) => [`powerup-${key}`, buildPowerup(symbol)])),
  ...Object.fromEntries(Object.entries(FONT)
    .map(([char, pattern]) => [`glyph-${char}`, buildGlyph(pattern)])),
};

// Renderuje wszystkie bitmapy (w czterech obrotach) na jeden offscreen canvas,
// żeby w pętli gry rysować gotowe piksele zamiast pojedynczych fillRect.
export function buildSpriteSheet(createCanvas) {
  const frames = new Map();
  let x = 0;
  let height = 0;
  const layout = [];
  for (const [name, bitmap] of Object.entries(BITMAPS)) {
    for (let turns = 0; turns < 4; turns += 1) {
      const rotated = rotateBitmap(bitmap, turns);
      const { w, h } = bitmapSize(rotated);
      layout.push({ key: `${name}#${turns}`, bitmap: rotated, x, w, h });
      frames.set(`${name}#${turns}`, { x, y: 0, w, h });
      x += w;
      height = Math.max(height, h);
    }
  }
  const canvas = createCanvas(x, height);
  const ctx = canvas.getContext('2d');
  for (const entry of layout) drawBitmap(ctx, entry.bitmap, entry.x, 0);
  return {
    canvas,
    frames,
    draw(target, name, dx, dy, quarterTurns = 0) {
      const frame = frames.get(`${name}#${((quarterTurns % 4) + 4) % 4}`);
      if (!frame) throw new Error(`nieznany sprite: ${name}`);
      target.drawImage(canvas, frame.x, frame.y, frame.w, frame.h, dx, dy, frame.w, frame.h);
    },
    text(target, string, dx, dy, spacing = 1) {
      let cursor = dx;
      for (const char of string.toUpperCase()) {
        if (char === ' ') { cursor += 5 + spacing; continue; }
        this.draw(target, `glyph-${char}`, cursor, dy);
        cursor += 5 + spacing;
      }
    },
  };
}
