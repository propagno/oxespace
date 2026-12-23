//! Pure-Rust zero-dependency LZ77/RLE block compressor and decompressor.
//!
//! Optimized for terminal scrollback, ANSI escape logs, and JSON snapshots with
//! strict `max_output_bytes` zip-bomb DoS protection and Adler-32 integrity checks.
//!
//! # Block Wire Layout (big-endian)
//!
//! ```text
//! +---------+---------+-------+------------------+----------+------------------+
//! | Magic   | Version | Flags | Uncompressed Len | Adler-32 | Payload          |
//! | 4 B     | 1 B     | 1 B   | 4 B              | 4 B      | M B              |
//! +---------+---------+-------+------------------+----------+------------------+
//! |<--------------- 14-byte fixed header ------------------>|
//! ```
//!
//! - `Flags == 0x00` (`FLAG_COMPRESSED`): LZ4-style token stream supporting
//!   overlapping RLE back-references (`offset < match_len`).
//! - `Flags == 0x01` (`FLAG_STORED`): raw uncompressed bytes, selected
//!   automatically whenever compression does not strictly shrink the payload.

use std::fmt;

/// Four-byte magic prefix identifying an OXESpace LZ77/RLE block (`"OXLZ"`).
pub const BLOCK_MAGIC: [u8; 4] = *b"OXLZ";

/// Current block wire format version.
pub const BLOCK_VERSION: u8 = 1;

/// Fixed size of the block header in bytes.
pub const BLOCK_HEADER_LEN: usize = 14;

/// Payload is encoded as an LZ77/RLE token stream.
pub const FLAG_COMPRESSED: u8 = 0x00;

/// Payload is stored raw (uncompressed).
pub const FLAG_STORED: u8 = 0x01;

/// Minimum back-reference match length in bytes.
const MIN_MATCH: usize = 4;

/// Maximum back-reference distance encodable in a `u16` offset.
const MAX_OFFSET: usize = u16::MAX as usize;

/// Number of slots in the 4-byte match hash table (16,384 entries = 64 KiB heap).
const HASH_TABLE_BITS: u32 = 14;
const HASH_TABLE_SIZE: usize = 1 << HASH_TABLE_BITS;

/// Sentinel value representing an empty slot in the match hash table.
const HASH_EMPTY: u32 = u32::MAX;

/// Adler-32 prime modulus (RFC 1950).
const ADLER32_MOD: u32 = 65521;

/// Parsed 14-byte block header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlockHeader {
    pub version: u8,
    pub flags: u8,
    pub uncompressed_len: u32,
    pub checksum: u32,
}

impl BlockHeader {
    /// Returns `true` if the block payload is stored raw without LZ77 encoding.
    #[inline]
    pub const fn is_stored(&self) -> bool {
        self.flags == FLAG_STORED
    }

    /// Encodes this header into a 14-byte big-endian array.
    pub fn encode(&self) -> [u8; BLOCK_HEADER_LEN] {
        let mut out = [0u8; BLOCK_HEADER_LEN];
        out[0..4].copy_from_slice(&BLOCK_MAGIC);
        out[4] = self.version;
        out[5] = self.flags;
        out[6..10].copy_from_slice(&self.uncompressed_len.to_be_bytes());
        out[10..14].copy_from_slice(&self.checksum.to_be_bytes());
        out
    }

    /// Decodes and validates a 14-byte block header.
    pub fn decode(bytes: &[u8]) -> Result<Self, CompressionError> {
        if bytes.len() < BLOCK_HEADER_LEN {
            return Err(CompressionError::TruncatedHeader {
                actual: bytes.len(),
                expected: BLOCK_HEADER_LEN,
            });
        }

        let magic = [bytes[0], bytes[1], bytes[2], bytes[3]];
        if magic != BLOCK_MAGIC {
            return Err(CompressionError::InvalidMagic { found: magic });
        }

        let version = bytes[4];
        if version != BLOCK_VERSION {
            return Err(CompressionError::UnsupportedVersion {
                found: version,
                expected: BLOCK_VERSION,
            });
        }

        let flags = bytes[5];
        if flags != FLAG_COMPRESSED && flags != FLAG_STORED {
            return Err(CompressionError::InvalidFlags { flags });
        }

        let uncompressed_len = u32::from_be_bytes([bytes[6], bytes[7], bytes[8], bytes[9]]);
        let checksum = u32::from_be_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]);

        Ok(Self {
            version,
            flags,
            uncompressed_len,
            checksum,
        })
    }
}

