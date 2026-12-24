"""Controlled direct vs cold/warm lazy MCP comparison. Needs node and psutil.
Run from any checkout with python scripts/benchmark-lazy-mcp.py --clients 1
Only the inline synthetic tools-only fixture runs. No CLI, profile or credentials.
"""
import argparse
from contextlib import ExitStack, contextmanager
import json
import math
import os
from pathlib import Path
import platform
import queue
import secrets
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time

import psutil

RELAY = Path(__file__).resolve().parents[1] / "resources/mcp-bridge/lazy-stdio.cjs"
KEY = "OXESPACE_LAZY_MCP_SYNTHETIC"
# Touch every page and keep the synthetic allocation alive until EOF.
SERVER = r"""
// Only the opt-in audit writes to disk. Record effects before replying so a lost reply cannot hide a duplicate.
const audit = process.argv[2]
const record = value => { if (audit) require('node:fs').appendFileSync(audit, value + '\n') }
record('boot')
const resident = Buffer.alloc(Number(process.argv[1]) * 1024 * 1024, 1)
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id, params } = JSON.parse(line)
  if (id === undefined) return
  let result
  if (method === 'initialize') result = {
    protocolVersion: params.protocolVersion, capabilities: {tools: {}},
    serverInfo: {name: 'synthetic', version: '1'}
  }
  else if (method === 'tools/list') {
    record('list')
    result = {tools: [{name:'measure', inputSchema:{type:'object'}}]}
  } else if (method === 'tools/call' && params.name === 'measure') {
    record('effect:' + id)
    result = {content: [{type: 'text', text: String(resident.length)}]}
  } else process.exit(1)
  process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, result}) + '\n')
})
"""


def ms(start):
    return round((time.monotonic() - start) * 1000, 3)


