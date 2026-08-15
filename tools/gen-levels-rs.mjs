// Generuje crates/tank-core/src/levels_data.rs z js/levels-data.js.
// Uruchamiaj po każdej zmianie danych plansz: node tools/gen-levels-rs.mjs
import { writeFileSync } from 'node:fs';
import { STAGE_MAPS, STAGE_ENEMY_MIX } from '../js/levels-data.js';

const maps = STAGE_MAPS.map((map, index) =>
  `    // Plansza ${index + 1}\n    "${map.replaceAll('\n', '\\n')}",`,
).join('\n');

const mixes = STAGE_ENEMY_MIX.map((mix) => {
  const pairs = Object.entries(mix)
    .map(([kind, count]) => `("${kind}", ${count})`)
    .join(', ');
  return `    &[${pairs}],`;
}).join('\n');

const output = `//! PLIK GENEROWANY przez tools/gen-levels-rs.mjs — nie edytuj ręcznie.
//! Źródłem prawdy jest js/levels-data.js.

pub static STAGE_MAPS: [&str; ${STAGE_MAPS.length}] = [
${maps}
];

/// Pary (rodzaj, liczba) w kolejności kluczy z obiektu JS — buildQueue
/// iteruje Object.entries, więc kolejność wpływa na wynik tasowania.
pub static STAGE_ENEMY_MIX: [&[(&str, u32)]; ${STAGE_ENEMY_MIX.length}] = [
${mixes}
];
`;

writeFileSync(new URL('../crates/tank-core/src/levels_data.rs', import.meta.url), output);
console.log(`zapisano ${STAGE_MAPS.length} plansz`);
