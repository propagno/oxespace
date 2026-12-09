//! High-throughput binary length-prefixed framed wire codec with IEEE CRC32 integrity.
//!
//! Wire layout (big-endian / network byte order):
//! ```text
//! +--------+---------+------+-------+----------+-----------+-------------+---------+--------+
//! | Magic  | Version | Kind | Flags | Reserved | Stream ID | Payload Len | Payload | CRC32  |
//! | 2 B    | 1 B     | 1 B  | 1 B   | 3 B      | 4 B       | 4 B         | N B     | 4 B    |
//! +--------+---------+------+-------+----------+-----------+-------------+---------+--------+
//! |<--------------------- 16-byte fixed header ------------------------->|         |<- 4B ->|
//! |<------------------------- covered by IEEE CRC32 ------------------------------>|
//! ```

use std::fmt;

use crate::PTY_DAEMON_MAX_FRAME_BYTES;

/// Two-byte magic prefix identifying an OXESpace binary frame (`"OX"`).
pub const FRAME_MAGIC: [u8; 2] = *b"OX";

/// Current binary wire format version.
pub const FRAME_WIRE_VERSION: u8 = 1;

/// Fixed size of the binary frame header in bytes.
pub const FRAME_HEADER_LEN: usize = 16;

/// Fixed size of the trailing IEEE CRC32 checksum in bytes.
pub const FRAME_TRAILER_LEN: usize = 4;

/// Total per-frame framing overhead (header + CRC32 trailer).
pub const FRAME_OVERHEAD_LEN: usize = FRAME_HEADER_LEN + FRAME_TRAILER_LEN;

/// Minimum buffer read offset before `FrameDecoder` compacts consumed bytes.
const DECODER_COMPACT_THRESHOLD: usize = 64 * 1024;

/// Bitfield flag constants for [`FrameHeader::flags`].
pub mod frame_flags {
    /// No flags set.
    pub const FLAG_NONE: u8 = 0x00;
    /// Marks the final frame sent by the sender on this stream (half-close / FIN).
    pub const FLAG_END_STREAM: u8 = 0x01;
    /// Payload is compressed using the negotiated session codec.
    pub const FLAG_COMPRESSED: u8 = 0x02;
    /// Frame carries priority scheduling metadata.
    pub const FLAG_PRIORITY: u8 = 0x04;
    /// Abruptly terminates a stream (used with [`super::FrameKind::StreamClose`]).
    pub const FLAG_RESET: u8 = 0x08;
    /// Acknowledgement flag (e.g., heartbeat or control reply).
    pub const FLAG_ACK: u8 = 0x10;
}

/// Logical frame kind encoded in byte 3 of [`FrameHeader`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum FrameKind {
    RpcRequest = 0x01,
    RpcResponse = 0x02,
    PtyData = 0x03,
    Heartbeat = 0x04,
    Control = 0x05,
    StreamData = 0x06,
    StreamClose = 0x07,
    WindowUpdate = 0x08,
}

impl FrameKind {
    /// Returns the wire discriminant byte for this frame kind.
    #[inline]
    pub const fn as_u8(self) -> u8 {
        self as u8
    }
}

impl TryFrom<u8> for FrameKind {
    type Error = CodecError;

    fn try_from(raw: u8) -> Result<Self, Self::Error> {
        match raw {
            0x01 => Ok(Self::RpcRequest),
            0x02 => Ok(Self::RpcResponse),
            0x03 => Ok(Self::PtyData),
            0x04 => Ok(Self::Heartbeat),
            0x05 => Ok(Self::Control),
            0x06 => Ok(Self::StreamData),
            0x07 => Ok(Self::StreamClose),
            0x08 => Ok(Self::WindowUpdate),
            _ => Err(CodecError::UnknownFrameKind { raw }),
        }
    }
}