/// Telemetry collected during a single [`compress_block_with_stats`] call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompressionStats {
    /// Original uncompressed input length in bytes.
    pub input_bytes: usize,
    /// Final encoded block length in bytes (including the 14-byte header).
    pub output_bytes: usize,
    /// `true` when the block fell back to raw storage (`FLAG_STORED`).
    pub stored_raw: bool,
    /// Number of bytes emitted as literals during LZ77 encoding (0 if stored raw).
    pub literal_bytes: usize,
    /// Number of bytes covered by back-reference matches (0 if stored raw).
    pub matched_bytes: usize,
    /// Total number of back-reference matches emitted (0 if stored raw).
    pub match_count: usize,
}

impl CompressionStats {
    /// Compression ratio (`output_bytes / input_bytes`). Returns `1.0` for empty input.
    pub fn ratio(&self) -> f64 {
        if self.input_bytes == 0 {
            return 1.0;
        }
        self.output_bytes as f64 / self.input_bytes as f64
    }

    /// Net bytes saved (`input_bytes - output_bytes`); negative when overhead exceeds savings.
    pub fn savings_bytes(&self) -> isize {
        self.input_bytes as isize - self.output_bytes as isize
    }

    /// Percentage reduction in size (`(1 - ratio) * 100.0`). Returns `0.0` for empty input.
    pub fn savings_percent(&self) -> f64 {
        if self.input_bytes == 0 {
            return 0.0;
        }
        (1.0 - self.ratio()) * 100.0
    }
}

/// Errors produced by [`compress_block`], [`compress_block_with_stats`],
/// [`decompress_block`], and [`inspect_block_header`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CompressionError {
    /// Input exceeds the 4 GiB `u32::MAX` block length limit.
    InputTooLarge { length: usize, max: usize },
    /// Input slice is shorter than the 14-byte header.
    TruncatedHeader { actual: usize, expected: usize },
    /// Header magic bytes do not equal [`BLOCK_MAGIC`].
    InvalidMagic { found: [u8; 4] },
    /// Block wire format version is not supported.
    UnsupportedVersion { found: u8, expected: u8 },
    /// Header flags byte contains unknown or unsupported bits.
    InvalidFlags { flags: u8 },
    /// Header declares an uncompressed size exceeding `max_output_bytes` (zip-bomb guard).
    OutputLimitExceeded { declared: usize, max: usize },
    /// Compressed or stored payload ended unexpectedly before completing a token.
    TruncatedPayload { offset: usize },
    /// Back-reference offset is zero or points before the start of decoded output.
    InvalidMatchOffset { offset: usize, output_len: usize },
    /// Arithmetic overflow while decoding an extended literal or match length.
    LengthOverflow,
    /// Decoded output length does not match the length declared in the header.
    LengthMismatch { expected: usize, actual: usize },
    /// Adler-32 checksum over decoded bytes did not match the header checksum.
    ChecksumMismatch { expected: u32, actual: u32 },
}

