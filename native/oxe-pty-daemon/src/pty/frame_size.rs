// Tamanho adicional de cada byte na codificação compacta de serde_json.
// A tabela evita uma cadeia de comparações por byte dentro do mutex.
const EXTRA: [u8; 256] = {
    let mut table = [0; 256];
    let mut i = 0;
    while i < 32 {
        table[i] = match i {
            8 | 9 | 10 | 12 | 13 => 1, // \b, \t, \n, \f, \r
            _ => 5,                    // \u00xx
        };
        i += 1;
    }
    table[b'"' as usize] = 1;
    table[b'\\' as usize] = 1;
    table
};

const fn escaped_len(text: &str) -> usize {
    let bytes = text.as_bytes();
    let mut len = bytes.len();
    let mut i = 0;
    while i < bytes.len() {
        len += EXTRA[bytes[i] as usize] as usize;
        i += 1;
    }
    len
}

/// Estimativa apenas para reserva. O serializador continua responsável pelo protocolo.
pub(super) const fn data_line_capacity(session_id: &str, data: &str) -> usize {
    const ENVELOPE: usize = br#"{"event":"data","sessionId":"","data":""}"#.len() + 1; // LF
    ENVELOPE + escaped_len(session_id) + escaped_len(data)
}