/// Errors returned by [`encode_frame`], [`encode_frame_into`], [`FrameHeader::decode`],
/// and [`FrameDecoder`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodecError {
    /// Payload exceeds the configured `max_frame_bytes` DoS cap or `u32::MAX`.
    PayloadTooLarge { length: usize, max: usize },
    /// Trailing IEEE CRC32 did not match the computed checksum over header + payload.
    ChecksumMismatch { expected: u32, actual: u32 },
    /// Frame did not start with [`FRAME_MAGIC`].
    InvalidMagic { found: [u8; 2] },
    /// Frame wire version is not supported by this codec.
    UnsupportedVersion { found: u8, expected: u8 },
    /// Frame kind byte does not correspond to any known [`FrameKind`].
    UnknownFrameKind { raw: u8 },
}

impl fmt::Display for CodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PayloadTooLarge { length, max } => {
                write!(f, "frame payload length {length} exceeds max {max} bytes")
            }
            Self::ChecksumMismatch { expected, actual } => {
                write!(
                    f,
                    "frame CRC32 mismatch: expected 0x{expected:08x}, computed 0x{actual:08x}"
                )
            }
            Self::InvalidMagic { found } => {
                write!(
                    f,
                    "invalid frame magic: expected {:02x?}, found {:02x?}",
                    FRAME_MAGIC, found
                )
            }
            Self::UnsupportedVersion { found, expected } => {
                write!(
                    f,
                    "unsupported frame wire version {found} (expected {expected})"
                )
            }
            Self::UnknownFrameKind { raw } => {
                write!(f, "unknown frame kind byte: 0x{raw:02x}")
            }
        }
    }
}

impl std::error::Error for CodecError {}

/// Decoded 16-byte fixed header of a binary wire frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameHeader {
    pub version: u8,
    pub kind: FrameKind,
    pub flags: u8,
    pub stream_id: u32,
    pub payload_len: u32,
}

impl FrameHeader {
    /// Creates a new header using [`FRAME_WIRE_VERSION`].
    #[inline]
    pub const fn new(kind: FrameKind, flags: u8, stream_id: u32, payload_len: u32) -> Self {
        Self {
            version: FRAME_WIRE_VERSION,
            kind,
            flags,
            stream_id,
            payload_len,
        }
    }

    /// Returns `true` if all bits in `mask` are set in [`Self::flags`].
    #[inline]
    pub const fn has_flag(self, mask: u8) -> bool {
        (self.flags & mask) == mask
    }

    /// Serializes this header into a fixed 16-byte big-endian array.
    pub fn encode_to(&self, out: &mut [u8; FRAME_HEADER_LEN]) {
        out[0] = FRAME_MAGIC[0];
        out[1] = FRAME_MAGIC[1];
        out[2] = self.version;
        out[3] = self.kind.as_u8();
        out[4] = self.flags;
        out[5] = 0;
        out[6] = 0;
        out[7] = 0;
        out[8..12].copy_from_slice(&self.stream_id.to_be_bytes());
        out[12..16].copy_from_slice(&self.payload_len.to_be_bytes());
    }

    /// Parses and validates a 16-byte header slice without panicking.
    pub fn decode(bytes: &[u8; FRAME_HEADER_LEN]) -> Result<Self, CodecError> {
        let magic = [bytes[0], bytes[1]];
        if magic != FRAME_MAGIC {
            return Err(CodecError::InvalidMagic { found: magic });
        }

        let version = bytes[2];
        if version != FRAME_WIRE_VERSION {
            return Err(CodecError::UnsupportedVersion {
                found: version,
                expected: FRAME_WIRE_VERSION,
            });
        }

        let kind = FrameKind::try_from(bytes[3])?;
        let flags = bytes[4];
        let stream_id = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        let payload_len = u32::from_be_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);

        Ok(Self {
            version,
            kind,
            flags,
            stream_id,
            payload_len,
        })
    }
}

/// Complete binary wire frame with header and owned payload bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub header: FrameHeader,
    pub payload: Vec<u8>,
}

impl Frame {
    /// Constructs a new frame whose header `payload_len` matches `payload.len()`.
    ///
    /// Note: if `payload.len() > u32::MAX as usize`, `payload_len` saturates to `u32::MAX`
    /// and [`encode_frame`] will reject it with [`CodecError::PayloadTooLarge`].
    pub fn new(kind: FrameKind, flags: u8, stream_id: u32, payload: Vec<u8>) -> Self {
        let payload_len = u32::try_from(payload.len()).unwrap_or(u32::MAX);
        Self {
            header: FrameHeader::new(kind, flags, stream_id, payload_len),
            payload,
        }
    }