impl fmt::Display for CompressionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InputTooLarge { length, max } => {
                write!(f, "input length {length} exceeds maximum block size {max}")
            }
            Self::TruncatedHeader { actual, expected } => {
                write!(
                    f,
                    "truncated block header: got {actual} bytes, expected at least {expected}"
                )
            }
            Self::InvalidMagic { found } => {
                write!(
                    f,
                    "invalid block magic: expected {:?}, found {:?}",
                    BLOCK_MAGIC, found
                )
            }
            Self::UnsupportedVersion { found, expected } => {
                write!(
                    f,
                    "unsupported block version: found {found}, expected {expected}"
                )
            }
            Self::InvalidFlags { flags } => {
                write!(f, "invalid block flags: 0x{flags:02x}")
            }
            Self::OutputLimitExceeded { declared, max } => {
                write!(
                    f,
                    "declared uncompressed length {declared} exceeds max_output_bytes {max}"
                )
            }
            Self::TruncatedPayload { offset } => {
                write!(f, "truncated block payload at payload byte offset {offset}")
            }
            Self::InvalidMatchOffset { offset, output_len } => {
                write!(
                    f,
                    "invalid LZ77 match offset {offset} with decoded output length {output_len}"
                )
            }
            Self::LengthOverflow => {
                write!(f, "integer overflow while decoding extended token length")
            }
            Self::LengthMismatch { expected, actual } => {
                write!(
                    f,
                    "decoded length mismatch: header declared {expected} bytes, decoded {actual}"
                )
            }
            Self::ChecksumMismatch { expected, actual } => {
                write!(
                    f,
                    "Adler-32 checksum mismatch: expected 0x{expected:08x}, computed 0x{actual:08x}"
                )
            }
        }
    }
}

impl std::error::Error for CompressionError {}

/// Computes an RFC 1950 Adler-32 checksum over `data`.
pub fn adler32(data: &[u8]) -> u32 {
    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    // 5552 is the largest chunk size guaranteed not to overflow u32 before modulo.
    for chunk in data.chunks(5552) {
        for &byte in chunk {
            s1 += u32::from(byte);
            s2 += s1;
        }
        s1 %= ADLER32_MOD;
        s2 %= ADLER32_MOD;
    }
    (s2 << 16) | s1
}

/// Parses and validates only the 14-byte header of an encoded block without decompressing.
pub fn inspect_block_header(input: &[u8]) -> Result<BlockHeader, CompressionError> {
    BlockHeader::decode(input)
}

/// Compresses `input` into a self-contained binary block with header and Adler-32 checksum.
///
/// Automatically falls back to raw storage (`FLAG_STORED`) when the LZ77/RLE stream
/// does not strictly shrink the payload, capping worst-case expansion to [`BLOCK_HEADER_LEN`].
pub fn compress_block(input: &[u8]) -> Result<Vec<u8>, CompressionError> {
    let (block, _) = compress_block_with_stats(input)?;
    Ok(block)
}

/// Compresses `input` and returns both the encoded block and [`CompressionStats`].
pub fn compress_block_with_stats(
    input: &[u8],
) -> Result<(Vec<u8>, CompressionStats), CompressionError> {
    let uncompressed_len =
        u32::try_from(input.len()).map_err(|_| CompressionError::InputTooLarge {
            length: input.len(),
            max: u32::MAX as usize,
        })?;

    let checksum = adler32(input);

    // Tiny inputs (< MIN_MATCH) cannot contain any 4-byte back-reference; store raw.
    if input.len() < MIN_MATCH {
        let header = BlockHeader {
            version: BLOCK_VERSION,
            flags: FLAG_STORED,
            uncompressed_len,
            checksum,
        };
        let mut out = Vec::with_capacity(BLOCK_HEADER_LEN + input.len());
        out.extend_from_slice(&header.encode());
        out.extend_from_slice(input);
        let stats = CompressionStats {
            input_bytes: input.len(),
            output_bytes: out.len(),
            stored_raw: true,
            literal_bytes: 0,
            matched_bytes: 0,
            match_count: 0,
        };
        return Ok((out, stats));
    }

    let encoded = encode_lz77_payload(input);

    // Only emit compressed payload if it strictly reduces byte count.
    if encoded.payload.len() < input.len() {
        let header = BlockHeader {
            version: BLOCK_VERSION,
            flags: FLAG_COMPRESSED,
            uncompressed_len,
            checksum,
        };
        let mut out = Vec::with_capacity(BLOCK_HEADER_LEN + encoded.payload.len());
        out.extend_from_slice(&header.encode());
        out.extend_from_slice(&encoded.payload);
        let stats = CompressionStats {
            input_bytes: input.len(),
            output_bytes: out.len(),
            stored_raw: false,
            literal_bytes: encoded.literal_bytes,
            matched_bytes: encoded.matched_bytes,
            match_count: encoded.match_count,
        };
        Ok((out, stats))
    } else {
        let header = BlockHeader {
            version: BLOCK_VERSION,
            flags: FLAG_STORED,
            uncompressed_len,
            checksum,
        };
        let mut out = Vec::with_capacity(BLOCK_HEADER_LEN + input.len());
        out.extend_from_slice(&header.encode());
        out.extend_from_slice(input);
        let stats = CompressionStats {
            input_bytes: input.len(),
            output_bytes: out.len(),
            stored_raw: true,
            literal_bytes: 0,
            matched_bytes: 0,
            match_count: 0,
        };
        Ok((out, stats))
    }
}

