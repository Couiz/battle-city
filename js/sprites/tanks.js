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

export const TANK_BITMAPS = Object.fromEntries(Object.entries(TANK_COLORS).flatMap(([key, colors]) => [
  [`${key}-a`, paintTank(TANK_A, colors)],
  [`${key}-b`, paintTank(TANK_B, colors)],
]));