    /// Constructs a `WindowUpdate` frame carrying a 4-byte big-endian credit increment.
    pub fn window_update(stream_id: u32, increment: u32) -> Self {
        Self::new(
            FrameKind::WindowUpdate,
            frame_flags::FLAG_NONE,
            stream_id,
            increment.to_be_bytes().to_vec(),
        )
    }

    /// Constructs a `StreamClose` frame (graceful FIN when `reset == false`, abrupt RST when `true`).
    pub fn stream_close(stream_id: u32, reset: bool) -> Self {
        let flags = if reset {
            frame_flags::FLAG_RESET
        } else {
            frame_flags::FLAG_END_STREAM
        };
        Self::new(FrameKind::StreamClose, flags, stream_id, Vec::new())
    }

    /// Constructs a `Heartbeat` frame on `stream_id` (typically stream 0).
    pub fn heartbeat(stream_id: u32, ack: bool) -> Self {
        let flags = if ack {
            frame_flags::FLAG_ACK
        } else {
            frame_flags::FLAG_NONE
        };
        Self::new(FrameKind::Heartbeat, flags, stream_id, Vec::new())
    }
}

/// Compile-time IEEE 802.3 CRC-32 lookup table (reflected polynomial `0xEDB8_8320`).
const CRC32_IEEE_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

#[inline]
fn crc32_step(mut state: u32, data: &[u8]) -> u32 {
    for &byte in data {
        let idx = ((state ^ u32::from(byte)) & 0xFF) as usize;
        state = (state >> 8) ^ CRC32_IEEE_TABLE[idx];
    }
    state
}

/// Computes the standard IEEE 802.3 CRC-32 checksum (ISO-HDLC / Ethernet / PNG / zlib).
///
/// For the canonical check string `b"123456789"`, this returns `0xCBF4_3926`.
pub fn crc32_ieee(data: &[u8]) -> u32 {
    !crc32_step(0xFFFF_FFFF, data)
}

/// Computes the IEEE 802.3 CRC-32 checksum across multiple contiguous slices without copying.
pub fn crc32_ieee_slices(slices: &[&[u8]]) -> u32 {
    let mut state = 0xFFFF_FFFFu32;
    for slice in slices {
        state = crc32_step(state, slice);
    }
    !state
}

/// Encodes `frame` into a freshly allocated wire byte buffer, enforcing `max_frame_bytes`.
pub fn encode_frame(frame: &Frame, max_frame_bytes: usize) -> Result<Vec<u8>, CodecError> {
    let mut out = Vec::with_capacity(FRAME_OVERHEAD_LEN.saturating_add(frame.payload.len()));
    encode_frame_into(frame, max_frame_bytes, &mut out)?;
    Ok(out)
}

/// Appends the wire encoding of `frame` onto `out`, enforcing `max_frame_bytes`.
///
/// Returns the total number of bytes appended to `out`.
pub fn encode_frame_into(
    frame: &Frame,
    max_frame_bytes: usize,
    out: &mut Vec<u8>,
) -> Result<usize, CodecError> {
    let payload_len = frame.payload.len();
    if payload_len > max_frame_bytes {
        return Err(CodecError::PayloadTooLarge {
            length: payload_len,
            max: max_frame_bytes,
        });
    }
    let payload_len_u32 = u32::try_from(payload_len).map_err(|_| CodecError::PayloadTooLarge {
        length: payload_len,
        max: max_frame_bytes,
    })?;

    let wire_header = FrameHeader {
        version: frame.header.version,
        kind: frame.header.kind,
        flags: frame.header.flags,
        stream_id: frame.header.stream_id,
        payload_len: payload_len_u32,
    };

    let mut header_bytes = [0u8; FRAME_HEADER_LEN];
    wire_header.encode_to(&mut header_bytes);

    let checksum = crc32_ieee_slices(&[&header_bytes, &frame.payload]);
    let total_len = FRAME_OVERHEAD_LEN + payload_len;

    out.reserve(total_len);
    out.extend_from_slice(&header_bytes);
    out.extend_from_slice(&frame.payload);
    out.extend_from_slice(&checksum.to_be_bytes());

    Ok(total_len)
}

