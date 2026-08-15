//! Predykcja własnego czołgu po stronie klienta. Rdzeń nie prowadzi AI i nie
//! rozstrzyga trafień — trzyma autorytatywną planszę, własny czołg, obce
//! czołgi jako blokery oraz efemeryczne własne pociski. Ruch idzie wyłącznie
//! przez `tank::move_tank`, więc geometria sterowania jest identyczna z solo.

use crate::bullet::{spawn_bullet_for, Bullet};
use crate::collision::inside_field;
use crate::constants::{BULLET_SPEED_FAST, GRID, TICK_MS};
use crate::geom::{dir_vec, Dir};
use crate::level::Level;
use crate::proto::snapshot::{SnapBullet, SnapTank};
use crate::tank::{create_tank, move_tank, update_timers, Kind, Side, Tank};

/// Plansza predykcji ma zawsze pełny rozmiar siatki.
const CELL_COUNT: usize = (GRID * GRID) as usize;

/// Ile ticków żyje predykowany pocisk, zanim zniknie bez potwierdzenia z
/// migawki. Pocisk bez odpowiednika w stanie serwera w coś trafił, a tego
/// predykcja nie rozstrzyga — po tym czasie przestajemy zgadywać.
const MAX_BULLET_AGE: u8 = 12;

/// Migawka bez informacji, ile timera zostało, niesie tylko flagę. Dwa ticki
/// wystarczą, by efekt przetrwał do kolejnego uzgodnienia i ani chwili dłużej.
const FLAG_MS: f64 = TICK_MS * 2.0;

/// Promień parowania pocisku predykcji z pociskiem migawki. Predykcja
/// wyprzedza serwer najwyżej o życie pocisku (`MAX_BULLET_AGE` ticków
/// najszybszego pocisku) — większy rozjazd to już inny pocisk.
const CONFIRM_RADIUS_PX: f64 = MAX_BULLET_AGE as f64 * TICK_MS * BULLET_SPEED_FAST;

#[derive(Clone, Debug)]
pub struct PredictionView {
    pub tick: u32,
    pub tank: Option<SnapTank>,
    pub bullets: Vec<SnapBullet>,
}

/// Predykowany pocisk z wiekiem i znacznikiem potwierdzenia. Potwierdzonego
/// wpisu nie usuwamy: znika z widoku, ale dalej absorbuje kolejne
/// potwierdzenia tego samego pocisku serwera (który zostaje w migawkach na
/// cały lot) i liczy się do limitu strzałów — usunięcie zwalniałoby limit
/// wcześniej niż na serwerze i pozwalało kolejnym potwierdzeniom zjadać
/// świeżo wystrzelone pociski.
struct PredictedBullet {
    bullet: Bullet,
    age_ticks: u8,
    confirmed: bool,
}

pub struct ClientPrediction {
    tick: u32,
    tank_id: u16,
    level: Level,
    tank: Option<Tank>,
    bullets: Vec<PredictedBullet>,
}

fn assert_cell_count(cells: &[u8]) {
    assert_eq!(
        cells.len(),
        CELL_COUNT,
        "plansza predykcji ma mieć {CELL_COUNT} kafli"
    );
}

fn snap_kind(kind: u8) -> (Side, Kind) {
    match kind {
        0 => (Side::Player, Kind::Player),
        1 => (Side::Enemy, Kind::Basic),
        2 => (Side::Enemy, Kind::Fast),
        3 => (Side::Enemy, Kind::Power),
        _ => (Side::Enemy, Kind::Armor),
    }
}

fn flag_ms(on: bool) -> f64 {
    if on {
        FLAG_MS
    } else {
        0.0
    }
}

/// Stan czołgu, którego predykcja nie wyprowadza z wejść gracza, tylko bierze
/// wprost z migawki.
fn apply_flags(tank: &mut Tank, snap: &SnapTank) {
    tank.tier = snap.tier;
    tank.armor_hits = i32::from(snap.armor_hits);
    tank.flashing = snap.flashing;
    tank.shield_ms = flag_ms(snap.shielded);
    tank.frozen_ms = flag_ms(snap.frozen);
    tank.spawn_blink_ms = flag_ms(snap.blinking);
}

impl ClientPrediction {
    pub fn new(cells: Vec<u8>, tank_id: u16) -> Self {
        assert_cell_count(&cells);
        Self {
            tick: 0,
            tank_id,
            level: Level {
                stage: 0,
                cells,
                wall_cells: Vec::new(),
            },
            tank: None,
            bullets: Vec::new(),
        }
    }

