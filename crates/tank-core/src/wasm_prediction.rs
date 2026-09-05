//! Wąska granica WASM predykcji, niezależna od lokalnej rozgrywki GameCore.
use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::client_prediction::{ClientPrediction, PredictionView};
use crate::geom::Dir;
use crate::proto::snapshot::SnapTank;
use crate::wasm_net::{JsSnapBullet, JsSnapTank};

#[derive(Serialize)]
struct JsPredictionView {
    tick: u32,
    tank: Option<JsSnapTank>,
    bullets: Vec<JsSnapBullet>,
}

impl From<PredictionView> for JsPredictionView {
    fn from(view: PredictionView) -> Self {
        Self {
            tick: view.tick,
            tank: view.tank.map(Into::into),
            bullets: view.bullets.into_iter().map(Into::into).collect(),
        }
    }
}

fn check_cells(cells: &[u8]) -> Result<(), JsValue> {
    if cells.len() != 676 {
        return Err(JsValue::from_str("expected 676 cells"));
    }
    Ok(())
}

#[wasm_bindgen]
pub struct PredictionCore {
    inner: ClientPrediction,
}

#[wasm_bindgen]
impl PredictionCore {
    #[wasm_bindgen(constructor)]
    pub fn new(cells: Vec<u8>, tank_id: u16) -> Result<PredictionCore, JsValue> {
        check_cells(&cells)?;
        Ok(Self {
            inner: ClientPrediction::new(cells, tank_id),
        })
    }

    pub fn reset(&mut self, tick: u32, tank: JsValue, keep_bullets: bool) -> Result<(), JsValue> {
        let snap: JsSnapTank =
            serde_wasm_bindgen::from_value(tank).map_err(|e| JsValue::from_str(&e.to_string()))?;
        self.inner.reset(tick, &snap.into(), keep_bullets);
        Ok(())
    }

    /// Wynik true dotyczy wyłącznie strzału utworzonego w tym kroku.
    pub fn step(&mut self, dir: i32, shoot: bool, remote: JsValue) -> Result<bool, JsValue> {
        let direction = match dir {
            -1 => None,
            0..=3 => Dir::from_u8(dir as u8),
            _ => return Err(JsValue::from_str("invalid direction")),
        };
        let remote: Vec<JsSnapTank> = serde_wasm_bindgen::from_value(remote)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let remote: Vec<SnapTank> = remote.into_iter().map(Into::into).collect();
        Ok(self.inner.step(direction, shoot, &remote))
    }

    #[wasm_bindgen(js_name = clearPlayer)]
    pub fn clear_player(&mut self, tick: u32, keep_bullets: bool) {
        self.inner.clear_player(tick, keep_bullets);
    }

    #[wasm_bindgen(js_name = setCells)]
    pub fn set_cells(&mut self, cells: Vec<u8>) -> Result<(), JsValue> {
        check_cells(&cells)?;
        self.inner.set_cells(cells);
        Ok(())
    }

    #[wasm_bindgen(js_name = setAuthoritativeBulletCount)]
    pub fn set_authoritative_bullet_count(&mut self, count: usize) {
        self.inner.set_authoritative_bullet_count(count);
    }

    pub fn view(&self) -> Result<JsValue, JsValue> {
        JsPredictionView::from(self.inner.view())
            .serialize(&serde_wasm_bindgen::Serializer::new().serialize_missing_as_null(true))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
}
