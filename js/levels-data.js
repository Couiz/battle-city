// Mapy plansz. Jeden znak = jedna komórka 8×8 px.
// '#' cegła, '@' stal, '~' woda, '%' las, '-' lód, 'E' baza, ' ' puste.
export const STAGE_MAPS = [
  // Plansza 1
  [
    '                          ',
    '                          ',
    '    ##    ##    ##    ##  ',
    '    ##    ##    ##    ##  ',
    '    ##    ##    ##    ##  ',
    '    ##    ##    ##    ##  ',
    '    ##    ##    ##    ##  ',
    '    ##    ##    ##    ##  ',
    '    ##    ##    ##    ##  ',
    '    ##    ##    ##    ##  ',
    '                          ',
    '                          ',
    '    ##    ######    ##    ',
    '    ##    ######    ##    ',
    '    ##              ##    ',
    '    ##              ##    ',
    '    ##    ##  ##    ##    ',
    '    ##    ##  ##    ##    ',
    '    ##    ##  ##    ##    ',
    '    ##    ##  ##    ##    ',
    '          ##  ##          ',
    '          ##  ##          ',
    '                          ',
    '          ######          ',
    '          ##EE##          ',
    '          ##EE##          ',
  ].join('\n'),
];

// Mieszanka 20 wrogów na planszę. Suma każdej mieszanki musi wynosić 20.
export const STAGE_ENEMY_MIX = [
  { basic: 18, fast: 2, power: 0, armor: 0 },   // plansza 1
];
