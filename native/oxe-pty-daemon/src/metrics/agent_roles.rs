//! Opt-in, read-only diagnostics. Hints never establish ownership or permission.
use crate::protocol::{AgentProcessRole as Role, ProcessGroupUsage, ResourceSample};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

const MAX_NODE_PROBES: usize = 64;

pub(crate) fn enabled() -> bool {
    std::env::var_os("OXESPACE_AGENT_ROLES").as_deref() == Some(std::ffi::OsStr::new("1"))
}

pub(super) fn members(roots: Option<&[u32]>, groups: &[ProcessGroupUsage]) -> Option<HashSet<u32>> {
    let roots = roots?;
    if roots.is_empty() || !enabled() {
        return None;
    }
    Some(agent_members(roots, groups))
}

fn agent_members(roots: &[u32], groups: &[ProcessGroupUsage]) -> HashSet<u32> {
    let requested: HashSet<_> = roots.iter().copied().collect();
    groups
        .iter()
        .filter(|g| {
            g.kind == "agent" && requested.contains(&g.root_pid) && g.pids.contains(&g.root_pid)
        })
        .flat_map(|g| g.pids.iter().copied().filter(|&pid| pid > 1))
        .collect()
}

pub(super) fn executable(name: &str) -> Role {
    let lower = name.to_ascii_lowercase();
    match lower.strip_suffix(".exe").unwrap_or(&lower) {
        "node" | "nodejs" => Role::Node,
        "openconsole" | "conhost" => Role::ConsoleHost,
        "npm" | "npx" | "pnpm" | "yarn" => Role::PackageManager,
        "claude" | "codex" | "opencode" | "copilot" | "gemini" | "agy" | "cursor" => Role::Provider,
        "cmd" | "bash" | "sh" | "dash" | "zsh" | "pwsh" | "powershell" => Role::Shell,
        "rustc" | "cargo" | "clang" | "gcc" | "esbuild" => Role::Compiler,
        "chrome" | "chromium" | "msedge" | "firefox" | "headless_shell" => Role::Browser,
        _ => Role::Unknown,
    }
}

// Only the script operand counts. A prompt, --eval or nested argument can name
// any MCP server without being its entry point.
fn script(entry: &str) -> Role {
    if entry.is_empty() || entry.starts_with('-') || entry.len() > 4096 {
        return Role::Node;
    }
    let path = entry.replace('\\', "/");
    if path.ends_with("/bin/oxespace-mcp.cjs") || path.ends_with("/mcp-bridge/oxespace-mcp.cjs") {
        Role::McpOxeSpace
    } else if path.ends_with("/mcp-bridge/lazy-stdio.cjs") {
        Role::McpRelay
    } else if path.ends_with("/@playwright/mcp/cli.js") {
        Role::McpPlaywright
    } else if path.ends_with("/@azure-devops/mcp/dist/index.js") {
        Role::McpAzureDevOps
    } else if path.ends_with("/npm/bin/npx-cli.js") || path.ends_with("/npm/bin/npm-cli.js") {
        Role::PackageManager
    } else if path.ends_with("/typescript/bin/tsc") || path.ends_with("/typescript/lib/tsc.js") {
        Role::Compiler
    } else {
        Role::Node
    }
}

// Only consecutive observations of the same scoped Node process may share
// a hint. Start times have second resolution, so never cache its birth second.
type Identity = (u32, u32, u64);
#[derive(Default)]
pub(crate) struct ScriptHints(HashMap<Identity, (Instant, Role)>);

impl ScriptHints {
    fn lookup(&self, key: Identity, now: Instant) -> Option<(Instant, Role)> {
        self.0
            .get(&key)
            .copied()
            .filter(|(at, _)| now.duration_since(*at) < Duration::from_secs(30))
    }