    pub fn tick(&self) -> u32 {
        self.tick
    }

    pub fn set_cells(&mut self, cells: Vec<u8>) {
        assert_cell_count(&cells);
        self.level.cells = cells;
    }

    /// Ustawia stan na autorytatywny obraz z migawki danego ticku.
    pub fn reset(&mut self, tick: u32, snap: &SnapTank, keep_bullets: bool) {
        self.tick = tick;
        self.tank_id = snap.id;
        let mut tank = create_tank(
            u32::from(snap.id),
            Side::Player,
            Kind::Player,
            snap.x,
            snap.y,
            Dir::from_u8(snap.dir).unwrap_or(Dir::Up),
        );
        tank.moving = snap.moving;
        apply_flags(&mut tank, snap);
        self.tank = Some(tank);
        if !keep_bullets {
            self.bullets.clear();
        }
    }

    /// Odnawia z migawki to, czego predykcja nie umie sama policzyć — tarczę,
    /// pancerz, poziom. Bez tego flagi przeliczone na `FLAG_MS` gasłyby po
    /// dwóch tickach i wracały dopiero przy rozjeździe wymuszającym `reset`.
    /// Pozycja, kierunek i tick zostają nietknięte, więc trafna predykcja nie
    /// płaci za odświeżenie żadnym szarpnięciem.
    pub fn refresh_flags(&mut self, snap: &SnapTank) {
        if let Some(tank) = self.tank.as_mut() {
            apply_flags(tank, snap);
        }
    }

    /// Migawka bez naszego czołgu — predykowany duch znika, żeby renderer nie
    /// rysował czołgu, którego serwer już nie ma.
    pub fn clear_player(&mut self, tick: u32, keep_bullets: bool) {
        self.tick = tick;
        self.tank = None;
        if !keep_bullets {
            self.bullets.clear();
        }
    }

    pub fn step(&mut self, dir: Option<Dir>, shoot: bool, remote: &[SnapTank]) {
        if let Some(player) = self.tank.take() {
            self.step_player(player, dir, shoot, remote);
        }
        self.advance_bullets();
        self.tick = self.tick.wrapping_add(1);
    }

    /// Kolejność faz jest ta sama co w `game::tick`: ruch, timery, strzał.
    fn step_player(&mut self, player: Tank, dir: Option<Dir>, shoot: bool, remote: &[SnapTank]) {
        let mut tanks = vec![player];
        // Czołg w migawce mrugający po odrodzeniu jeszcze nie blokuje.
        for snap in remote
            .iter()
            .filter(|t| t.id != self.tank_id && !t.blinking)
        {
            let (side, kind) = snap_kind(snap.kind);
            tanks.push(create_tank(
                u32::from(snap.id),
                side,
                kind,
                snap.x,
                snap.y,
                Dir::from_u8(snap.dir).unwrap_or(Dir::Up),
            ));
        }

        tanks[0].move_dir = dir;
        move_tank(&mut tanks, &self.level, 0, TICK_MS);
        update_timers(&mut tanks[0], TICK_MS);

        // Ten sam limit co `game::can_shoot`: gracz od trzeciego poziomu
        // trzyma w powietrzu dwa pociski, wcześniej jeden. Wpisy potwierdzone
        // liczą się dalej — ich pociski wciąż lecą na serwerze.
        let bullet_limit = if tanks[0].tier >= 2 { 2 } else { 1 };
        if shoot && self.bullets.len() < bullet_limit {
            self.bullets.push(PredictedBullet {
                bullet: spawn_bullet_for(&tanks[0]),
                age_ticks: 0,
                confirmed: false,
            });
        }
        self.tank = Some(tanks.remove(0));
    }

