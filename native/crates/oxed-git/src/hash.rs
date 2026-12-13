use oxed_protocol::FileHashEntry;
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Read};
use std::path::Path;

const MAX_HASH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_HASH_FILES: usize = 500;
const BUFFER_SIZE: usize = 32 * 1024;

/// Computes SHA-256 + byte size + line count + binary flag in parallel (via rayon) for up to 500 relative paths under `root`.
/// Enforces canonical containment inside `root` (refuses traversal and escaping symlinks).
pub fn hash_files(root: &str, paths: &[String]) -> Result<Vec<FileHashEntry>, String> {
    let root_canon = fs::canonicalize(root).map_err(|e| format!("Invalid root {root}: {e}"))?;
    let capped = &paths[..paths.len().min(MAX_HASH_FILES)];
    let results = capped
        .par_iter()
        .map(|rel| {
            let missing = || FileHashEntry {
                path: rel.clone(),
                exists: false,
                bytes: 0,
                sha256: None,
                line_count: 0,
                binary: false,
            };
            if rel.is_empty() || rel.contains('\0') || Path::new(rel).is_absolute() {
                return missing();
            }
            let joined = root_canon.join(rel);
            let Ok(canon) = fs::canonicalize(&joined) else {
                return missing();
            };
            if !canon.starts_with(&root_canon) || !canon.is_file() {
                return missing();
            }
            hash_file(&canon, rel).unwrap_or_else(|_| missing())
        })
        .collect();

    Ok(results)
}

fn hash_file(path: &Path, rel: &str) -> io::Result<FileHashEntry> {
    let oversized = |bytes| FileHashEntry {
        path: rel.to_owned(),
        exists: true,
        bytes,
        sha256: None,
        line_count: 0,
        binary: true,
    };
    let size = fs::metadata(path)?.len();
    if size > MAX_HASH_FILE_BYTES {
        return Ok(oversized(size));
    }
    let mut file = fs::File::open(path)?;
    let mut buffer = [0_u8; BUFFER_SIZE];
    let mut hasher = Sha256::new();
    let mut bytes = 0_u64;
    let mut newlines = 0;
    let mut ends_in_lf = false;
    let mut binary = false;
    loop {
        let n = match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        // A file can grow after stat. Never publish a digest of a prefix.
        if bytes + n as u64 > MAX_HASH_FILE_BYTES {
            return Ok(oversized(file.metadata()?.len().max(bytes + n as u64)));
        }
        let chunk = &buffer[..n];
        hasher.update(chunk);
        let probe = 8000_usize.saturating_sub(bytes as usize).min(n);
        binary |= chunk[..probe].contains(&0);
        if !binary {
            newlines += chunk.iter().filter(|&&b| b == b'\n').count();
            ends_in_lf = chunk.ends_with(b"\n");
        }
        bytes += n as u64;
    }
    Ok(FileHashEntry {
        path: rel.to_owned(),
        exists: true,
        bytes,
        sha256: Some(hex::encode(hasher.finalize())),
        line_count: if binary || bytes == 0 {
            0
        } else {
            newlines + usize::from(!ends_in_lf)
        },
        binary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streaming_preserves_whole_file_semantics_at_boundaries() {
        let dir = std::env::temp_dir().join(format!("oxed-stream-hash-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("file");
        let max = MAX_HASH_FILE_BYTES as usize;
        for (len, nul) in [
            (0, None),
            (8001, Some(7999)),
            (8001, Some(8000)),
            (BUFFER_SIZE, None),
            (BUFFER_SIZE + 1, None),
            (max, None),
            (max + 1, None),
        ] {
            let mut data = vec![b'a'; len];
            if let Some(offset) = nul {
                data[offset] = 0;
            }
            if len >= BUFFER_SIZE {
                data[BUFFER_SIZE - 1] = b'\n';
            }
            fs::write(&path, &data).unwrap();
            let entry = hash_file(&path, "file").unwrap();
            assert_eq!(entry.bytes, len as u64);
            let binary = len > max || data[..len.min(8000)].contains(&0);
            assert_eq!(entry.binary, binary);
            assert_eq!(
                entry.line_count,
                if binary {
                    0
                } else {
                    data.split_inclusive(|b| *b == b'\n').count()
                }
            );
            assert_eq!(
                entry.sha256,
                (len <= max).then(|| hex::encode(Sha256::digest(&data)))
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
