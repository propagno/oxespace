//! Full Docker Engine `/containers/json` parser, safe container ID validator,
//! and HTTP/1.1 local-socket request builder for container lifecycle actions.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Mapped container port entry extracted from Docker Engine `/containers/json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContainerPort {
    pub host_ip: Option<String>,
    pub host_port: Option<u16>,
    pub container_port: u16,
    pub protocol: String,
}

/// Complete container metadata parsed from Docker Engine `/containers/json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FullDockerContainer {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub created_at: i64,
    pub ports: Vec<ContainerPort>,
    pub labels: BTreeMap<String, String>,
}

/// Supported Docker container lifecycle and inspection actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum ContainerAction {
    Start,
    Stop,
    Restart,
    Pause,
    Unpause,
    Logs { tail: Option<u32> },
}

#[derive(Debug, Deserialize)]
struct RawDockerPort {
    #[serde(rename = "IP", default)]
    ip: Option<String>,
    #[serde(rename = "PrivatePort", default)]
    private_port: u16,
    #[serde(rename = "PublicPort", default)]
    public_port: Option<u16>,
    #[serde(rename = "Type", default)]
    port_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawFullContainer {
    #[serde(rename = "Id")]
    id: String,
    #[serde(rename = "Names", default)]
    names: Option<Vec<String>>,
    #[serde(rename = "Image", default)]
    image: String,
    #[serde(rename = "State", default)]
    state: String,
    #[serde(rename = "Status", default)]
    status: String,
    #[serde(rename = "Created", default)]
    created: i64,
    #[serde(rename = "Ports", default)]
    ports: Option<Vec<RawDockerPort>>,
    #[serde(rename = "Labels", default)]
    labels: Option<BTreeMap<String, String>>,
}

/// Validates a Docker container identifier or name against `/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/`.
pub fn assert_container_id(id: &str) -> Result<&str, String> {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 128 {
        return Err(format!(
            "Invalid container identifier length ({}): must be 1..=128 ASCII characters",
            bytes.len()
        ));
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return Err(format!(
            "Invalid container identifier '{id}': must start with an ASCII letter or digit"
        ));
    }
    for &b in &bytes[1..] {
        if !(b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')) {
            return Err(format!(
                "Invalid container identifier '{id}': contains forbidden character"
            ));
        }
    }
    Ok(id)
}

/// Parses a Docker Engine `/containers/json` JSON payload into strongly-typed container records.
pub fn parse_containers_json(payload: &[u8]) -> Result<Vec<FullDockerContainer>, String> {
    let raw_list: Vec<RawFullContainer> = serde_json::from_slice(payload)
        .map_err(|e| format!("Failed to parse Docker /containers/json payload: {e}"))?;

    let containers = raw_list
        .into_iter()
        .map(|raw| {
            let name = raw
                .names
                .unwrap_or_default()
                .into_iter()
                .next()
                .map(|n| n.trim_start_matches('/').to_string())
                .unwrap_or_default();

            let ports = raw
                .ports
                .unwrap_or_default()
                .into_iter()
                .map(|p| {
                    let host_ip = p.ip.filter(|s| !s.is_empty());
                    let protocol = p
                        .port_type
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "tcp".to_string());
                    ContainerPort {
                        host_ip,
                        host_port: p.public_port,
                        container_port: p.private_port,
                        protocol,
                    }
                })
                .collect();

            FullDockerContainer {
                id: raw.id,
                name,
                image: raw.image,
                state: raw.state,
                status: raw.status,
                created_at: raw.created,
                ports,
                labels: raw.labels.unwrap_or_default(),
            }
        })
        .collect();

    Ok(containers)
}

