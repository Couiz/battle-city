//! Konfiguracja serwera. Czytana ze zmiennych środowiskowych, ale sparametryzowana
//! funkcją odczytu, żeby testy nie musiały dotykać globalnego środowiska procesu.

use anyhow::{anyhow, Context, Result};
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct ServerOptions {
    pub bind: SocketAddr,
    pub cert_hash_path: PathBuf,
    /// Po tylu ms pokój, do którego nikt nie dołączył, jest sprzątany.
    pub room_ttl_ms: u64,
    /// Ile czasu ma rozłączony gracz na powrót z tokenem sesji.
    pub reconnect_grace_ms: u64,
    /// Po tylu ms sesja, która przeszła handshake, ale nie siedzi w żadnym
    /// pokoju, jest zamykana. Bez tego limitu klient z keepalive trzymałby
    /// permit połączenia bezterminowo — kontrola ciszy huba obejmuje wyłącznie
    /// graczy posadzonych w pokojach. Minuta wystarcza na przepisanie kodu
    /// pokoju z ekranu kolegi, a nie pozwala okupować serwera.
    pub roomless_ttl_ms: u64,
    /// Po tylu ms sesja siedząca na slocie, ale poza fazą Playing, jest
    /// zamykana. Kontrola ciszy pokoju działa wyłącznie w trakcie gry, a
    /// keepalive QUIC utrzyma połączenie w nieskończoność — bez tego limitu
    /// para siedząca w lobby albo po przegranej okupowałaby permity z
    /// [`crate::MAX_ACTIVE_CONNECTIONS`] bezterminowo.
    pub seated_idle_ttl_ms: u64,
}

impl ServerOptions {
    pub fn from_env() -> Result<Self> {
        Self::from_map(|key| std::env::var(key).ok())
    }

    pub fn from_map<F>(get: F) -> Result<Self>
    where
        F: Fn(&str) -> Option<String>,
    {
        let bind_raw = get("TANK_BIND").unwrap_or_else(|| "127.0.0.1:4433".into());
        let bind: SocketAddr = bind_raw
            .parse()
            .with_context(|| format!("TANK_BIND=\"{bind_raw}\" nie jest adresem gniazda"))?;

        let num = |key: &str, default: u64| -> Result<u64> {
            match get(key) {
                None => Ok(default),
                Some(value) => value
                    .parse()
                    .map_err(|_| anyhow!("{key}=\"{value}\" nie jest liczbą")),
            }
        };

        Ok(ServerOptions {
            bind,
            cert_hash_path: get("TANK_CERT_HASH_PATH")
                .unwrap_or_else(|| "dev-cert-hash.json".into())
                .into(),
            room_ttl_ms: num("TANK_ROOM_TTL_MS", 600_000)?,
            reconnect_grace_ms: num("TANK_RECONNECT_GRACE_MS", 60_000)?,
            roomless_ttl_ms: num("TANK_ROOMLESS_TTL_MS", 60_000)?,
            seated_idle_ttl_ms: num("TANK_SEATED_IDLE_TTL_MS", 600_000)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domyslne_opcje_biora_wartosci_ze_speca() {
        let o = ServerOptions::from_map(|_| None).unwrap();
        assert_eq!(o.bind.to_string(), "127.0.0.1:4433");
        assert_eq!(o.room_ttl_ms, 600_000);
        assert_eq!(o.reconnect_grace_ms, 60_000);
        assert_eq!(o.roomless_ttl_ms, 60_000);
        assert_eq!(o.seated_idle_ttl_ms, 600_000);
        assert_eq!(o.cert_hash_path.to_str().unwrap(), "dev-cert-hash.json");
    }

    #[test]
    fn zmienne_srodowiskowe_nadpisuja_domyslne() {
        let o = ServerOptions::from_map(|k| match k {
            "TANK_BIND" => Some("0.0.0.0:5000".into()),
            "TANK_ROOM_TTL_MS" => Some("1234".into()),
            "TANK_ROOMLESS_TTL_MS" => Some("4321".into()),
            "TANK_SEATED_IDLE_TTL_MS" => Some("9876".into()),
            _ => None,
        })
        .unwrap();
        assert_eq!(o.bind.to_string(), "0.0.0.0:5000");
        assert_eq!(o.room_ttl_ms, 1234);
        assert_eq!(o.roomless_ttl_ms, 4321);
        assert_eq!(o.seated_idle_ttl_ms, 9876);
        assert_eq!(o.reconnect_grace_ms, 60_000);
    }

    #[test]
    fn zly_adres_daje_czytelny_blad() {
        let err = ServerOptions::from_map(|k| (k == "TANK_BIND").then(|| "nie-adres".into()))
            .unwrap_err()
            .to_string();
        assert!(err.contains("TANK_BIND"), "komunikat: {err}");
    }
}
