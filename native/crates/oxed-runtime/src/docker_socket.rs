//! Direct Docker/Podman Engine API client over local Named Pipe / Unix Domain Socket.
//! Zero `docker.exe` / `podman.exe` spawns!

use oxed_protocol::{DockerContainerSummary, DockerContainersResult};
use serde::Deserialize;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Debug, Deserialize)]
struct RawContainer {
    #[serde(rename = "Id")]
    id: String,
    #[serde(rename = "Names", default)]
    names: Vec<String>,
    #[serde(rename = "Image", default)]
    image: String,
    #[serde(rename = "State", default)]
    state: String,
    #[serde(rename = "Status", default)]
    status: String,
    #[serde(rename = "Created", default)]
    created: i64,
}

fn decode_chunked(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len());
    let mut pos = 0;
    while pos < body.len() {
        let Some(crlf) = body[pos..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let len_str = std::str::from_utf8(&body[pos..pos + crlf])
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let Ok(chunk_len) = usize::from_str_radix(len_str, 16) else {
            break;
        };
        pos += crlf + 2;
        if chunk_len == 0 {
            break;
        }
        let end = (pos + chunk_len).min(body.len());
        out.extend_from_slice(&body[pos..end]);
        pos = (end + 2).min(body.len());
    }
    out
}

fn extract_http_body(raw: &[u8]) -> Result<Vec<u8>, String> {
    let Some(sep) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err("Malformed HTTP response from Docker socket".into());
    };
    let headers = String::from_utf8_lossy(&raw[..sep]);
    let status_line = headers.lines().next().unwrap_or("");
    if !status_line.contains(" 200 ") {
        return Err(format!("Docker API returned: {status_line}"));
    }
    let body = &raw[sep + 4..];
    if headers.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        Ok(decode_chunked(body))
    } else {
        Ok(body.to_vec())
    }
}

async fn http_get_local_socket(socket_path: &str, http_path: &str) -> Result<Vec<u8>, String> {
    let req = format!(
        "GET {http_path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAccept: application/json\r\n\r\n"
    );

    #[cfg(windows)]
    {
        use tokio::net::windows::named_pipe::ClientOptions;
        let mut client = ClientOptions::new()
            .open(socket_path)
            .map_err(|e| format!("Cannot open Docker pipe {socket_path}: {e}"))?;
        client
            .write_all(req.as_bytes())
            .await
            .map_err(|e| format!("Write to Docker pipe failed: {e}"))?;
        let mut raw = Vec::new();
        tokio::time::timeout(Duration::from_secs(3), client.read_to_end(&mut raw))
            .await
            .map_err(|_| "Timed out reading Docker pipe".to_string())?
            .map_err(|e| format!("Read from Docker pipe failed: {e}"))?;
        extract_http_body(&raw)
    }

    #[cfg(unix)]
    {
        use tokio::net::UnixStream;
        let mut stream = UnixStream::connect(socket_path)
            .await
            .map_err(|e| format!("Cannot connect to Docker socket {socket_path}: {e}"))?;
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|e| format!("Write to Docker socket failed: {e}"))?;
        let mut raw = Vec::new();
        tokio::time::timeout(Duration::from_secs(3), stream.read_to_end(&mut raw))
            .await
            .map_err(|_| "Timed out reading Docker socket".to_string())?
            .map_err(|e| format!("Read from Docker socket failed: {e}"))?;
        extract_http_body(&raw)
    }
}

/// Lists Docker/Podman containers directly over the local engine socket (zero CLI spawns).
pub async fn list_docker_containers(all: bool, socket_override: Option<&str>) -> DockerContainersResult {
    let default_socket = if cfg!(windows) {
        r"\\.\pipe\docker_engine"
    } else {
        "/var/run/docker.sock"
    };
    let socket = socket_override.filter(|s| !s.is_empty()).unwrap_or(default_socket);
    let path = if all {
        "/containers/json?all=true"
    } else {
        "/containers/json"
    };

    match http_get_local_socket(socket, path).await {
        Ok(body) => match serde_json::from_slice::<Vec<RawContainer>>(&body) {
            Ok(raw_list) => {
                let containers = raw_list
                    .into_iter()
                    .map(|c| {
                        let name = c
                            .names
                            .first()
                            .map(|n| n.trim_start_matches('/').to_string())
                            .unwrap_or_default();
                        DockerContainerSummary {
                            id: c.id.chars().take(12).collect(),
                            name,
                            image: c.image,
                            state: c.state,
                            status: c.status,
                            created: c.created,
                        }
                    })
                    .collect();
                DockerContainersResult {
                    available: true,
                    containers,
                    error: None,
                }
            }
            Err(e) => DockerContainersResult {
                available: false,
                containers: Vec::new(),
                error: Some(format!("Invalid Docker JSON: {e}")),
            },
        },
        Err(e) => DockerContainersResult {
            available: false,
            containers: Vec::new(),
            error: Some(e),
        },
    }
}
