//! Ręczne pakowanie bitów — protokół nie używa serde w ścieżce gorącej.
//! Kolejność bitów w bajcie: MSB-first (bit 7 zapisywany jako pierwszy).

use super::ProtoError;

pub struct BitWriter {
    buf: Vec<u8>,
    bit: u32,
}

impl BitWriter {
    pub fn new() -> Self {
        Self {
            buf: Vec::new(),
            bit: 0,
        }
    }

    pub fn write(&mut self, value: u32, bits: u32) {
        debug_assert!(bits <= 32, "pole szersze niż u32");
        debug_assert!(
            bits == 32 || value < (1u32 << bits),
            "wartość nie mieści się w polu"
        );
        for i in (0..bits).rev() {
            if self.bit == 0 {
                self.buf.push(0);
            }
            let last = self.buf.last_mut().expect("bajt dopisany wyżej");
            *last |= (((value >> i) & 1) as u8) << (7 - self.bit);
            self.bit = (self.bit + 1) % 8;
        }
    }

    pub fn write_bool(&mut self, v: bool) {
        self.write(u32::from(v), 1);
    }

    pub fn write_bytes(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.write(u32::from(*b), 8);
        }
    }

    pub fn bit_len(&self) -> usize {
        if self.bit == 0 {
            self.buf.len() * 8
        } else {
            (self.buf.len() - 1) * 8 + self.bit as usize
        }
    }

    pub fn finish(self) -> Vec<u8> {
        self.buf
    }
}

impl Default for BitWriter {
    fn default() -> Self {
        Self::new()
    }
}

pub struct BitReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> BitReader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub fn read(&mut self, bits: u32) -> Result<u32, ProtoError> {
        debug_assert!(bits <= 32);
        if self.pos + bits as usize > self.buf.len() * 8 {
            return Err(ProtoError::Truncated);
        }
        let mut out: u32 = 0;
        for _ in 0..bits {
            let byte = self.buf[self.pos / 8];
            let bit = (byte >> (7 - (self.pos % 8) as u8)) & 1;
            out = (out << 1) | u32::from(bit);
            self.pos += 1;
        }
        Ok(out)
    }

    pub fn read_bool(&mut self) -> Result<bool, ProtoError> {
        Ok(self.read(1)? == 1)
    }

    pub fn read_bytes(&mut self, out: &mut [u8]) -> Result<(), ProtoError> {
        for slot in out.iter_mut() {
            *slot = self.read(8)? as u8;
        }
        Ok(())
    }

    pub fn remaining_bits(&self) -> usize {
        self.buf.len() * 8 - self.pos
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zapis_i_odczyt_pol_niebajtowych() {
        let mut w = BitWriter::new();
        w.write(5, 3);
        w.write(1023, 10);
        w.write_bool(true);
        w.write(0xABCD, 16);
        let bytes = w.finish();
        assert_eq!(bytes.len(), 4);

        let mut r = BitReader::new(&bytes);
        assert_eq!(r.read(3).unwrap(), 5);
        assert_eq!(r.read(10).unwrap(), 1023);
        assert!(r.read_bool().unwrap());
        assert_eq!(r.read(16).unwrap(), 0xABCD);
    }

    #[test]
    fn odczyt_poza_bufor_daje_truncated() {
        let mut r = BitReader::new(&[0xFF]);
        assert_eq!(r.read(8).unwrap(), 0xFF);
        assert_eq!(r.read(1), Err(ProtoError::Truncated));
    }

    #[test]
    fn bajty_przechodza_bez_zmian() {
        let mut w = BitWriter::new();
        w.write(7, 4);
        w.write_bytes(&[1, 2, 3, 250]);
        let bytes = w.finish();
        let mut r = BitReader::new(&bytes);
        assert_eq!(r.read(4).unwrap(), 7);
        let mut out = [0u8; 4];
        r.read_bytes(&mut out).unwrap();
        assert_eq!(out, [1, 2, 3, 250]);
    }

    #[test]
    fn dopelnienie_koncowe_to_zera() {
        let mut w = BitWriter::new();
        w.write(1, 1);
        assert_eq!(w.finish(), vec![0b1000_0000]);
    }
}
