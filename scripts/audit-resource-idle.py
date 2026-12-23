"""Offline integrity checks for the hidden Windows soak. Never modifies input or gates."""
import argparse
import json
import math
from pathlib import Path
import time

from importlib import import_module

watcher = import_module("watch-resource-idle")


def audit(status, data):
    frames = list(watcher.rows(data, "idle.jsonl"))
    events = list(watcher.rows(data, "lifecycle.jsonl"))
    gaps = [b["at"] - a["at"] for a, b in zip(frames, frames[1:])]
    complete = [e for e in events if e["event"] == "sampling-complete"]
    metrics = watcher.summarize(frames)
    missing = []
    for i, f in enumerate(frames):
        absent = [k for k in ("privateResidentBytes", "privateCommitBytes") if f.get(k) is None]
        if absent:
            missing.append(dict(at=f["at"], absent=absent,
                                neighboringProcessCounts=[r["processes"] for r in frames[max(i-1, 0):i+2]]))
    checks = []
    for e in events:
        if e["event"] != "checkpoint":
            continue
        count = e["samples"]
        series = sorted(f["cpuPercent"] for f in frames[:count])
        p95 = series[math.ceil(.95 * len(series)) - 1] if series else None
        valid = (count == len(series) and count >= e["minute"] * 10 and p95 is not None
                 and p95 == e["p95"] and p95 < 2 and e["valid"])
        checks.append(dict(minute=e["minute"], consistent=valid, p95=p95, samples=count))
    minutes = status["minutes"]
    expected = sorted({t for t in (5, 30, 120, minutes) if t <= minutes})
    timing = (bool(gaps) and min(gaps) > 0 and max(gaps) <= 30000
              and metrics["spanSec"] >= minutes * 60 - 10 and len(complete) == 1
              and complete[0]["samples"] == len(frames)
              and [c["minute"] for c in checks] == expected and all(c["consistent"] for c in checks))
    return dict(updated=time.time(), run=status["run"], state=status["state"],
                temporalAndCpuComplete=timing, metrics=metrics, maxGapMs=max(gaps, default=None),
                nonIncreasing=sum(t <= 0 for t in gaps), missing=missing, checkpoints=checks,
                supervisionGaps=status.get("supervisionGaps", []),
                accepted=bool(timing and not missing and not status.get("supervisionGaps") and status.get("finished")
                              and status["state"] == "collected" and status.get("remaining") == []
                              and status.get("exitCode") == 0))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("watch", type=Path)
    parser.add_argument("--follow", action="store_true")
    args = parser.parse_args()
    until = time.monotonic() + 9 * 3600
    while True:
        status = json.loads(args.watch.read_text(encoding="utf8"))
        result = audit(status, args.watch.parent / status["run"])
        watcher.write_status(args.watch.with_suffix(".audit.json"), result)
        if (not args.follow or status.get("finished") or time.monotonic() >= until
                or time.time() - status.get("updated", 0) > 300):
            raise SystemExit(int(not result["accepted"]))
        time.sleep(60)