/// Builds a raw HTTP/1.1 request for the Docker Engine local socket for container lifecycle actions.
pub fn build_container_action_request(
    container_id: &str,
    action: ContainerAction,
) -> Result<String, String> {
    let safe_id = assert_container_id(container_id)?;
    let (method, path) = match action {
        ContainerAction::Start => ("POST", format!("/containers/{safe_id}/start")),
        ContainerAction::Stop => ("POST", format!("/containers/{safe_id}/stop")),
        ContainerAction::Restart => ("POST", format!("/containers/{safe_id}/restart")),
        ContainerAction::Pause => ("POST", format!("/containers/{safe_id}/pause")),
        ContainerAction::Unpause => ("POST", format!("/containers/{safe_id}/unpause")),
        ContainerAction::Logs { tail } => {
            let tail_param = match tail {
                Some(n) => n.to_string(),
                None => "all".to_string(),
            };
            (
                "GET",
                format!("/containers/{safe_id}/logs?stdout=true&stderr=true&tail={tail_param}"),
            )
        }
    };

    if method == "POST" {
        Ok(format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
        ))
    } else {
        Ok(format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_full_docker_containers_json() {
        let json = br#"[
            {
                "Id": "a1b2c3d4e5f600112233445566778899",
                "Names": ["/oxespace-api"],
                "Image": "ghcr.io/oxespace/api:1.6.11",
                "State": "running",
                "Status": "Up 2 hours",
                "Created": 1767225600,
                "Ports": [
                    {
                        "IP": "127.0.0.1",
                        "PrivatePort": 8080,
                        "PublicPort": 18080,
                        "Type": "tcp"
                    },
                    {
                        "PrivatePort": 9090,
                        "Type": "udp"
                    }
                ],
                "Labels": {
                    "com.docker.compose.project": "oxespace",
                    "env": "dev"
                }
            },
            {
                "Id": "deadbeef1234",
                "Names": null,
                "Image": "alpine:3.20",
                "State": "exited",
                "Status": "Exited (0) 5 minutes ago",
                "Created": 1767225000,
                "Ports": null,
                "Labels": null
            }
        ]"#;

        let parsed = parse_containers_json(json).expect("valid docker json");
        assert_eq!(parsed.len(), 2);

        let first = &parsed[0];
        assert_eq!(first.id, "a1b2c3d4e5f600112233445566778899");
        assert_eq!(first.name, "oxespace-api");
        assert_eq!(first.image, "ghcr.io/oxespace/api:1.6.11");
        assert_eq!(first.state, "running");
        assert_eq!(first.status, "Up 2 hours");
        assert_eq!(first.created_at, 1_767_225_600);
        assert_eq!(first.ports.len(), 2);
        assert_eq!(
            first.ports[0],
            ContainerPort {
                host_ip: Some("127.0.0.1".to_string()),
                host_port: Some(18080),
                container_port: 8080,
                protocol: "tcp".to_string(),
            }
        );
        assert_eq!(
            first.ports[1],
            ContainerPort {
                host_ip: None,
                host_port: None,
                container_port: 9090,
                protocol: "udp".to_string(),
            }
        );
        assert_eq!(
            first.labels.get("com.docker.compose.project").map(String::as_str),
            Some("oxespace")
        );
        assert_eq!(first.labels.get("env").map(String::as_str), Some("dev"));

        let second = &parsed[1];
        assert_eq!(second.name, "");
        assert!(second.ports.is_empty());
        assert!(second.labels.is_empty());
    }

    #[test]
    fn validates_container_ids_strictly() {
        assert_eq!(assert_container_id("a").unwrap(), "a");
        assert_eq!(
            assert_container_id("oxespace_api-1.2.3").unwrap(),
            "oxespace_api-1.2.3"
        );
        let max_len = "a".repeat(128);
        assert_eq!(assert_container_id(&max_len).unwrap(), max_len.as_str());

        assert!(assert_container_id("").is_err());
        assert!(assert_container_id(&"a".repeat(129)).is_err());
        assert!(assert_container_id("-leading-dash").is_err());
        assert!(assert_container_id(".leading-dot").is_err());
        assert!(assert_container_id("_leading-underscore").is_err());
        assert!(assert_container_id("abc/def").is_err());
        assert!(assert_container_id("abc..def?force=1").is_err());
        assert!(assert_container_id("abc\r\nX-Injected: 1").is_err());
    }

    #[test]
    fn builds_lifecycle_and_logs_http_requests() {
        let start = build_container_action_request("web-1", ContainerAction::Start).unwrap();
        assert!(start.starts_with("POST /containers/web-1/start HTTP/1.1\r\n"));
        assert!(start.contains("Content-Length: 0\r\n"));

        let stop = build_container_action_request("web-1", ContainerAction::Stop).unwrap();
        assert!(stop.starts_with("POST /containers/web-1/stop HTTP/1.1\r\n"));

        let restart = build_container_action_request("web-1", ContainerAction::Restart).unwrap();
        assert!(restart.starts_with("POST /containers/web-1/restart HTTP/1.1\r\n"));

        let pause = build_container_action_request("web-1", ContainerAction::Pause).unwrap();
        assert!(pause.starts_with("POST /containers/web-1/pause HTTP/1.1\r\n"));

        let unpause = build_container_action_request("web-1", ContainerAction::Unpause).unwrap();
        assert!(unpause.starts_with("POST /containers/web-1/unpause HTTP/1.1\r\n"));

        let logs_tail =
            build_container_action_request("web-1", ContainerAction::Logs { tail: Some(200) })
                .unwrap();
        assert!(logs_tail.starts_with(
            "GET /containers/web-1/logs?stdout=true&stderr=true&tail=200 HTTP/1.1\r\n"
        ));

        let logs_all =
            build_container_action_request("web-1", ContainerAction::Logs { tail: None }).unwrap();
        assert!(logs_all.starts_with(
            "GET /containers/web-1/logs?stdout=true&stderr=true&tail=all HTTP/1.1\r\n"
        ));

        assert!(build_container_action_request("../evil", ContainerAction::Start).is_err());
    }
}