/// Decompresses a block produced by [`compress_block`], enforcing `max_output_bytes`
/// before allocating output memory and verifying the Adler-32 integrity checksum.
pub fn decompress_block(
    input: &[u8],
    max_output_bytes: usize,
) -> Result<Vec<u8>, CompressionError> {
    let header = BlockHeader::decode(input)?;
    let expected_len = header.uncompressed_len as usize;

    if expected_len > max_output_bytes {
        return Err(CompressionError::OutputLimitExceeded {
            declared: expected_len,
            max: max_output_bytes,
        });
    }

    let payload = &input[BLOCK_HEADER_LEN..];

    if header.is_stored() {
        if payload.len() != expected_len {
            return Err(CompressionError::LengthMismatch {
                expected: expected_len,
                actual: payload.len(),
            });
        }
        let actual_checksum = adler32(payload);
        if actual_checksum != header.checksum {
            return Err(CompressionError::ChecksumMismatch {
                expected: header.checksum,
                actual: actual_checksum,
            });
        }
        return Ok(payload.to_vec());
    }

    // Cap initial reservation so a tiny crafted payload claiming a huge valid
    // `expected_len` cannot trigger an upfront multi-megabyte allocation.
    let initial_cap = expected_len.min(payload.len().saturating_mul(8).max(256));
    let mut output = Vec::with_capacity(initial_cap);
    let mut cursor = 0usize;

    while cursor < payload.len() {
        let tag = payload[cursor];
        cursor += 1;

        let lit_nib = usize::from(tag >> 4);
        let match_nib = usize::from(tag & 0x0F);

        let lit_len = if lit_nib == 15 {
            read_len_ext(payload, &mut cursor, 15, expected_len)?
        } else {
            lit_nib
        };

        let lit_end = cursor
            .checked_add(lit_len)
            .ok_or(CompressionError::LengthOverflow)?;
        if lit_end > payload.len() {
            return Err(CompressionError::TruncatedPayload { offset: cursor });
        }

        let next_out_len = output
            .len()
            .checked_add(lit_len)
            .ok_or(CompressionError::LengthOverflow)?;
        if next_out_len > expected_len {
            return Err(CompressionError::LengthMismatch {
                expected: expected_len,
                actual: next_out_len,
            });
        }

        output.extend_from_slice(&payload[cursor..lit_end]);
        cursor = lit_end;

        if match_nib == 0 {
            continue;
        }

        if cursor + 2 > payload.len() {
            return Err(CompressionError::TruncatedPayload { offset: cursor });
        }
        let offset = usize::from(u16::from_be_bytes([payload[cursor], payload[cursor + 1]]));
        cursor += 2;

        if offset == 0 || offset > output.len() {
            return Err(CompressionError::InvalidMatchOffset {
                offset,
                output_len: output.len(),
            });
        }

        let match_len = if match_nib == 15 {
            read_len_ext(payload, &mut cursor, 15 + MIN_MATCH - 1, expected_len)?
        } else {
            match_nib + (MIN_MATCH - 1)
        };

        let after_match_len = output
            .len()
            .checked_add(match_len)
            .ok_or(CompressionError::LengthOverflow)?;
        if after_match_len > expected_len {
            return Err(CompressionError::LengthMismatch {
                expected: expected_len,
                actual: after_match_len,
            });
        }

        let copy_start = output.len() - offset;
        if offset >= match_len {
            output.extend_from_within(copy_start..copy_start + match_len);
        } else {
            // Overlapping match (RLE or periodic pattern): copy byte-by-byte so
            // newly appended bytes feed subsequent iterations.
            output.reserve(match_len);
            for i in 0..match_len {
                let b = output[copy_start + i];
                output.push(b);
            }
        }
    }

    if output.len() != expected_len {
        return Err(CompressionError::LengthMismatch {
            expected: expected_len,
            actual: output.len(),
        });
    }

    let actual_checksum = adler32(&output);
    if actual_checksum != header.checksum {
        return Err(CompressionError::ChecksumMismatch {
            expected: header.checksum,
            actual: actual_checksum,
        });
    }

    Ok(output)
}

