//! Deterministic SHA-256 certificate/key fingerprints, 6-digit grouped pairing code
//! normalization/verification, and constant-time challenge-nonce verification (`oxed-remote`).

use crate::hmac_sha256;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// Computes the raw 32-byte SHA-256 digest of a certificate DER blob or public key.
pub fn sha256_fingerprint_bytes(der_or_key: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(der_or_key);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Formats raw digest bytes as uppercase colon-separated hex pairs (`AA:BB:...`).
pub fn format_fingerprint_hex(digest: &[u8]) -> String {
    if digest.is_empty() {
        return String::new();
    }
    let hex_upper = hex::encode_upper(digest);
    let mut out = String::with_capacity(digest.len() * 3 - 1);
    for (idx, chunk) in hex_upper.as_bytes().chunks_exact(2).enumerate() {
        if idx > 0 {
            out.push(':');
        }
        out.push(chunk[0] as char);
        out.push(chunk[1] as char);
    }
    out
}

/// Computes a deterministic SHA-256 fingerprint formatted as `AA:BB:...` (32 bytes, 95 chars).
pub fn format_sha256_fingerprint(der_or_key: &[u8]) -> String {
    let digest = sha256_fingerprint_bytes(der_or_key);
    format_fingerprint_hex(&digest)
}

/// Verifies a certificate/key against an expected SHA-256 fingerprint in constant time.
/// Accepts colon-separated, hyphen-separated, space-separated, or plain hex (case-insensitive).
pub fn verify_sha256_fingerprint(der_or_key: &[u8], expected_fingerprint: &str) -> bool {
    let cleaned: String = expected_fingerprint
        .chars()
        .filter(|c| !matches!(c, ':' | '-' | ' ' | '\t' | '\r' | '\n'))
        .collect();
    let Ok(expected_bytes) = hex::decode(&cleaned) else {
        return false;
    };
    if expected_bytes.len() != 32 {
        return false;
    }
    let actual = sha256_fingerprint_bytes(der_or_key);
    bool::from(actual.ct_eq(&expected_bytes))
}

/// Normalizes a 6-digit or grouped pairing code (e.g., `"123-456"`, `"123 456"`, `"123456"`)
/// into a canonical 6-digit numeric string.
pub fn normalize_pairing_code(raw: &str) -> Result<String, &'static str> {
    let mut digits = String::with_capacity(6);
    for ch in raw.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if matches!(ch, '-' | ' ' | '\t' | '\r' | '\n') {
            continue;
        } else {
            return Err("invalid_pairing_code");
        }
    }
    if digits.len() != 6 {
        return Err("invalid_pairing_code");
    }
    Ok(digits)
}

/// Formats a 6-digit or grouped pairing code into canonical grouped display form (`XXX-XXX`).
pub fn format_grouped_pairing_code(raw: &str) -> Result<String, &'static str> {
    let normalized = normalize_pairing_code(raw)?;
    Ok(format!("{}-{}", &normalized[..3], &normalized[3..]))
}

/// Constant-time verification of two 6-digit / grouped pairing codes.
pub fn verify_pairing_code(expected: &str, provided: &str) -> bool {
    let (Ok(norm_expected), Ok(norm_provided)) = (
        normalize_pairing_code(expected),
        normalize_pairing_code(provided),
    ) else {
        return false;
    };
    bool::from(norm_expected.as_bytes().ct_eq(norm_provided.as_bytes()))
}

/// Constant-time comparison of a challenge nonce. Rejects empty nonces or mismatched lengths.
pub fn verify_challenge_nonce(expected_nonce: &[u8], provided_nonce: &[u8]) -> bool {
    if expected_nonce.is_empty() || expected_nonce.len() != provided_nonce.len() {
        return false;
    }
    bool::from(expected_nonce.ct_eq(provided_nonce))
}

/// Constant-time verification of an HMAC-SHA256 challenge-nonce response (hex-encoded).
pub fn verify_challenge_response(secret_key: &[u8], nonce: &[u8], response_hex: &str) -> bool {
    if nonce.is_empty() {
        return false;
    }
    let Ok(provided) = hex::decode(response_hex.trim()) else {
        return false;
    };
    if provided.len() != 32 {
        return false;
    }
    let expected = hmac_sha256(secret_key, nonce);
    bool::from(expected.ct_eq(&provided))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_and_verifies_deterministic_sha256_fingerprint() {
        // SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
        let fp = format_sha256_fingerprint(b"");
        assert_eq!(fp.len(), 95);
        assert_eq!(
            fp,
            "E3:B0:C4:42:98:FC:1C:14:9A:FB:F4:C8:99:6F:B9:24:27:AE:41:E4:64:9B:93:4C:A4:95:99:1B:78:52:B8:55"
        );
        assert!(verify_sha256_fingerprint(b"", &fp));
        assert!(verify_sha256_fingerprint(b"", &fp.to_ascii_lowercase()));
        assert!(verify_sha256_fingerprint(
            b"",
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        ));
        assert!(!verify_sha256_fingerprint(b"other-cert", &fp));
        assert!(!verify_sha256_fingerprint(b"", "not-hex"));
        assert!(!verify_sha256_fingerprint(b"", "E3:B0:C4"));
    }

    #[test]
    fn normalizes_formats_and_verifies_pairing_codes() {
        assert_eq!(normalize_pairing_code("123456"), Ok("123456".to_string()));
        assert_eq!(normalize_pairing_code("123-456"), Ok("123456".to_string()));
        assert_eq!(normalize_pairing_code(" 123 456 \n"), Ok("123456".to_string()));
        assert_eq!(format_grouped_pairing_code("482910"), Ok("482-910".to_string()));

        assert_eq!(normalize_pairing_code("12345"), Err("invalid_pairing_code"));
        assert_eq!(normalize_pairing_code("1234567"), Err("invalid_pairing_code"));
        assert_eq!(normalize_pairing_code("12a-456"), Err("invalid_pairing_code"));

        assert!(verify_pairing_code("482-910", "482 910"));
        assert!(verify_pairing_code("482910", "482-910"));
        assert!(!verify_pairing_code("482-910", "482-911"));
        assert!(!verify_pairing_code("482-910", "invalid"));
    }

    #[test]
    fn verifies_challenge_nonces_and_hmac_responses_in_constant_time() {
        let nonce = b"oxe-challenge-nonce-9f8e7d6c";
        assert!(verify_challenge_nonce(nonce, nonce));
        assert!(!verify_challenge_nonce(nonce, b"oxe-challenge-nonce-9f8e7d6d"));
        assert!(!verify_challenge_nonce(nonce, b"short"));
        assert!(!verify_challenge_nonce(b"", b""));

        let key = b"device-pairing-shared-secret";
        let response = hex::encode(hmac_sha256(key, nonce));
        assert!(verify_challenge_response(key, nonce, &response));
        assert!(verify_challenge_response(key, nonce, &response.to_ascii_uppercase()));
        assert!(!verify_challenge_response(key, b"different-nonce", &response));
        assert!(!verify_challenge_response(key, b"", &response));
        assert!(!verify_challenge_response(key, nonce, "deadbeef"));
    }
}