    /// Pociski potwierdzone migawką przechodzą na własność serwera: parujemy
    /// je z predykowanymi po kierunku i bliskości (jak `blendBullets` po
    /// stronie JS) i znaczymy bliźniaki NA ZAWSZE jako potwierdzone — znikają
    /// z widoku, ale zostają na liście jako absorbery kolejnych potwierdzeń
    /// (pocisk serwera siedzi w każdej następnej migawce, a bez absorbera
    /// parowanie zjadałoby świeży pocisk drugiego strzału). Predykowany
    /// pocisk bez pary zostaje widoczny — serwer mógł go jeszcze nie ująć
    /// w migawce.
    pub fn confirm_bullets(&mut self, server: &[SnapBullet]) {
        // Jeden wpis paruje najwyżej jeden pocisk serwera na wywołanie —
        // inaczej dwa pociski tej samej migawki mogłyby wskazać ten sam wpis
        // i drugi zostałby narysowany podwójnie.
        let mut used = vec![false; self.bullets.len()];
        for snap in server {
            if snap.owner_id != self.tank_id {
                continue;
            }
            let best = self
                .bullets
                .iter()
                .enumerate()
                .filter(|(index, entry)| !used[*index] && entry.bullet.dir as u8 == snap.dir)
                .filter_map(|(index, entry)| {
                    let dx = entry.bullet.rect.x - snap.x;
                    let dy = entry.bullet.rect.y - snap.y;
                    let (vx, vy) = dir_vec(entry.bullet.dir);
                    // Predykcja wyprzedza serwer, nigdy odwrotnie: pocisk ZA
                    // pozycją z migawki wzdłuż lotu to następny strzał, nie
                    // bliźniak tego samego.
                    (dx * vx + dy * vy >= 0.0).then_some((index, dx * dx + dy * dy))
                })
                .filter(|&(_, distance2)| distance2 <= CONFIRM_RADIUS_PX * CONFIRM_RADIUS_PX)
                .min_by(|a, b| a.1.total_cmp(&b.1));
            if let Some((index, _)) = best {
                used[index] = true;
                self.bullets[index].confirmed = true;
            }
        }
    }

    /// Lot bez rozstrzygania trafień — zostaje wyłącznie granica planszy.
    /// Wpisy potwierdzone lecą tak samo: absorber trzyma się blisko pocisku
    /// serwera, dopóki wiek albo krawędź planszy go nie sprzątnie.
    fn advance_bullets(&mut self) {
        for entry in &mut self.bullets {
            let (vx, vy) = dir_vec(entry.bullet.dir);
            let distance = entry.bullet.speed * TICK_MS;
            entry.bullet.rect.x += vx * distance;
            entry.bullet.rect.y += vy * distance;
            entry.age_ticks = entry.age_ticks.saturating_add(1);
        }
        self.bullets
            .retain(|entry| entry.age_ticks <= MAX_BULLET_AGE && inside_field(&entry.bullet.rect));
    }