struct EncodedPayload {
    payload: Vec<u8>,
    literal_bytes: usize,
    matched_bytes: usize,
    match_count: usize,
}

#[inline]
fn hash4(data: &[u8], pos: usize) -> usize {
    let word = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]);
    ((word.wrapping_mul(2_654_435_761)) >> (32 - HASH_TABLE_BITS)) as usize
}

fn encode_lz77_payload(input: &[u8]) -> EncodedPayload {
    let mut hash_table = vec![HASH_EMPTY; HASH_TABLE_SIZE];
    let mut payload = Vec::with_capacity(input.len() / 2 + 32);

    let mut pos = 0usize;
    let mut anchor = 0usize;
    let mut literal_bytes = 0usize;
    let mut matched_bytes = 0usize;
    let mut match_count = 0usize;

    let limit = input.len().saturating_sub(MIN_MATCH);

    while pos <= limit {
        let h = hash4(input, pos);
        let candidate = hash_table[h];
        hash_table[h] = pos as u32;

        let mut best_offset = 0usize;
        let mut best_len = 0usize;

        // Fast-path RLE check (`offset == 1`): catches long repeated spaces,
        // box-drawing borders, and zero runs regardless of hash collisions.
        if pos > 0 && input[pos] == input[pos - 1] {
            let run_byte = input[pos - 1];
            let max_len = input.len() - pos;
            let mut rle_len = 1usize;
            while rle_len < max_len && input[pos + rle_len] == run_byte {
                rle_len += 1;
            }
            if rle_len >= MIN_MATCH {
                best_offset = 1;
                best_len = rle_len;
            }
        }

        // Hash-table back-reference lookup within the 64 KiB sliding window.
        if candidate != HASH_EMPTY {
            let cand = candidate as usize;
            let dist = pos - cand;
            if (1..=MAX_OFFSET).contains(&dist)
                && input[cand] == input[pos]
                && input[cand + 1] == input[pos + 1]
                && input[cand + 2] == input[pos + 2]
                && input[cand + 3] == input[pos + 3]
            {
                let max_len = input.len() - pos;
                let mut mlen = MIN_MATCH;
                while mlen < max_len && input[cand + mlen] == input[pos + mlen] {
                    mlen += 1;
                }
                if mlen > best_len {
                    best_offset = dist;
                    best_len = mlen;
                }
            }
        }

        if best_len >= MIN_MATCH {
            let literals = &input[anchor..pos];
            emit_match_token(&mut payload, literals, best_offset as u16, best_len);
            literal_bytes += literals.len();
            matched_bytes += best_len;
            match_count += 1;

            // Keep the hash table warm across the skipped span without O(N) cost on giant runs.
            let next_pos = pos + best_len;
            if pos + 1 <= limit {
                let h_next = hash4(input, pos + 1);
                hash_table[h_next] = (pos + 1) as u32;
            }
            if best_len >= 6 && next_pos >= 2 && next_pos - 2 <= limit {
                let tail = next_pos - 2;
                let h_tail = hash4(input, tail);
                hash_table[h_tail] = tail as u32;
            }

            pos = next_pos;
            anchor = pos;
        } else {
            pos += 1;
        }
    }

    if anchor < input.len() {
        let trailing = &input[anchor..];
        emit_literal_only_token(&mut payload, trailing);
        literal_bytes += trailing.len();
    }

    EncodedPayload {
        payload,
        literal_bytes,
        matched_bytes,
        match_count,
    }
}