/// Streaming zero-panic decoder for length-prefixed binary wire frames.
///
/// Supports arbitrary chunk boundaries (1-byte trickle reads or coalesced multi-frame buffers),
/// enforces `max_frame_bytes` immediately upon header inspection to prevent memory exhaustion,
/// and verifies IEEE CRC32 integrity on every decoded frame.
#[derive(Debug)]
pub struct FrameDecoder {
    buf: Vec<u8>,
    read_pos: usize,
    max_frame_bytes: usize,
    frames_decoded: u64,
    bytes_decoded: u64,
}

impl FrameDecoder {
    /// Creates a decoder with an explicit maximum payload size cap in bytes.
    pub fn new(max_frame_bytes: usize) -> Self {
        Self {
            buf: Vec::new(),
            read_pos: 0,
            max_frame_bytes,
            frames_decoded: 0,
            bytes_decoded: 0,
        }
    }

    /// Creates a decoder using [`PTY_DAEMON_MAX_FRAME_BYTES`] as the payload cap.
    pub fn with_default_limit() -> Self {
        Self::new(PTY_DAEMON_MAX_FRAME_BYTES)
    }

    /// Returns the configured maximum payload size in bytes.
    #[inline]
    pub const fn max_frame_bytes(&self) -> usize {
        self.max_frame_bytes
    }

    /// Returns the number of unread bytes currently buffered.
    #[inline]
    pub fn buffered_len(&self) -> usize {
        self.buf.len().saturating_sub(self.read_pos)
    }

    /// Total frames successfully decoded by this instance.
    #[inline]
    pub const fn frames_decoded(&self) -> u64 {
        self.frames_decoded
    }

    /// Total wire bytes (including headers and trailers) consumed by valid frames.
    #[inline]
    pub const fn bytes_decoded(&self) -> u64 {
        self.bytes_decoded
    }

    /// Appends raw bytes read from the underlying IPC pipe or Unix socket.
    pub fn push(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        if self.read_pos == self.buf.len() {
            self.buf.clear();
            self.read_pos = 0;
        }
        self.buf.extend_from_slice(chunk);
    }

    /// Discards all buffered bytes and resets the read cursor.
    pub fn clear(&mut self) {
        self.buf.clear();
        self.read_pos = 0;
    }

    /// Attempts to decode the next complete frame from the internal buffer.
    ///
    /// - Returns `Ok(None)` when more bytes are needed.
    /// - Returns `Ok(Some(frame))` when a complete, CRC-verified frame is available.
    /// - Returns `Err(CodecError)` on framing, DoS-limit, or checksum violations.
    pub fn decode_next(&mut self) -> Result<Option<Frame>, CodecError> {
        let available = self.buffered_len();
        if available < FRAME_HEADER_LEN {
            return Ok(None);
        }

        let unread = &self.buf[self.read_pos..];
        let mut header_arr = [0u8; FRAME_HEADER_LEN];
        header_arr.copy_from_slice(&unread[..FRAME_HEADER_LEN]);

        let header = FrameHeader::decode(&header_arr)?;

        let payload_len =
            usize::try_from(header.payload_len).map_err(|_| CodecError::PayloadTooLarge {
                length: usize::MAX,
                max: self.max_frame_bytes,
            })?;

        if payload_len > self.max_frame_bytes {
            return Err(CodecError::PayloadTooLarge {
                length: payload_len,
                max: self.max_frame_bytes,
            });
        }

        let total_len = FRAME_HEADER_LEN
            .checked_add(payload_len)
            .and_then(|n| n.checked_add(FRAME_TRAILER_LEN))
            .ok_or(CodecError::PayloadTooLarge {
                length: payload_len,
                max: self.max_frame_bytes,
            })?;

        if available < total_len {
            return Ok(None);
        }

        let payload_end = FRAME_HEADER_LEN + payload_len;
        let frame_body = &unread[..payload_end];
        let trailer = &unread[payload_end..total_len];
        let expected_crc = u32::from_be_bytes([trailer[0], trailer[1], trailer[2], trailer[3]]);
        let actual_crc = crc32_ieee(frame_body);

        if expected_crc != actual_crc {
            self.advance(total_len);
            return Err(CodecError::ChecksumMismatch {
                expected: expected_crc,
                actual: actual_crc,
            });
        }

        let payload = unread[FRAME_HEADER_LEN..payload_end].to_vec();
        self.advance(total_len);
        self.frames_decoded = self.frames_decoded.saturating_add(1);
        self.bytes_decoded = self.bytes_decoded.saturating_add(total_len as u64);

        Ok(Some(Frame { header, payload }))
    }