@contextmanager
def client(command, root, env):
    child = psutil.Popen(command, cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         text=True, encoding="utf8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    output = queue.Queue()

    def listen():
        for line in child.stdout:
            output.put(line)
        output.put(None)

    reader = threading.Thread(target=listen, daemon=True)
    reader.start()

    def rpc(method, request_id=None, **params):
        msg = {"jsonrpc": "2.0", "method": method, "params": params}
        if request_id is not None:
            msg["id"] = request_id
        child.stdin.write(json.dumps(msg) + "\n")
        child.stdin.flush()
        if request_id is None:
            return
        line = output.get(timeout=8)
        if line is None:
            raise RuntimeError("MCP client exited before replying")
        reply = json.loads(line)
        if reply["id"] != request_id or "result" not in reply:
            raise RuntimeError("Unexpected MCP response")
        return reply["result"]

    try:
        yield child, rpc
    finally:
        # Only handles rooted in this fixture. A surviving backend fails the run.
        descendants = child.children(recursive=True) if child.is_running() else []
        try:
            child.stdin.close()
            if child.wait(timeout=4) != 0:
                raise RuntimeError("MCP client did not exit normally")
        finally:
            psutil.wait_procs(descendants, timeout=1)
            survivors = [p for p in [child, *descendants] if p.is_running()]
            for proc in survivors:
                try:
                    proc.kill()
                except psutil.NoSuchProcess:
                    pass
            if survivors:
                psutil.wait_procs(survivors, timeout=2)
            reader.join(timeout=1)
            child.stdout.close()
            if survivors:
                raise RuntimeError("A fixture process required forced shutdown")


def sample(roots, expected, direct):
    # psutil process identities include creation time, so shared descendants are charged once.
    processes = list(dict.fromkeys(p for root in roots for p in [root, *root.children(recursive=True)]))
    node_name = roots[0].name().lower()
    roles = ["aux" if p.name().lower() != node_name else
             "relay" if not direct and p in roots else "backend" for p in processes]
    # Include auxiliary console hosts in total memory without treating them as backends.
    nodes = len(processes) - roles.count("aux")
    if nodes != expected:
        raise RuntimeError(f"Expected {expected} Node processes but observed {nodes}")
    counters = [p.memory_full_info() for p in processes]
    result = {"processes": len(processes), "nodeProcesses": nodes}
    for role in ("relay", "backend", "aux"):
        result[role + "Processes"] = roles.count(role)
        if all(hasattr(c, "uss") for c in counters):
            result[role + "UssBytes"] = sum(c.uss for kind, c in zip(roles, counters) if kind == role)
    for metric in ("rss", "uss", "pss"):
        if all(hasattr(c, metric) for c in counters):
            result[metric + "Bytes"] = sum(getattr(c, metric) for c in counters)
    return result


def audit_counts(paths):
    starts = lists = effects = 0
    for path in paths:
        observed = path.read_text(encoding="utf8").splitlines()
        if observed != ["boot", "list", "effect:3", "effect:4"]:
            raise RuntimeError(f"Backend activity mismatch for {path.name}: {observed}")
        starts += observed.count("boot")
        lists += observed.count("list")
        effects += sum(item.startswith("effect:") for item in observed)
    return {"starts": starts, "lists": lists, "effects": effects}


def trial(node, root, mode, count, memory, secret, audit=False):
    direct = mode == "direct"
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR") if k in os.environ}
    if not direct:
        env[KEY] = secret
    discovery, first, repeat = [], [], []
    roots, calls, logs = [], [], []
    with ExitStack() as stack:
        for i in range(count):
            command = [node, "-e", SERVER, str(memory)]
            if audit:
                # Launch arguments are part of the discovery key. Both relay passes must use the same path.
                log = root / f"{i}.audit"
                log.touch(exist_ok=False)
                logs.append(log)
                command.append(str(log))
            if not direct:
                command = [node, str(RELAY), str(root / f"{i}.cache"), KEY, *command]
            start = time.monotonic()
            child, rpc = stack.enter_context(client(command, root, env))
            roots.append(child)
            calls.append(rpc)
            rpc("initialize", 1, protocolVersion="2025-06-18", capabilities={},
                clientInfo={"name": "benchmark", "version": "1"})
            rpc("notifications/initialized")
            if rpc("tools/list", 2)["tools"][0]["name"] != "measure":
                raise RuntimeError("Discovery changed")
            discovery.append(ms(start))
        time.sleep(0.15)
        idle = sample(roots, count * (2 if mode == "cold" else 1), direct)
        # Sample the same live process tree after each client first uses its
        # backend. A sleeping relay still costs memory after activation.
        activation = [idle]
        for used, rpc in enumerate(calls, 1):
            for req, samples in [(3, first), (4, repeat)]:
                start = time.monotonic()
                result = rpc("tools/call", req, name="measure", arguments={})
                samples.append(ms(start))
                if int(result["content"][0]["text"]) != memory * 1024**2:
                    raise RuntimeError("Unexpected fixture allocation")
            expected = count + used if mode == "warm" else count * (1 if direct else 2)
            activation.append(sample(roots, expected, direct))
        active = activation[-1]
        closing = time.monotonic()
    close_ms = ms(closing)
    evidence = {"audit": audit_counts(logs)} if audit else {}
    for log in logs:
        log.unlink()
    return {**evidence, "mode": mode, "idle": idle, "active": active, "activation": activation, "discoveryMs": discovery,
            "firstMs": first, "repeatMs": repeat, "closeMs": close_ms}


def summary(rows):
    result = {}
    for mode in ("direct", "cold", "warm"):
        group = [r for r in rows if r["mode"] == mode]
        data = result[mode] = {}
        for field in ("discoveryMs", "firstMs", "repeatMs"):
            values = sorted(v for r in group for v in r[field])
            data[field] = {"n": len(values), "median": statistics.median(values),
                           "p95": values[math.ceil(.95 * len(values)) - 1]}
        for stage in ("idle", "active"):
            data[stage] = {k: statistics.median(r[stage][k] for r in group) for k in group[0][stage]}
        if all("activation" in row for row in group):
            data["activation"] = [
                {"clientsUsed": used, **{
                    key: statistics.median(r["activation"][used][key] for r in group)
                    for key in stage
                }} for used, stage in enumerate(group[0]["activation"])
            ]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clients", type=int, choices=(1, 3, 5), default=1)
    parser.add_argument("--rounds", type=int, choices=range(1, 11), default=3)
    parser.add_argument("--fixture-mib", type=int, choices=(0, 16, 32, 64), default=16)
    parser.add_argument("--audit", action="store_true", help="Verify each synthetic backend's actual starts, lists and effects (adds file I/O)")
    parser.add_argument("--samples", help="Exclusive JSONL progress file, retained if memory pressure stops the run")
    args = parser.parse_args()
    progress = Path(args.samples) if args.samples else None
    if progress:
        progress.touch(exist_ok=False)
    node = shutil.which("node")
    if not node:
        parser.error("Node is required")
    rows = []
    for i in range(args.rounds):
        with tempfile.TemporaryDirectory(prefix="oxe-synthetic-mcp-") as temp:
            secret = secrets.token_hex(32)
            modes = ("direct", "cold", "warm") if i % 2 == 0 else ("cold", "warm", "direct")
            for mode in modes:
                if psutil.virtual_memory().available < 2 * 1024**3:
                    raise RuntimeError("Less than 2 GiB available, stopping before next trial")
                row = trial(node, Path(temp), mode, args.clients, args.fixture_mib, secret, audit=args.audit)
                rows.append(row)
                if progress:
                    with progress.open("a", encoding="utf8") as file:
                        print(json.dumps({"round": i, **row}), file=file)
                    print(f"MCP round {i + 1} {mode} complete", file=sys.stderr)
    print(json.dumps({"system": platform.system(), "arch": platform.machine(), "node":
                      subprocess.check_output([node, "-v"], text=True, env={}).strip(),
                      "options": {k: v for k, v in vars(args).items() if k != "samples"}, "summary": summary(rows), "rows": rows}, indent=2))


if __name__ == "__main__":
    main()
