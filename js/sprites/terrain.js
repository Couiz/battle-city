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

export const TERRAIN_BITMAPS = {
  ...TILES,
  eagle: EAGLE,
  'eagle-dead': EAGLE_DEAD,
};
