// Bufor migawek: świat obcych rysujemy z opóźnieniem `delayMs`, żeby zawsze
// mieć dwie próbki do interpolacji i nigdy nie ekstrapolować. Datagramy gubią
// się i spóźniają, więc bufor przyjmuje wyłącznie ticki rosnące — spóźniona
// starsza migawka cofnęłaby świat o kilka klatek, co widać jako szarpnięcie.

const lerp = (a, b, t) => a + (b - a) * t;

/** Encje protokołu są płaskie, więc kopia pól wystarcza za kopię głęboką. */
const copyList = (list) => list.map((item) => ({ ...item }));

/**
 * Łączy dwie listy po stabilnym kluczu. Element bez pary po prawej zostaje
 * na swojej pozycji: zniknął z serwera albo dopiero się pojawił.
 */
function blendList(left, right, alpha, key) {
  const byId = new Map(right.map((item) => [key(item), item]));
  return left.map((a) => {
    const b = byId.get(key(a));
    return b ? { ...b, x: lerp(a.x, b.x, alpha), y: lerp(a.y, b.y, alpha) } : { ...a };
  });
}

/**
 * Pociski nie mają identyfikatorów w protokole, więc parujemy je zachłannie:
 * ten sam właściciel i kierunek, a z nich najbliższy przestrzennie.
 */
function blendBullets(left, right, alpha) {
  const unused = new Set(right.map((_, index) => index));
  return left.map((a) => {
    let best = null;
    for (const index of unused) {
      const b = right[index];
      if (b.ownerId !== a.ownerId || b.dir !== a.dir) continue;
      const distance2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      if (!best || distance2 < best.distance2) best = { index, distance2, bullet: b };
    }
    if (!best) return { ...a };
    unused.delete(best.index);
    return {
      ...best.bullet,
      x: lerp(a.x, best.bullet.x, alpha),
      y: lerp(a.y, best.bullet.y, alpha),
    };
  });
}

export function createSnapshotBuffer({ delayMs = 100, maxSnapshots = 8 } = {}) {
  const items = [];
  return {
    push(snapshot, receivedAtMs) {
      // Jeden strażnik na duplikaty i na spóźnialskich: strumień migawek jest
      // z definicji rosnący, wszystko inne to śmieć sieci.
      if (items.length && snapshot.tick <= items.at(-1).snapshot.tick) return;
      items.push({ snapshot, receivedAtMs });
      while (items.length > maxSnapshots) items.shift();
    },

    // Najświeższa znana migawka, bez opóźnienia interpolacyjnego — dla encji,
    // które ściga predykcja lokalna (własne pociski), próbka opóźniona
    // cofałaby świat względem tego, co gracz już widział. Zwraca parę
    // `{ snapshot, receivedAtMs }`: czas odbioru pozwala odbiorcy dosunąć
    // encje o wiek migawki. Obiekt jest współdzielony z buforem: wyłącznie
    // do odczytu.
    latest() {
      return items.length ? items.at(-1) : null;
    },

    sample(nowMs) {
      if (!items.length) return null;
      const target = nowMs - delayMs;
      const rightIndex = items.findIndex((item) => item.receivedAtMs >= target);
      // Poza oknem bufora zamrażamy skrajną migawkę zamiast zgadywać ruch:
      // `rightIndex === 0` to cel sprzed pierwszej próbki, `-1` to zagłodzony
      // strumień. Interpolujemy wyłącznie parę sąsiadów, więc mianownik alfy
      // jest zawsze dodatni nawet przy dwóch migawkach z tej samej milisekundy.
      if (rightIndex <= 0) {
        const { snapshot } = items[rightIndex === 0 ? 0 : items.length - 1];
        return {
          tick: snapshot.tick,
          tanks: copyList(snapshot.dynamic.tanks),
          bullets: copyList(snapshot.dynamic.bullets),
          powerups: copyList(snapshot.dynamic.powerups),
        };
      }
      const left = items[rightIndex - 1];
      const right = items[rightIndex];
      const alpha = (target - left.receivedAtMs) / (right.receivedAtMs - left.receivedAtMs);
      const a = left.snapshot.dynamic;
      const b = right.snapshot.dynamic;
      return {
        tick: right.snapshot.tick,
        tanks: blendList(a.tanks, b.tanks, alpha, (tank) => tank.id),
        bullets: blendBullets(a.bullets, b.bullets, alpha),
        powerups: blendList(
          a.powerups,
          b.powerups,
          alpha,
          (powerup) => `${powerup.kind}:${powerup.x}:${powerup.y}`,
        ),
      };
    },

    clear() { items.length = 0; },
  };
}
