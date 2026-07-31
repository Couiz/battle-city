# Battle City (NES) — referencja fizyki oryginału

Stałe wyciągnięte z disassembly oryginalnego ROM-u (Battle City (J), Namco 1985).

**Źródło:** [cyneprepou4uk/NES-Games-Disassembly](https://github.com/cyneprepou4uk/NES-Games-Disassembly/tree/main/Battle%20City),
lokalnie: `reference/nes-disassembly/Battle City/bank_FF.asm` (poza gitem).
Każda wartość ma podany adres procedury w ROM (`$XXXX`) — można ją zweryfikować
w emulatorze z debuggerem (Mesen/FCEUX). Nagrania `.fm2` do weryfikacji klatka
po klatce leżą w `_misc/` obok disassembly.

**Status wartości:**
- ✅ CONFIRMED — odczytane wprost z kodu 6502
- ⚠️ INFERRED — zrekonstruowane z kontekstu, wymaga weryfikacji w emulatorze

## 1. Jednostki i układ współrzędnych

| Stała | Wartość |
|---|---|
| Częstotliwość logiki (NTSC) | **60,0988 Hz** (klatka = 16,639 ms) |
| Rozdzielczość natywna | 256×240 px |
| Pole gry | 208×208 px (13×13 pól po 16 px), spawny wskazują zakres współrzędnych czołgów X,Y ∈ [24, 216] |
| Czołg | 16×16 px |
| Siatka kolizji terenu | 8×8 px (pół-pola) |

Oryginał **nie zna prędkości ułamkowych**. Każdy ruch to przesunięcie o stałą
liczbę pikseli wykonywane tylko w wybranych klatkach (pomijanie klatek).
Pozycje zawsze całkowite. Wszystkie czasy poniżej podane w klatkach NES.

Przelicznik na nasze jednostki: `px/ms = px_na_klatkę × 60,0988 / 1000`.

## 2. Ruch czołgów — `sub_DBF1_tank_movement` ($DBF1) ✅

Handler ruchu czołgu wykonuje przesunięcie o **1 px**. O prędkości decyduje,
w których klatkach handler jest wywoływany:

| Kto | Warunek wywołania (licznik klatek `frm`) | Efektywna prędkość |
|---|---|---|
| Gracz | `frm & 1 != 0` LUB `frm & 3 == 0` → 3 z każdych 4 klatek | **0,75 px/kl** = 45,07 px/s = **0,04507 px/ms** |
| Wróg basic / power / armor | `(indeks_czołgu XOR frm) & 1 == 1` → co druga klatka, faza przesunięta parzystością indeksu | **0,5 px/kl** = 30,05 px/s = **0,03005 px/ms** |
| Wróg fast (typ `$A0`) | każda klatka | **1 px/kl** = 60,10 px/s = **0,06010 px/ms** |

Kluczowe proporcje: **gracz = 1,5 × basic; fast = 2 × basic; fast = 1,33 × gracz.**

Przesunięcie fazy `indeks XOR frm` powoduje, że połowa wrogów rusza się
w klatkach parzystych, a połowa w nieparzystych — ruch tłumu wygląda płynniej.

Podczas zamrożenia (clock) wrogowie w ogóle nie dostają wywołań handlera
(z wyjątkiem stanów eksplozji i respawnu, które dalej się animują).

## 3. Pociski ✅

Ruch: `ofs_002_E051_40` + `sub_E063` ($E051/$E063), wywoływane co klatkę
z `sub_E02E_bullets_status_handler` w głównej pętli.

| Stała | Wartość | Adres |
|---|---|---|
| Prędkość zwykłego pocisku | 2 px **co klatkę** = **0,1202 px/ms** | `sub_E063`: delta×2 |
| Prędkość szybkiego pocisku (`property & 1`) | 2×2 px co klatkę = 4 px/kl = **0,2404 px/ms** | `ofs_002_E051_40`: drugie wywołanie `sub_E063` |
| Pozycja startowa pocisku | pozycja czołgu + 8 px w kierunku lufy | `sub_E08C`: delta×8 |
| Kolizja pocisku z terenem (zwykły) | sprawdzana **co drugą klatkę** (`(slot XOR frm) & 1`) | `sub_E604` ($E604) |
| Kolizja pocisku z terenem (szybki) | co klatkę | `sub_E604` |
| Hitbox pocisk–czołg | trafienie gdy \|Δx\| < 10 **i** \|Δy\| < 10 px | $E7B7/$E7C8 (wrogowie), $E739 (gracze) |
| Kolizja pocisk–pocisk | istnieje (pociski się anulują), progu nie wyciągnęliśmy | `sub_E910` ⚠️ |

Kto ma szybki pocisk (`sub_E08C`, $E0BC):
- gracz z ≥1 gwiazdką (typ `$20`, `$40`) → `property = 1` (szybki)
- gracz z 3 gwiazdkami (typ `$60`) → `property = 3` (szybki + niszczy stal)
- wróg power (typ `$C0`, 300 pkt) → `property = 1`

## 4. Strzelanie ✅

`sub_E122` ($E122, gracze) i `sub_E162` ($E162, wrogowie):

| Zasada | Wartość |
|---|---|
| Wyzwalacz gracza | zbocze przycisku A lub B (`ram_btn_press`), **brak cooldownu czasowego** |
| Limit pocisków gracza 0–1★ | 1 w locie (slot musi być wolny) |
| Limit gracza ≥2★ | 2 w locie (pierwszy pocisk przenoszony do drugiego slotu) |
| Wrogowie | co klatkę szansa `random & $1F == 0` → **1/32 na klatkę** (jeśli slot wolny), ~1,88 próby/s |
| Wrogowie podczas zamrożenia (clock) | nie strzelają w ogóle ($E162 zaczyna od `ram_clock_timer`) |

## 5. Ulepszenia gracza (gwiazdki) ✅

`ram_tank_upgrade`: `$00 → $20 → $40 → $60` (max), +`$20` za gwiazdkę
(`$EA07`). Śmierć zeruje typ i ulepszenia ($E76A).

| Poziom | Efekt |
|---|---|
| 1★ (`$20`) | szybki pocisk (4 px/kl) |
| 2★ (`$40`) | dwa pociski w locie |
| 3★ (`$60`) | pocisk niszczy stalowy mur (`property = 3`) |

## 6. Wrogowie: typy, HP, punkty ✅

Typ czołgu: górne 3 bity = rodzaj, bit 2 (`$04`) = niesie bonus,
bity 0–1 = **dodatkowe HP** ($E7E2: trafienie z HP>0 → `DEC typ`, sfx „brzdęk";
z HP=0 → eksplozja).

| Typ | Rodzaj | Punkty | Cechy |
|---|---|---|---|
| `$80` | basic | 100 | 0,5 px/kl |
| `$A0` | fast | 200 | 1 px/kl (podwójna kadencja ruchu) |
| `$C0` | power | 300 | szybki pocisk (4 px/kl) |
| `$E3` | armor | 400 | **4 trafienia** (HP = 3 + finalne) |

Punkty liczone z typu: `(typ >> 5) − 4` → indeks 0–3 → 100/200/300/400 ($E7FB).

**Czołgi bonusowe:** licznik `ram_enemy_spawn_cnt` startuje z 20 i maleje;
wartości **17, 10, 3** (czyli **4., 11. i 18. spawnowany wróg**) dostają flagę
`$04` ($E393–$E3A1). Pojawienie się czołgu bonusowego usuwa bonus leżący na
planszy. Trafienie czołgu z flagą `$04` spawnuje bonus i zdejmuje flagę
($E7D3–$E7E0) — armor z bonusem to `$E4`, po pierwszym trafieniu `$E3`
(4 trafienia łącznie).

## 7. Spawn wrogów ✅

`sub_C353…` (init etapu, $C395–$C3B2) i `sub_DB48_enemy_spawn_handler` ($DB48):

| Stała | Wartość |
|---|---|
| Wrogów na etap | **20** |
| Interwał spawnu | **(190 − 4 × numer_etapu) klatek**; etap 1 → 186 kl ≈ 3,09 s; etap 35 → 50 kl ≈ 0,83 s |
| Drugi obieg (etapy 36+) | interwał liczony jak dla etapu 35 |
| Tryb 2P | interwał **−20 klatek** |
| Limit wrogów na ekranie | **4** (1P), **6** (2P) ($CA6F/$CA74) |
| Pozycje spawnu (X) | 24, 120, 216 (Y = 24), cyklicznie lewy → środek → prawy ($E37C, `tbl_E474`) |
| Spawn gracza | P1: (88, 216), P2: (152, 216) (`tbl_E47A/E47C`) |
| Timer spawnu na starcie etapu | 0 → pierwszy wróg natychmiast, kolejne co interwał (jeśli jest wolny slot) |
| Animacja respawnu (gwiazdka) | stan `$F0`, odliczanie w dół do `$E0` co 4/kadencję — czas ⚠️ do weryfikacji |

## 8. AI wrogów ✅

Decyzja o zmianie kierunku (`ofs_000_DC7C_A0`, $DC7C): tylko gdy czołg jest
wyrównany do siatki 8 px (`X & 7 == 0` i `Y & 7 == 0`), wtedy szansa
`random & $0F == 0` → **1/16 na tick ruchu**.

Wybór nowego celu (`sub_DE72`, $DE72) — trzy fazy wg czasu etapu
(`frm_hi` = licznik 256-klatkowych jednostek od startu etapu, `I` = interwał spawnu):

| Faza | Warunek | Zachowanie |
|---|---|---|
| 1 — błądzenie | `frm_hi ≤ I/8` | losowy kierunek (`random & 3`) |
| 2 — polowanie | `I/8 < frm_hi ≤ I/4` | cel: gracz (czołgi o parzystym indeksie → P1, nieparzystym → P2; fallback gdy martwy) |
| 3 — atak na bazę | `frm_hi > I/4` | cel: orzeł (`follow_HQ`) |

Przykład (etap 1, `I=186`): faza 1 przez ~23×256 kl ≈ 98 s, faza 2 do ~196 s,
potem wszyscy schodzą na orła.

## 9. Bonusy (power-upy) ✅

Spawn (`sub_E8BE`, $E8BE): pozycja losowana z siatki X,Y ∈ {48, 96, 144, 192}
(4×4 = 16 możliwych miejsc, `sub_E902`); losowanie powtarzane, jeśli miejsce
koliduje z graczem. Typ: `random & 7` → tabela `tbl_E8FA`:

| Bonus | Waga | Efekt i czas |
|---|---|---|
| helmet | 1/8 | nietykalność **640 klatek ≈ 10,65 s** (10 jednostek × 64 kl, $E9F0) |
| clock | 1/8 | zamrożenie wrogów **640 klatek ≈ 10,65 s** (10 × 64 kl, $E9F5); wrogowie nie ruszają się i nie strzelają |
| shovel | 1/8 | stalowa baza **1280 klatek ≈ 21,3 s** (20 × 64 kl, $E9FB); gdy timer < 4 jednostki (~4,3 s), mur miga stal/cegła co 32 klatki ($E2BD–$E2C9) |
| star | 2/8 | +1 poziom ulepszenia |
| grenade | 2/8 | niszczy wszystkie widoczne czołgi wrogów ($EA17) |
| tank (życie) | 1/8 | +1 życie |

Punkty za podniesienie bonusu: 500. Hełm po respawnie gracza: **3 jednostki
= 192 klatki ≈ 3,2 s** ($E3C1).

Uwaga do timerów jednostkowych: dekrementacja następuje w klatkach, w których
`frm & $3F == 0`, więc pierwsza jednostka trwa 1–64 klatki (zależnie od momentu
aktywacji), kolejne dokładnie 64. Realny czas hełmu/zegara: 577–640 klatek.

## 10. Lód i wyrównywanie do siatki

| Zasada | Wartość | Status |
|---|---|---|
| Snap przy skręcie o 90° | `pos = (pos + 4) & ~7` na obu osiach (zaokrąglenie do najbliższych 8 px), $DBD5–$DBE5 | ✅ |
| Poślizg na lodzie | po puszczeniu kierunku czołg jedzie dalej; licznik ślizgu `$9C & $7F = 28` ticków ruchu (≈ 28 px), dekrementowany w kadencji gracza, sfx lodu przy starcie ślizgu ($DBB9–$DBC4 + `ofs_000_DC52_80`) | ⚠️ |
| Stun gracza (friendly fire) | trafiony przez współgracza dostaje `ram_plr_stun_timer` — nie może się ruszać, sprite miga co 8 klatek ($DFDD); wartość początkowa timera niewyciągnięta | ⚠️ |

## 11. Składy wrogów — wszystkie 35 etapów ✅

`tbl_E578_stage_enemies_type_counter` ($E578), 4 bajty na etap
(basic/fast/power/armor), zawsze suma 20. Wrogowie wyjeżdżają w tej kolejności
(najpierw wszystkie basic, potem fast itd. — `sub_E3B8` zdejmuje z pierwszego
niezerowego licznika):

| Etap | basic (100) | fast (200) | power (300) | armor (400) |
|---|---|---|---|---|
| 1 | 18 | 2 | 0 | 0 |
| 2 | 2 | 4 | 0 | 14 |
| 3 | 14 | 4 | 0 | 2 |
| 4 | 10 | 5 | 2 | 3 |
| 5 | 5 | 2 | 8 | 5 |
| 6 | 7 | 2 | 9 | 2 |
| 7 | 3 | 4 | 6 | 7 |
| 8 | 7 | 2 | 4 | 7 |
| 9 | 6 | 4 | 7 | 3 |
| 10 | 12 | 2 | 4 | 2 |
| 11 | 5 | 6 | 4 | 5 |
| 12 | 8 | 6 | 0 | 6 |
| 13 | 8 | 8 | 0 | 4 |
| 14 | 10 | 4 | 0 | 6 |
| 15 | 2 | 0 | 10 | 8 |
| 16 | 16 | 0 | 2 | 2 |
| 17 | 2 | 2 | 8 | 8 |
| 18 | 4 | 2 | 6 | 8 |
| 19 | 4 | 8 | 4 | 4 |
| 20 | 8 | 2 | 2 | 8 |
| 21 | 8 | 2 | 6 | 4 |
| 22 | 8 | 6 | 2 | 4 |
| 23 | 6 | 0 | 4 | 10 |
| 24 | 4 | 2 | 4 | 10 |
| 25 | 2 | 8 | 0 | 10 |
| 26 | 6 | 6 | 4 | 4 |
| 27 | 2 | 8 | 8 | 2 |
| 28 | 2 | 1 | 15 | 2 |
| 29 | 10 | 4 | 0 | 6 |
| 30 | 4 | 8 | 4 | 4 |
| 31 | 3 | 8 | 6 | 3 |
| 32 | 8 | 6 | 2 | 4 |
| 33 | 4 | 8 | 4 | 4 |
| 34 | 4 | 10 | 0 | 6 |
| 35 | 4 | 6 | 0 | 10 |

Etapy 36+ (drugi obieg) używają składu etapu 35.

## 12. Mapowanie na `js/constants.js` — rozbieżności

| Nasza stała | Obecnie | Oryginał (px/ms) | Odchyłka |
|---|---|---|---|
| `SPEED.player` | 0.048 | **0.04507** | +6,5% |
| `SPEED.basic` | 0.036 | **0.03005** | +19,8% |
| `SPEED.fast` | 0.072 | **0.06010** | +19,8% |
| `SPEED.power` | 0.036 | **0.03005** | +19,8% |
| `SPEED.armor` | 0.036 | **0.03005** | +19,8% |
| `BULLET_SPEED` | 0.18 | **0.1202** | +49,7% |
| `BULLET_SPEED_FAST` | 0.27 | **0.2404** | +12,3% |
| `ICE_SLIDE_MS` | 250 | model licznikowy: ~28 px ślizgu, nie czas | inna semantyka |

Najbardziej zaburzona jest proporcja gracz:basic — u nas 1,33, w oryginale
**1,5** (gracz wyraźnie szybszy od zwykłych wrogów). Komentarz w constants.js
„Gracz ~2,9 px/klatkę" jest nieaktualny (0.048 px/ms ≈ 0,8 px/kl).

**Rekomendacja pełnej wierności:** zamiast korygować px/ms, przejść na
fixed timestep 60,0988 Hz i oryginalny model „1 px w wybranych tickach"
(kadencje z sekcji 2) — wtedy ruch, fazy wrogów i timery są bitowo zgodne,
niezależnie od odświeżania monitora.

## 13. Do zweryfikowania (TODO)

- dokładny czas animacji respawnu (gwiazdka) i eksplozji,
- wartość początkowa `ram_plr_stun_timer` (friendly fire),
- próg kolizji pocisk–pocisk (`sub_E910`),
- czas wyświetlania punktów nad wrakiem (u nas `SCORE_POPUP_MS`),
- szczegóły ślizgu na lodzie (interakcja `sub_E181_ice_detection` z licznikiem),
- kolejność/priorytety kolizji czołg–czołg.

Metoda weryfikacji: Mesen → debugger → breakpoint na adresie z tabeli albo
podgląd RAM (adresy zmiennych w `bank_ram.inc`), odtworzenie nagrań `.fm2`
z `_misc/` w FCEUX.
