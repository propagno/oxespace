"""Read-only Linux snapshot of explicitly selected local process trees. Python 3.9+."""
import argparse
import json
import os
import sys
import time
from pathlib import Path

LABELS = ("app", "nested", "daemon", "terminal", "chat", "claude", "codex", "opencode", "antigravity", "azure", "playwright", "oxe-mcp", "other")
METRICS = ("Rss", "Pss", "SwapPss", "Private")
LIMIT = 512


def identity(path):
    # Field 2 may contain spaces, parentheses, newlines and non-UTF-8 bytes.
    raw = (path / "stat").read_bytes()
    fields = raw[raw.rindex(b")") + 1:].split()
    return int(fields[1]), int(fields[19])


def tree(table, roots):
    result = {}
    for pid in table:
        seen = set()
        node = pid
        while node in table and node not in seen:
            seen.add(node)
            if node in roots:
                result[pid] = node
                break
            parent, started = table[node]
            if parent not in table or table[parent][1] > started:
                break
            node = parent
    return result


def counters(text):
    found = {}
    for line in text.splitlines():
        key, _, value = line.partition(":")
        if key not in ("Rss", "Pss", "Private_Clean", "Private_Dirty", "SwapPss"):
            continue
        number, unit = value.split()
        if unit != "kB" or not number.isdecimal() or key in found:
            raise ValueError("invalid counter")
        found[key] = int(number)
    return dict(Rss=found.get("Rss"), Pss=found.get("Pss"), SwapPss=found.get("SwapPss"),
                Private=found["Private_Clean"] + found["Private_Dirty"]
                if {"Private_Clean", "Private_Dirty"} <= found.keys() else None)


def totals(rows):
    result = {"processes": len(rows)}
    for key in METRICS:
        values = [r[key] for r in rows if r.get(key) is not None]
        result[key + "Coverage"] = len(values)
        result[key] = sum(values) if rows and len(values) == len(rows) else None
    return result


def snapshot(proc, roots, uid):
    start = time.monotonic()
    table = {}
    for path in proc.iterdir():
        if not path.name.isdecimal() or int(path.name) == os.getpid():
            continue
        try:
            if path.stat().st_uid == uid:
                table[int(path.name)] = identity(path)
        except (OSError, ValueError, IndexError):
            continue
    if not roots.keys() <= table.keys():
        raise ValueError("An explicit root disappeared or is not owned by this user")
    owners = tree(table, roots)
    if len(owners) > LIMIT:
        raise ValueError("Over 512 visible processes. Select smaller subtrees")
    rows = []
    for pid, root in sorted(owners.items()):
        path = proc / str(pid)
        parent, ticks = table[pid]
        row = dict(pid=pid, parent=parent, startTicks=ticks, owner=root, label=roots[root])
        try:
            if time.monotonic() - start > 10:
                raise TimeoutError()
            if identity(path) != table[pid]:
                raise ValueError()
            data = counters((path / "smaps_rollup").read_text(encoding="ascii"))
            if identity(path) != table[pid]:
                raise ValueError()
            row.update(data)
        except (OSError, ValueError, IndexError) as exc:
            row["missing"] = type(exc).__name__
        rows.append(row)
    for pid in roots:
        if identity(proc / str(pid)) != table[pid]:
            raise ValueError("A root changed during collection")
    return {"at": int(time.time()), "unit": "KiB", "visibleSameUidOnly": True, "total": totals(rows),
            "byLabel": {label: totals([r for r in rows if r["label"] == label]) for label in sorted(set(roots.values()))},
            "rows": rows}


def inventory(report, roots, consumers, components):
    """Annotate explicit roots only. Parentage cannot establish which client uses a server."""
    if len(consumers) > LIMIT or len(components) > LIMIT:
        raise ValueError("Too many MCP bindings")
    clients = {}
    for item in consumers:
        key, _, provider = item.partition("=")
        pid = int(key) if key.isdecimal() else -1
        if (pid in clients or provider not in ("claude", "codex", "opencode", "antigravity", "app", "other")
                or roots.get(pid) not in ("terminal", "chat", provider) or roots.get(pid) == "other"):
            raise ValueError("Expected unique consumer root PID=provider")
        clients[pid] = {"pid": pid, "kind": roots[pid], "provider": provider, "components": []}

    seen, roles = set(), {}
    groups = []
    by_pid, by_owner = {}, {}
    for row in report["rows"]:
        by_pid[row["pid"]] = row
        by_owner.setdefault(row["owner"], []).append(row)
    for pid, client in clients.items():
        client["parent"] = by_pid[pid]["parent"]
        client["usage"] = totals(by_owner[pid])
    for item in components:
        key, _, fields = item.partition("=")
        pid = int(key) if key.isdecimal() else -1
        if (roots.get(pid) not in ("azure", "playwright", "oxe-mcp", "other") or pid in seen
                or len(fields) > 4096 or fields.count(":") != 3):
            raise ValueError("Expected unique MCP root PID=role:source:transport:consumerPids")
        role, source, transport, linked = fields.split(":")
        if (role not in ("relay", "backend", "launcher") or source not in ("managed", "native", "unknown")
                or transport not in ("stdio", "http", "sse", "unknown")):
            raise ValueError("Unsupported MCP binding")
        refs = linked.split(",") if linked != "-" else []
        ids = [int(ref) for ref in refs if ref.isdecimal()]
        if len(set(ids)) != len(refs) or not set(ids) <= clients.keys():
            raise ValueError("Use distinct declared consumers or '-' for unknown ownership")
        for owner in ids:
            clients[owner]["components"].append(pid)
        seen.add(pid)
        rows = by_owner[pid]
        roles.setdefault(role, []).extend(rows)
        groups.append({"pid": pid, "parent": by_pid[pid]["parent"], "server": roots[pid],
                       "role": role, "source": source, "transport": transport, "consumers": ids,
                       "usage": totals(rows)})
    unassigned = [row for row in report["rows"] if row["owner"] not in seen]
    return {"components": groups, "consumers": list(clients.values()),
            "byRole": {role: totals(rows) for role, rows in roles.items()},
            "attributed": totals([row for row in report["rows"] if row["owner"] in seen]),
            "outsideBindings": totals(unassigned)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roots", nargs="+", metavar="label=PID", help=", ".join(LABELS))
    parser.add_argument("--consumer", action="append", default=[], metavar="PID=provider")
    parser.add_argument("--component", action="append", default=[], metavar="PID=role:source:transport:consumerPids")
    args = parser.parse_args()
    if sys.platform != "linux" or os.getuid() == 0:
        parser.error("Run on Linux as the application user, without sudo")
    roots = {}
    for item in args.roots:
        label, _, pid = item.partition("=")
        if label not in LABELS or not pid.isdecimal() or not 1 < int(pid) <= 2**31 - 1 or int(pid) in roots:
            parser.error("Use unique label=PID entries from the resource panel")
        roots[int(pid)] = label
    try:
        report = snapshot(Path("/proc"), roots, os.getuid())
        if args.consumer or args.component:
            report["mcp"] = inventory(report, roots, args.consumer, args.component)
    except (ValueError, OSError, IndexError) as exc:
        parser.error(str(exc))
    print(json.dumps(report, indent=2))
    return 0 if report["total"]["Pss"] is not None else 2


if __name__ == "__main__":
    sys.exit(main())
