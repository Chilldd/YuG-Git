//! 紧凑连续字节存储的提交 OID 列表。
//!
//! 相比 `Vec<String>`（每条 40 字符 SHA-1 占 24 字节头 + 40 字节独立堆分配 ≈ 64 字节 + 分配器开销），
//! `CompactOidList` 将全部 SHA-1（20 字节）或 SHA-256（32 字节）打包进单块连续 `Vec<u8>`，
//! 内存占用降低约 68%，且释放时仅需 1 次 `free`。

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CompactOidList {
    Empty,
    Packed { byte_len: u8, bytes: Vec<u8> },
    Fallback(Vec<String>),
}

impl CompactOidList {
    pub(crate) fn from_hex_strings(oids: Vec<String>) -> Self {
        let Some(first) = oids.first() else {
            return Self::Empty;
        };
        let hex_len = first.len();
        let byte_len: u8 = match hex_len {
            40 => 20,
            64 => 32,
            _ => return Self::Fallback(oids),
        };
        let mut bytes = Vec::with_capacity(oids.len().saturating_mul(byte_len as usize));
        for oid in &oids {
            if oid.len() != hex_len || !push_hex_bytes(oid.as_bytes(), &mut bytes) {
                return Self::Fallback(oids);
            }
        }
        Self::Packed { byte_len, bytes }
    }

    pub(crate) fn len(&self) -> usize {
        match self {
            Self::Empty => 0,
            Self::Packed { byte_len, bytes } => bytes.len() / (*byte_len as usize),
            Self::Fallback(list) => list.len(),
        }
    }

    #[allow(dead_code)]
    pub(crate) fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// 仅在需要分页读取时将当前窗口解码为小写十六进制字符串，避免全量解码占用堆内存。
    pub(crate) fn slice_to_strings(&self, start: usize, end: usize) -> Vec<String> {
        let total = self.len();
        let start = start.min(total);
        let end = end.min(total);
        if start >= end {
            return Vec::new();
        }
        match self {
            Self::Empty => Vec::new(),
            Self::Packed { byte_len, bytes } => {
                let stride = *byte_len as usize;
                let mut out = Vec::with_capacity(end - start);
                for idx in start..end {
                    let chunk = &bytes[idx * stride..(idx + 1) * stride];
                    out.push(encode_hex_lower(chunk));
                }
                out
            }
            Self::Fallback(list) => list[start..end].to_vec(),
        }
    }

    #[cfg(test)]
    pub(crate) fn to_strings(&self) -> Vec<String> {
        self.slice_to_strings(0, self.len())
    }
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn push_hex_bytes(hex: &[u8], out: &mut Vec<u8>) -> bool {
    for pair in hex.chunks_exact(2) {
        let (Some(hi), Some(lo)) = (hex_nibble(pair[0]), hex_nibble(pair[1])) else {
            return false;
        };
        out.push((hi << 4) | lo);
    }
    true
}

fn encode_hex_lower(raw: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut buf = Vec::with_capacity(raw.len() * 2);
    for &byte in raw {
        buf.push(HEX[(byte >> 4) as usize]);
        buf.push(HEX[(byte & 0x0f) as usize]);
    }
    // SAFETY: `HEX` 中全部为有效 ASCII 十六进制字符。
    unsafe { String::from_utf8_unchecked(buf) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_sha1_and_sha256_compactly() {
        let sha1 = vec![
            "0123456789abcdef0123456789abcdef01234567".to_owned(),
            "fedcba9876543210fedcba9876543210fedcba98".to_owned(),
        ];
        let compact = CompactOidList::from_hex_strings(sha1.clone());
        assert!(matches!(compact, CompactOidList::Packed { byte_len: 20, .. }));
        assert_eq!(compact.len(), 2);
        assert_eq!(compact.to_strings(), sha1);
        assert_eq!(compact.slice_to_strings(1, 2), vec![sha1[1].clone()]);

        let sha256 = vec!["ab".repeat(32)];
        let compact256 = CompactOidList::from_hex_strings(sha256.clone());
        assert!(matches!(compact256, CompactOidList::Packed { byte_len: 32, .. }));
        assert_eq!(compact256.to_strings(), sha256);
    }
}
