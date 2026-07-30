// Pocisk z oryginału: `sheet.png` (skala 1), cztery osobne rysunki obok siebie
// w wierszu y=102 — góra (323,102), lewo (330,102), dół (339,102), prawo (346,102).
// Kształt to 3x4 (pion) / 4x3 (poziom) pikseli w kolorze #adadad, a nie kwadrat 4x4:
//   góra  '.4.'   prawo  '444.'
//         '444'          '4444'
//         '444'          '444.'
//         '444'
// Kanwa ma 4x4, bo `BULLET_PX = 4` to rozmiar kolizji i się nie zmienia.
// Wpasowanie w kanwę wyliczone tak, żeby czubek pocisku leżał dokładnie na lufie:
// pocisk startuje w `rect.x = tank.x + 6` (pion), a lufa czołgu to kolumna 7
// bitmapy czołgu — czyli kolumna 1 kanwy; analogicznie w poziomie lufa to wiersz 7,
// czyli wiersz 1 kanwy. Zgadza się to co do piksela ze zrzutem `hg101-nes06.png`,
// gdzie czołg gracza stoi na x=96, a jego pocisk zajmuje kolumny 102..104.
const BULLET_UP = ['.4..', '444.', '444.', '444.'];
const BULLET_RIGHT = ['444.', '4444', '444.', '....'];
const BULLET_DOWN = ['444.', '444.', '444.', '.4..'];
const BULLET_LEFT = ['.444', '4444', '.444', '....'];

const SHIELD_0 = [
  '.3.3.3.3.3.3.3..', '3..............3', '.3............3.',
  '3..............3', '.3............3.', '3..............3',
  '.3............3.', '3..............3', '.3............3.',
  '3..............3', '.3............3.', '3..............3',
  '.3............3.', '3..............3', '.3............3.',
  '.3.3.3.3.3.3.3..',
];
const SHIELD_1 = SHIELD_0.map((row) => row.split('').map((c) => (c === '3' ? 'b' : c)).join(''));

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

// Pocisk ma w oryginale własny rysunek na każdy kierunek (czubek zawsze z przodu),
// więc trafia do DIRECTIONAL, a nie do BITMAPS: [góra, prawo, dół, lewo] zgodnie z DIR.
export const BULLET_DIRECTIONAL = {
  bullet: [BULLET_UP, BULLET_RIGHT, BULLET_DOWN, BULLET_LEFT],
};

export const EFFECT_BITMAPS = {
  'shield-0': SHIELD_0,
  'shield-1': SHIELD_1,
  'hud-enemy': HUD_ENEMY,
  'boom-0': BOOM_0,
  'boom-1': BOOM_1,
  'boom-2': BOOM_2,
  'bigboom-0': scale2x(BOOM_1),
  'bigboom-1': scale2x(BOOM_2),
};