fn emit_match_token(out: &mut Vec<u8>, literals: &[u8], offset: u16, match_len: usize) {
    debug_assert!(offset >= 1);
    debug_assert!(match_len >= MIN_MATCH);

    let lit_len = literals.len();
    let lit_nib = lit_len.min(15) as u8;

    let match_code = match_len - (MIN_MATCH - 1);
    let match_nib = match_code.min(15) as u8;

    out.push((lit_nib << 4) | match_nib);
    if lit_len >= 15 {
        write_len_ext(out, lit_len - 15);
    }
    out.extend_from_slice(literals);
    out.extend_from_slice(&offset.to_be_bytes());
    if match_code >= 15 {
        write_len_ext(out, match_code - 15);
    }
}

fn emit_literal_only_token(out: &mut Vec<u8>, literals: &[u8]) {
    let lit_len = literals.len();
    let lit_nib = lit_len.min(15) as u8;
    out.push(lit_nib << 4);
    if lit_len >= 15 {
        write_len_ext(out, lit_len - 15);
    }
    out.extend_from_slice(literals);
}

fn write_len_ext(out: &mut Vec<u8>, mut extra: usize) {
    while extra >= 255 {
        out.push(255);
        extra -= 255;
    }
    out.push(extra as u8);
}

fn read_len_ext(
    payload: &[u8],
    cursor: &mut usize,
    base: usize,
    max_total: usize,
) -> Result<usize, CompressionError> {
    let mut total = base;
    loop {
        let b = *payload
            .get(*cursor)
            .ok_or(CompressionError::TruncatedPayload { offset: *cursor })?;
        *cursor += 1;
        total = total
            .checked_add(usize::from(b))
            .ok_or(CompressionError::LengthOverflow)?;
        if total > max_total {
            return Err(CompressionError::LengthMismatch {
                expected: max_total,
                actual: total,
            });
        }
        if b < 255 {
            return Ok(total);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic xorshift64* PRNG for incompressible random-data tests.
    fn pseudo_random_bytes(len: usize, mut seed: u64) -> Vec<u8> {
        let mut out = Vec::with_capacity(len);
        for _ in 0..len {
            seed ^= seed >> 12;
            seed ^= seed << 25;
            seed ^= seed >> 27;
            let val = seed.wrapping_mul(0x2545_F491_4F6C_DD1D);
            out.push((val >> 56) as u8);
        }
        out
    }

    #[test]
    fn roundtrip_empty_and_tiny_inputs() {
        for sample in [&b""[..], b"a", b"ab", b"abc", b"abcd", b"aaaa"] {
            let block = compress_block(sample).expect("compress tiny input");
            let decoded = decompress_block(&block, 1024).expect("decompress tiny input");
            assert_eq!(decoded, sample);
        }

        let (empty_block, stats) = compress_block_with_stats(&[]).expect("compress empty");
        assert_eq!(empty_block.len(), BLOCK_HEADER_LEN);
        assert!(stats.stored_raw);
        assert_eq!(stats.ratio(), 1.0);
        assert_eq!(stats.savings_percent(), 0.0);
    }

    #[test]
    fn roundtrip_highly_repetitive_rle_data() {
        let input = vec![b'X'; 128 * 1024];
        let (block, stats) = compress_block_with_stats(&input).expect("compress RLE");

        assert!(!stats.stored_raw);
        assert!(
            block.len() < 1024,
            "128 KiB run should compress below 1 KiB, got {} bytes",
            block.len()
        );
        assert!(stats.savings_percent() > 99.0);

        let decoded = decompress_block(&block, 256 * 1024).expect("decompress RLE");
        assert_eq!(decoded, input);
    }

    #[test]
    fn roundtrip_ansi_terminal_scrollback() {
        let mut log = String::new();
        for i in 0..400 {
            log.push_str(&format!(
                "\x1b[38;5;242m2026-12-09T14:18:{:02}.{:03}Z\x1b[0m \
                 \x1b[1;32m[INFO]\x1b[0m \x1b[36moxed::pty\x1b[0m \
                 session=term-main-{:02} cols=120 rows=40 status=ok   \
                 ........................................\r\n",
                i % 60,
                (i * 17) % 1000,
                i % 4
            ));
        }

        let input = log.as_bytes();
        let (block, stats) = compress_block_with_stats(input).expect("compress ANSI log");
        assert!(!stats.stored_raw);
        assert!(
            stats.ratio() < 0.25,
            "expected >75% reduction on ANSI scrollback, got ratio {:.3}",
            stats.ratio()
        );
        assert!(stats.match_count > 100);

        let decoded = decompress_block(&block, input.len()).expect("decompress ANSI log");
        assert_eq!(decoded, input);
    }

    #[test]
    fn roundtrip_json_snapshot() {
        let mut entries = Vec::new();
        for i in 0..250 {
            entries.push(format!(
                r#"{{"sessionId":"sess-{:04}","pid":{},"cols":120,"rows":40,"cwd":"/home/dev/oxespace","alive":true,"process":"claude-code"}}"#,
                i,
                10_000 + i
            ));
        }
        let json = format!(r#"{{"version":1,"sessions":[{}]}}"#, entries.join(","));
        let input = json.as_bytes();

        let (block, stats) = compress_block_with_stats(input).expect("compress JSON");
        assert!(!stats.stored_raw);
        assert!(
            stats.ratio() < 0.20,
            "expected >80% reduction on JSON snapshot, got ratio {:.3}",
            stats.ratio()
        );

        let decoded = decompress_block(&block, input.len() + 64).expect("decompress JSON");
        assert_eq!(decoded, input);
    }

    #[test]
    fn roundtrip_incompressible_random_data_falls_back_to_stored() {
        let input = pseudo_random_bytes(32 * 1024, 0xCAFE_BABE_DEAD_BEEF);
        let (block, stats) = compress_block_with_stats(&input).expect("compress random");

        assert!(stats.stored_raw, "random bytes should fall back to raw storage");
        assert_eq!(block.len(), input.len() + BLOCK_HEADER_LEN);
        assert_eq!(stats.savings_bytes(), -(BLOCK_HEADER_LEN as isize));

        let header = inspect_block_header(&block).expect("inspect header");
        assert!(header.is_stored());
        assert_eq!(header.uncompressed_len as usize, input.len());

        let decoded = decompress_block(&block, input.len()).expect("decompress random");
        assert_eq!(decoded, input);
    }

    #[test]
    fn roundtrip_periodic_overlapping_patterns() {
        let pattern = b"ABC123\x1b[0m";
        let mut input = Vec::with_capacity(pattern.len() * 2000);
        for _ in 0..2000 {
            input.extend_from_slice(pattern);
        }

        let (block, stats) = compress_block_with_stats(&input).expect("compress periodic");
        assert!(!stats.stored_raw);
        assert!(block.len() < 256);

        let decoded = decompress_block(&block, input.len()).expect("decompress periodic");
        assert_eq!(decoded, input);
    }

    #[test]
    fn zip_bomb_rejected_by_max_output_bytes() {
        // 512 KiB of zeroes compresses down to ~2 KiB, simulating a high-ratio zip bomb.
        let bomb_input = vec![0u8; 512 * 1024];
        let block = compress_block(&bomb_input).expect("compress bomb");
        assert!(block.len() < 4096);

        let err = decompress_block(&block, 64 * 1024).expect_err("must reject zip bomb");
        assert_eq!(
            err,
            CompressionError::OutputLimitExceeded {
                declared: 512 * 1024,
                max: 64 * 1024,
            }
        );

        // Also reject a forged 14-byte header claiming 1 GiB without allocating.
        let forged_header = BlockHeader {
            version: BLOCK_VERSION,
            flags: FLAG_COMPRESSED,
            uncompressed_len: 1024 * 1024 * 1024,
            checksum: 1,
        }
        .encode();
        let err = decompress_block(&forged_header, 16 * 1024 * 1024)
            .expect_err("must reject forged header");
        assert_eq!(
            err,
            CompressionError::OutputLimitExceeded {
                declared: 1024 * 1024 * 1024,
                max: 16 * 1024 * 1024,
            }
        );
    }

    #[test]
    fn rejects_truncated_and_corrupt_blocks() {
        // Truncated header
        assert!(matches!(
            decompress_block(&[0x4F, 0x58, 0x4C], 1024),
            Err(CompressionError::TruncatedHeader {
                actual: 3,
                expected: BLOCK_HEADER_LEN
            })
        ));

        // Bad magic
        let mut bad_magic = compress_block(b"hello world hello world").unwrap();
        bad_magic[0] = b'X';
        assert!(matches!(
            decompress_block(&bad_magic, 1024),
            Err(CompressionError::InvalidMagic { .. })
        ));

        // Unsupported version
        let mut bad_ver = compress_block(b"hello world hello world").unwrap();
        bad_ver[4] = 99;
        assert_eq!(
            decompress_block(&bad_ver, 1024),
            Err(CompressionError::UnsupportedVersion {
                found: 99,
                expected: BLOCK_VERSION,
            })
        );

        // Invalid flags
        let mut bad_flags = compress_block(b"hello world hello world").unwrap();
        bad_flags[5] = 0x7F;
        assert_eq!(
            decompress_block(&bad_flags, 1024),
            Err(CompressionError::InvalidFlags { flags: 0x7F })
        );

        // Truncated compressed payload
        let input = b"oxespace terminal line ".repeat(64);
        let compressed = compress_block(&input).unwrap();
        let truncated = &compressed[..compressed.len() - 3];
        assert!(decompress_block(truncated, input.len() * 2).is_err());

        // Corrupted byte in compressed payload (checksum or structural failure)
        let mut corrupted = compressed.clone();
        let mid = BLOCK_HEADER_LEN + (corrupted.len() - BLOCK_HEADER_LEN) / 2;
        corrupted[mid] ^= 0xFF;
        assert!(decompress_block(&corrupted, input.len() * 2).is_err());

        // Corrupted byte in stored block triggers ChecksumMismatch
        let rand_input = pseudo_random_bytes(256, 42);
        let mut stored = compress_block(&rand_input).unwrap();
        stored[BLOCK_HEADER_LEN + 10] ^= 0x01;
        assert!(matches!(
            decompress_block(&stored, 1024),
            Err(CompressionError::ChecksumMismatch { .. })
        ));

        // Zero match offset in hand-crafted compressed stream
        let header = BlockHeader {
            version: BLOCK_VERSION,
            flags: FLAG_COMPRESSED,
            uncompressed_len: 8,
            checksum: adler32(b"AAAAAAAA"),
        };
        let mut zero_offset_block = header.encode().to_vec();
        // tag: 1 literal ('A'), match_nib = 1 (match_len = 4), offset = 0 (invalid)
        zero_offset_block.extend_from_slice(&[0x11, b'A', 0x00, 0x00]);
        assert_eq!(
            decompress_block(&zero_offset_block, 64),
            Err(CompressionError::InvalidMatchOffset {
                offset: 0,
                output_len: 1,
            })
        );
    }
}