    // The sampling queue is serial. Discard the OS snapshot (including all
    // arguments) before returning, outside the shared collector lock.
    pub(crate) fn identify(&mut self, samples: &mut [ResourceSample]) {
        let now = Instant::now();
        let epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let previous = std::mem::take(self);
        let mut pids = Vec::new();
        for s in samples
            .iter_mut()
            .filter(|s| s.agent_role == Some(Role::Node) && s.started > 0)
            .take(MAX_NODE_PROBES)
        {
            let key = (s.pid, s.ppid, s.started);
            if let Some(hint) = previous.lookup(key, now) {
                s.agent_role = Some(hint.1);
                self.0.insert(key, hint);
            } else {
                pids.push(Pid::from_u32(s.pid));
            }
        }
        if pids.is_empty() {
            return;
        }
        let mut scoped = System::new();
        scoped.refresh_processes_specifics(
            ProcessesToUpdate::Some(&pids),
            true,
            ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always),
        );
        for s in samples
            .iter_mut()
            .filter(|s| s.agent_role == Some(Role::Node))
        {
            let Some(p) = scoped.process(Pid::from_u32(s.pid)) else {
                continue;
            };
            if p.start_time() != s.started
                || p.parent().map(|pid| pid.as_u32()) != Some(s.ppid)
                || executable(&p.name().to_string_lossy()) != Role::Node
            {
                continue;
            }
            if let Some(entry) = p.cmd().get(1).and_then(|arg| arg.to_str()) {
                let role = script(entry);
                s.agent_role = Some(role);
                if s.started < epoch {
                    self.0.insert((s.pid, s.ppid, s.started), (now, role));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hints_expire_without_sliding_or_surviving_a_change_of_identity() {
        let mut hints = ScriptHints::default();
        let now = Instant::now();
        hints.0.insert((3, 2, 100), (now, Role::McpRelay));
        assert_eq!(
            hints.lookup((3, 2, 100), now + Duration::from_secs(29)),
            Some((now, Role::McpRelay))
        );
        assert!(hints
            .lookup((3, 2, 100), now + Duration::from_secs(30))
            .is_none());
        assert!(hints.lookup((3, 2, 101), now).is_none());
        assert!(hints.lookup((3, 1, 100), now).is_none());
        hints.identify(&mut []);
        assert!(hints.0.is_empty());
    }

    #[test]
    fn only_explicit_live_agent_groups_are_eligible() {
        let group = |kind: &str, root_pid, pids: Vec<u32>| ProcessGroupUsage {
            group_id: String::new(),
            kind: kind.into(),
            label: String::new(),
            root_pid,
            process_count: pids.len(),
            pids,
            memory_bytes: 0,
            cpu_percent: 0.0,
        };
        let groups = [
            group("agent", 5, vec![5, 6, 7]),
            group("terminal", 8, vec![8, 9]),
            group("agent", 10, vec![11]),
            group("agent", 12, vec![12]),
        ];
        assert_eq!(
            agent_members(&[5, 8, 10], &groups),
            HashSet::from([5, 6, 7])
        );
        assert!(members(None, &groups).is_none());
        assert!(members(Some(&[]), &groups).is_none());
    }

    #[test]
    fn labels_only_known_entry_points_and_serializes_no_raw_arguments() {
        assert_eq!(executable("NODE.EXE"), Role::Node);
        assert_eq!(executable("conhost.exe"), Role::ConsoleHost);
        assert_eq!(executable("OpenConsole.exe"), Role::ConsoleHost);
        assert_eq!(
            script(r"C:\Tools\node_modules\npm\bin\npx-cli.js"),
            Role::PackageManager
        );
        assert_eq!(script("/tools/my-npm/bin/npx-cli.js"), Role::Node);
        assert_eq!(executable("my-node"), Role::Unknown);
        assert_eq!(
            script(r"C:\private\bin\oxespace-mcp.cjs"),
            Role::McpOxeSpace
        );
        assert_eq!(
            script("/node_modules/@playwright/mcp/cli.js"),
            Role::McpPlaywright
        );
        assert_eq!(
            script("/node_modules/@azure-devops/mcp/dist/index.js"),
            Role::McpAzureDevOps
        );
        assert_eq!(
            script("/resources/mcp-bridge/lazy-stdio.cjs"),
            Role::McpRelay
        );
        for arg in [
            "-e",
            "--eval=/bin/oxespace-mcp.cjs",
            "oxespace-mcp.cjs",
            "/bin/oxespace-mcp.cjs.bak",
        ] {
            assert_eq!(script(arg), Role::Node);
        }
        let hint = script("/private/bin/oxespace-mcp.cjs");
        assert_eq!(serde_json::to_string(&hint).unwrap(), "\"mcpOxeSpace\"");
    }
}