    /// Decodes all complete frames currently buffered, stopping on the first error.
    pub fn decode_all(&mut self) -> Result<Vec<Frame>, CodecError> {
        let mut frames = Vec::new();
        while let Some(frame) = self.decode_next()? {
            frames.push(frame);
        }
        Ok(frames)
    }

    fn advance(&mut self, n: usize) {
        self.read_pos = self.read_pos.saturating_add(n).min(self.buf.len());
        if self.read_pos == self.buf.len() {
            self.buf.clear();
            self.read_pos = 0;
        } else if self.read_pos >= DECODER_COMPACT_THRESHOLD
            && self.read_pos.saturating_mul(2) >= self.buf.len()
        {
            self.buf.drain(..self.read_pos);
            self.read_pos = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_ieee_matches_standard_vector() {
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32_ieee(b""), 0x0000_0000);
        assert_eq!(
            crc32_ieee_slices(&[b"1234", b"567", b"89"]),
            0xCBF4_3926
        );
    }

    #[test]
    fn roundtrip_all_frame_kinds() {
        let kinds = [
            FrameKind::RpcRequest,
            FrameKind::RpcResponse,
            FrameKind::PtyData,
            FrameKind::Heartbeat,
            FrameKind::Control,
            FrameKind::StreamData,
            FrameKind::StreamClose,
            FrameKind::WindowUpdate,
        ];

        let mut decoder = FrameDecoder::with_default_limit();
        for (idx, kind) in kinds.into_iter().enumerate() {
            let payload = format!("payload-{idx}").into_bytes();
            let flags = if idx % 2 == 0 {
                frame_flags::FLAG_PRIORITY | frame_flags::FLAG_END_STREAM
            } else {
                frame_flags::FLAG_NONE
            };
            let frame = Frame::new(kind, flags, (idx as u32) + 1, payload);
            let encoded = encode_frame(&frame, PTY_DAEMON_MAX_FRAME_BYTES).expect("encode");
            decoder.push(&encoded);
            let decoded = decoder
                .decode_next()
                .expect("decode")
                .expect("complete frame");
            assert_eq!(decoded, frame);
        }
        assert_eq!(decoder.frames_decoded(), kinds.len() as u64);
        assert_eq!(decoder.buffered_len(), 0);
    }

    #[test]
    fn partial_chunk_reassembly_byte_by_byte() {
        let frame = Frame::new(
            FrameKind::PtyData,
            frame_flags::FLAG_NONE,
            42,
            b"\x1b[32mhello from oxed pty\x1b[0m".to_vec(),
        );
        let wire = encode_frame(&frame, 4096).expect("encode");

        let mut decoder = FrameDecoder::new(4096);
        for (i, byte) in wire.iter().enumerate() {
            decoder.push(&[*byte]);
            let res = decoder.decode_next().expect("no error on partial chunk");
            if i + 1 < wire.len() {
                assert!(res.is_none(), "unexpected frame at byte {i}");
            } else {
                assert_eq!(res.expect("final byte completes frame"), frame);
            }
        }
        assert_eq!(decoder.buffered_len(), 0);
    }

    #[test]
    fn coalesced_multiple_frames_in_single_buffer() {
        let frames = vec![
            Frame::new(FrameKind::Control, frame_flags::FLAG_NONE, 0, b"init".to_vec()),
            Frame::new(FrameKind::RpcRequest, frame_flags::FLAG_PRIORITY, 7, b"{\"op\":\"ping\"}".to_vec()),
            Frame::window_update(7, 65_536),
            Frame::stream_close(7, false),
        ];

        let mut coalesced = Vec::new();
        for f in &frames {
            encode_frame_into(f, 4096, &mut coalesced).expect("encode_into");
        }

        let mut decoder = FrameDecoder::new(4096);
        // Feed in two awkward uneven chunks cutting right through the middle of frame 2.
        let split = coalesced.len() / 2;
        decoder.push(&coalesced[..split]);
        let mut decoded = decoder.decode_all().expect("first batch");
        decoder.push(&coalesced[split..]);
        decoded.extend(decoder.decode_all().expect("second batch"));

        assert_eq!(decoded, frames);
        assert_eq!(decoder.buffered_len(), 0);
    }

    #[test]
    fn detects_crc_corruption_in_payload_and_header() {
        let frame = Frame::new(
            FrameKind::StreamData,
            frame_flags::FLAG_NONE,
            9,
            b"integrity-protected-bytes".to_vec(),
        );
        let mut wire = encode_frame(&frame, 4096).expect("encode");

        // Flip a bit in the payload.
        wire[FRAME_HEADER_LEN + 3] ^= 0x01;
        let mut decoder = FrameDecoder::new(4096);
        decoder.push(&wire);
        let err = decoder.decode_next().expect_err("must detect payload bitflip");
        assert!(matches!(err, CodecError::ChecksumMismatch { .. }));

        // Flip a bit in the stream_id header field.
        let mut wire2 = encode_frame(&frame, 4096).expect("encode");
        wire2[11] ^= 0x80;
        decoder.clear();
        decoder.push(&wire2);
        let err2 = decoder.decode_next().expect_err("must detect header bitflip");
        assert!(matches!(err2, CodecError::ChecksumMismatch { .. }));
    }

    #[test]
    fn rejects_oversized_frame_for_dos_protection() {
        let payload = vec![0xAA; 1025];
        let frame = Frame::new(FrameKind::PtyData, frame_flags::FLAG_NONE, 1, payload);

        // Encoder enforces cap.
        let enc_err = encode_frame(&frame, 1024).expect_err("encoder must reject");
        assert_eq!(
            enc_err,
            CodecError::PayloadTooLarge {
                length: 1025,
                max: 1024
            }
        );

        // Decoder rejects as soon as header arrives, even without full payload bytes.
        let wire = encode_frame(&frame, 4096).expect("encode under larger cap");
        let mut decoder = FrameDecoder::new(1024);
        decoder.push(&wire[..FRAME_HEADER_LEN]);
        let dec_err = decoder
            .decode_next()
            .expect_err("decoder must reject on header alone");
        assert_eq!(
            dec_err,
            CodecError::PayloadTooLarge {
                length: 1025,
                max: 1024
            }
        );
    }

    #[test]
    fn rejects_invalid_magic_version_and_unknown_kind() {
        let mut decoder = FrameDecoder::new(4096);

        // Bad magic
        let mut bad_magic = [0u8; FRAME_HEADER_LEN];
        bad_magic[0] = b'N';
        bad_magic[1] = b'O';
        decoder.push(&bad_magic);
        assert_eq!(
            decoder.decode_next(),
            Err(CodecError::InvalidMagic { found: *b"NO" })
        );

        // Bad version
        decoder.clear();
        let mut bad_ver = [0u8; FRAME_HEADER_LEN];
        bad_ver[0..2].copy_from_slice(&FRAME_MAGIC);
        bad_ver[2] = 99;
        bad_ver[3] = FrameKind::Heartbeat.as_u8();
        decoder.push(&bad_ver);
        assert_eq!(
            decoder.decode_next(),
            Err(CodecError::UnsupportedVersion {
                found: 99,
                expected: FRAME_WIRE_VERSION
            })
        );

        // Unknown frame kind
        decoder.clear();
        let mut bad_kind = [0u8; FRAME_HEADER_LEN];
        bad_kind[0..2].copy_from_slice(&FRAME_MAGIC);
        bad_kind[2] = FRAME_WIRE_VERSION;
        bad_kind[3] = 0xFE;
        decoder.push(&bad_kind);
        assert_eq!(
            decoder.decode_next(),
            Err(CodecError::UnknownFrameKind { raw: 0xFE })
        );
    }
}
