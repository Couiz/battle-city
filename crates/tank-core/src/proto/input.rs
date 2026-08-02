//! Datagram wejścia gracza.

use super::bits::{BitReader, BitWriter};
use super::{ProtoError, DG_INPUT};
use crate::geom::Dir;

pub const REDUNDANCY: usize = 3;
pub const MAX_INPUT_BYTES: usize = 16;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InputFrame {
    pub dir: Option<Dir>,
    /// Zdarzenie wciśnięcia, nie stan trzymania. Serwer stosuje każdą ramkę
    /// dokładnie raz — powtórka z redundancji nie może wystrzelić drugi raz.
    pub shoot: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InputDatagram {
    pub tick: u32,
    /// `frames[i]` opisuje tick `tick - i`.
    pub frames: [InputFrame; REDUNDANCY],
}

fn write_frame(w: &mut BitWriter, f: &InputFrame) {
    match f.dir {
        Some(d) => {
            w.write(d as u32, 2);
            w.write_bool(true);
        }
        None => {
            w.write(0, 2);
            w.write_bool(false);
        }
    }
    w.write_bool(f.shoot);
    w.write(0, 4);
}

fn read_frame(r: &mut BitReader<'_>) -> Result<InputFrame, ProtoError> {
    let raw_dir = r.read(2)? as u8;
    let has_dir = r.read_bool()?;
    let shoot = r.read_bool()?;
    r.read(4)?;
    Ok(InputFrame {
        dir: if has_dir { Dir::from_u8(raw_dir) } else { None },
        shoot,
    })
}

pub fn encode_input(dg: &InputDatagram) -> Vec<u8> {
    let mut w = BitWriter::new();
    w.write(u32::from(DG_INPUT), 8);
    w.write(dg.tick, 32);
    for f in &dg.frames {
        write_frame(&mut w, f);
    }
    w.finish()
}

pub fn decode_input(bytes: &[u8]) -> Result<InputDatagram, ProtoError> {
    if bytes.len() < 8 {
        return Err(ProtoError::Truncated);
    }
    if bytes.len() > 8 {
        return Err(ProtoError::BadValue("długość datagramu wejścia"));
    }
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    if tag != DG_INPUT {
        return Err(ProtoError::BadTag(tag));
    }
    let tick = r.read(32)?;
    let mut frames = [InputFrame::default(); REDUNDANCY];
    for f in &mut frames {
        *f = read_frame(&mut r)?;
    }
    Ok(InputDatagram { tick, frames })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Dir;

    fn dg() -> InputDatagram {
        InputDatagram {
            tick: 123_456,
            frames: [
                InputFrame {
                    dir: Some(Dir::Left),
                    shoot: true,
                },
                InputFrame {
                    dir: Some(Dir::Up),
                    shoot: false,
                },
                InputFrame {
                    dir: None,
                    shoot: true,
                },
            ],
        }
    }

    #[test]
    fn roundtrip_datagramu_wejscia() {
        let bytes = encode_input(&dg());
        assert_eq!(decode_input(&bytes).unwrap(), dg());
    }

    #[test]
    fn datagram_wejscia_miesci_sie_w_budzecie() {
        assert_eq!(encode_input(&dg()).len(), 8);
        assert!(encode_input(&dg()).len() <= MAX_INPUT_BYTES);
    }

    #[test]
    fn zly_tag_jest_odrzucany() {
        let mut bytes = encode_input(&dg());
        bytes[0] = 0x7F;
        assert_eq!(decode_input(&bytes), Err(ProtoError::BadTag(0x7F)));
    }

    #[test]
    fn urwany_datagram_jest_odrzucany() {
        let bytes = encode_input(&dg());
        assert_eq!(decode_input(&bytes[..5]), Err(ProtoError::Truncated));
        assert_eq!(decode_input(&[]), Err(ProtoError::Truncated));
        assert_eq!(decode_input(&[0x7F]), Err(ProtoError::Truncated));
    }

    #[test]
    fn zbyt_dlugi_datagram_jest_odrzucany() {
        let mut nine_bytes = encode_input(&dg());
        nine_bytes.push(0);
        assert_eq!(
            decode_input(&nine_bytes),
            Err(ProtoError::BadValue("długość datagramu wejścia"))
        );

        let oversized = vec![0; MAX_INPUT_BYTES + 1];
        assert_eq!(
            decode_input(&oversized),
            Err(ProtoError::BadValue("długość datagramu wejścia"))
        );
    }

    #[test]
    fn brak_kierunku_przezywa_roundtrip() {
        let d = InputDatagram {
            tick: 0,
            frames: [InputFrame::default(); REDUNDANCY],
        };
        let out = decode_input(&encode_input(&d)).unwrap();
        assert_eq!(out.frames[0].dir, None);
        assert!(!out.frames[0].shoot);
    }

    #[test]
    fn zarezerwowane_bity_sa_ignorowane_przy_odczycie() {
        let mut bytes = encode_input(&dg());
        bytes[5] |= 0b0000_1111;
        assert_eq!(decode_input(&bytes).unwrap().frames[0], dg().frames[0]);
    }
}