    pub fn view(&self) -> PredictionView {
        PredictionView {
            tick: self.tick,
            tank: self.tank.as_ref().map(|t| SnapTank {
                id: t.id as u16,
                x: t.rect.x,
                y: t.rect.y,
                kind: 0,
                dir: t.dir as u8,
                moving: t.moving,
                tier: t.tier,
                armor_hits: t.armor_hits.clamp(0, i32::from(u8::MAX)) as u8,
                shielded: t.shield_ms > 0.0,
                frozen: t.frozen_ms > 0.0,
                blinking: t.spawn_blink_ms > 0.0,
                flashing: t.flashing,
            }),
            bullets: self
                .bullets
                .iter()
                // Potwierdzonym pociskiem rządzi już migawka — widok predykcji
                // pokazuje wyłącznie strzały, których serwer jeszcze nie ujął.
                .filter(|entry| !entry.confirmed)
                .map(|entry| SnapBullet {
                    x: entry.bullet.rect.x,
                    y: entry.bullet.rect.y,
                    dir: entry.bullet.dir as u8,
                    power: entry.bullet.power,
                    enemy: entry.bullet.side == Side::Enemy,
                    owner_id: entry.bullet.owner_id as u16,
                })
                .collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::{SPEED_PLAYER, TICK_MS};
    use crate::geom::Dir;
    use crate::level::Level;
    use crate::proto::snapshot::{SnapBullet, SnapTank};
    use crate::tank::{create_tank, move_tank, Kind, Side};

    fn player(x: f64, y: f64) -> SnapTank {
        SnapTank {
            id: 1,
            x,
            y,
            kind: 0,
            dir: Dir::Up as u8,
            moving: false,
            tier: 0,
            armor_hits: 1,
            shielded: false,
            frozen: false,
            blinking: false,
            flashing: false,
        }
    }

    #[test]
    fn ruch_wolny_od_scian_jest_taki_jak_move_tank() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(10, &player(64.0, 64.0), false);
        p.step(Some(Dir::Right), false, &[]);
        assert_eq!(p.tick(), 11);

        // Odniesienie liczone wprost fizyką rdzenia — predykcja nie ma prawa
        // mieć własnej arytmetyki ruchu.
        let level = Level {
            stage: 0,
            cells: vec![0; 676],
            wall_cells: Vec::new(),
        };
        let mut reference = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            64.0,
            64.0,
            Dir::Up,
        )];
        reference[0].move_dir = Some(Dir::Right);
        move_tank(&mut reference, &level, 0, TICK_MS);
        assert_eq!(reference[0].rect.x, 64.0 + SPEED_PLAYER * TICK_MS);
        assert_eq!(p.view().tank.unwrap().x, reference[0].rect.x);
    }

    #[test]
    fn obcy_czolg_blokuje_predykowany_ruch() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        let blocker = SnapTank {
            id: 2,
            x: 80.0,
            y: 64.0,
            ..player(0.0, 0.0)
        };
        for _ in 0..10 {
            p.step(Some(Dir::Right), false, &[blocker]);
        }
        assert!(p.view().tank.unwrap().x <= 64.0);
    }

    #[test]
    fn strzal_pojawia_sie_w_tym_samym_ticku() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        p.step(None, true, &[]);
        assert_eq!(p.view().bullets.len(), 1);
        assert_eq!(p.view().bullets[0].owner_id, 1);
    }

    #[test]
    fn limit_pociskow_idzie_za_poziomem_czolgu() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        p.step(None, true, &[]);
        p.step(None, true, &[]);
        assert_eq!(p.view().bullets.len(), 1);

        p.reset(
            0,
            &SnapTank {
                tier: 2,
                ..player(64.0, 64.0)
            },
            false,
        );
        p.step(None, true, &[]);
        p.step(None, true, &[]);
        assert_eq!(p.view().bullets.len(), 2);
    }

    #[test]
    fn pocisk_leci_dalej_bez_wlasnego_czolgu_i_w_koncu_znika() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        p.step(None, true, &[]);
        let start_y = p.view().bullets[0].y;

        p.clear_player(5, true);
        p.step(None, false, &[]);
        assert_eq!(p.view().tank, None);
        assert!(p.view().bullets[0].y < start_y, "pocisk ma lecieć dalej");

        for _ in 0..MAX_BULLET_AGE {
            p.step(None, false, &[]);
        }
        assert!(p.view().bullets.is_empty(), "pocisk ma wygasnąć z wieku");
    }

    /// Migawkowy odpowiednik predykowanego pocisku, przesunięty o zadany
    /// dystans wzdłuż osi Y (pocisk domyślnego gracza leci w górę).
    fn server_twin(bullet: &SnapBullet, lag_px: f64, owner_id: u16) -> SnapBullet {
        SnapBullet {
            y: bullet.y + lag_px,
            owner_id,
            ..*bullet
        }
    }

    #[test]
    fn potwierdzony_pocisk_znika_na_zawsze() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        p.step(None, true, &[]);
        let twin = server_twin(&p.view().bullets[0], 8.0, 1);
        p.confirm_bullets(&[twin]);
        assert!(p.view().bullets.is_empty(), "bliźniak ma zniknąć z predykcji");
        p.step(None, false, &[]);
        assert!(p.view().bullets.is_empty(), "i nie wracać w kolejnych tickach");
    }

    #[test]
    fn parowanie_wymaga_kierunku_bliskosci_i_wlasciciela() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        p.step(None, true, &[]);
        let bullet = p.view().bullets[0];

        let mut wrong_dir = server_twin(&bullet, 0.0, 1);
        wrong_dir.dir = Dir::Right as u8;
        p.confirm_bullets(&[wrong_dir]);
        assert_eq!(p.view().bullets.len(), 1, "inny kierunek to inny pocisk");

        p.confirm_bullets(&[server_twin(&bullet, CONFIRM_RADIUS_PX + 1.0, 1)]);
        assert_eq!(p.view().bullets.len(), 1, "poza promieniem to inny pocisk");

        // Serwer nigdy nie wyprzedza predykcji — pocisk migawki PRZED naszym
        // wzdłuż lotu należy do wcześniejszego strzału.
        p.confirm_bullets(&[server_twin(&bullet, -2.0, 1)]);
        assert_eq!(p.view().bullets.len(), 1, "pocisk przed predykcją to nie bliźniak");

        p.confirm_bullets(&[server_twin(&bullet, 8.0, 9)]);
        assert_eq!(p.view().bullets.len(), 1, "cudzy pocisk nie zdejmuje naszych");
    }

    #[test]
    fn ponowne_potwierdzenie_pierwszego_pocisku_nie_zjada_drugiego() {
        // Scenariusz z review Z1: tier 2, strzał A, potwierdzenie, siedem
        // ticków lotu, strzał B — pocisk A wciąż siedzi w każdej kolejnej
        // migawce i jego ponowne potwierdzenie nie może zjeść świeżego B.
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(
            0,
            &SnapTank {
                tier: 2,
                ..player(64.0, 200.0)
            },
            false,
        );
        p.step(None, true, &[]);
        let first = p.view().bullets[0];
        p.confirm_bullets(&[server_twin(&first, 8.0, 1)]);
        assert!(p.view().bullets.is_empty());

        for _ in 0..7 {
            p.step(None, false, &[]);
        }
        p.step(None, true, &[]);
        let second = p.view().bullets.clone();
        assert_eq!(second.len(), 1, "drugi strzał wchodzi do predykcji");

        // Pierwszy pocisk serwera jest PRZED drugim strzałem wzdłuż lotu,
        // choć w promieniu parowania (22 px < 48 px).
        let first_on_server = SnapBullet {
            y: second[0].y - 22.0,
            ..first
        };
        p.confirm_bullets(&[first_on_server]);
        let after = p.view().bullets.clone();
        assert_eq!(after.len(), 1, "świeży drugi pocisk ma przeżyć");
        assert_eq!(after[0].y, second[0].y, "i nie ruszyć się z miejsca");
    }

    #[test]
    fn potwierdzony_pocisk_dalej_liczy_sie_do_limitu_strzalow() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(64.0, 64.0), false);
        p.step(None, true, &[]);
        p.confirm_bullets(&[server_twin(&p.view().bullets[0], 4.0, 1)]);

        // Pocisk serwera wciąż leci — przewidzenie kolejnego strzału
        // pokazałoby kulę, którą serwer odrzuci.
        p.step(None, true, &[]);
        assert!(
            p.view().bullets.is_empty(),
            "limit jednego pocisku obowiązuje mimo potwierdzenia"
        );

        // Po wygaśnięciu wieku wpis zwalnia miejsce jak dotąd.
        for _ in 0..MAX_BULLET_AGE {
            p.step(None, false, &[]);
        }
        p.step(None, true, &[]);
        assert_eq!(p.view().bullets.len(), 1);
    }

    #[test]
    fn potwierdzenie_zdejmuje_tylko_najblizszy_z_dwoch_pociskow() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(
            0,
            &SnapTank {
                tier: 2,
                ..player(64.0, 64.0)
            },
            false,
        );
        p.step(None, true, &[]);
        p.step(None, true, &[]);
        let bullets = p.view().bullets.clone();
        assert_eq!(bullets.len(), 2);

        // Serwer zna dopiero pierwszy (dalszy) pocisk — drugi ma przeżyć.
        // Opóźnienie mniejsze niż odstęp między pociskami, żeby parowanie
        // po bliskości było jednoznaczne.
        p.confirm_bullets(&[server_twin(&bullets[0], 1.0, 1)]);
        let left = p.view().bullets.clone();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].y, bullets[1].y, "zostaje świeższy pocisk");
    }

    #[test]
    fn odswiezenie_flag_trzyma_tarcze_bez_ruszania_pozycji() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(
            3,
            &SnapTank {
                shielded: true,
                ..player(64.0, 64.0)
            },
            false,
        );
        p.step(Some(Dir::Right), false, &[]);
        let moved_x = p.view().tank.unwrap().x;

        // Bez odświeżania flaga z migawki gaśnie po dwóch tickach.
        p.step(None, false, &[]);
        assert!(!p.view().tank.unwrap().shielded);

        p.refresh_flags(&SnapTank {
            shielded: true,
            tier: 2,
            ..player(0.0, 0.0)
        });
        let view = p.view();
        assert_eq!(view.tick, 5, "odświeżenie flag nie rusza ticku");
        assert_eq!(view.tank.unwrap().x, moved_x, "ani pozycji");
        assert!(view.tank.unwrap().shielded);
        assert_eq!(view.tank.unwrap().tier, 2);
    }

    #[test]
    fn odswiezenie_flag_bez_wlasnego_czolgu_nic_nie_robi() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.clear_player(9, false);
        p.refresh_flags(&player(64.0, 64.0));
        assert_eq!(p.view().tank, None);
    }

    #[test]
    fn reset_odtwarza_flagi_z_migawki() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        let snap = SnapTank {
            id: 4,
            dir: Dir::Left as u8,
            tier: 3,
            shielded: true,
            frozen: true,
            blinking: true,
            flashing: true,
            ..player(32.0, 48.0)
        };
        p.reset(7, &snap, false);
        assert_eq!(p.tick(), 7);
        assert_eq!(p.view().tank, Some(snap));
    }
}
