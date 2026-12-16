"""Watch the isolated Windows idle test independently. Requires psutil, no user profiles."""
import argparse
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import time

import psutil


def write_status(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, allow_nan=False), encoding="utf8")
    # A concurrent Windows reader can briefly deny renaming over the open file.
    for delay in (0.02, 0.05, 0.1, 0.25, 0.5, 1):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            time.sleep(delay)
    os.replace(tmp, path)


def rows(folder, name):
    path = next(folder.glob("*/" + name), None)
    if path:
        with path.open(encoding="utf8") as file:
            for line in file:
                if line.endswith("\n"):
                    yield json.loads(line)


def summarize(frames):
    if not frames:
        return {"samples": 0}
    data = {"samples": len(frames), "lastMs": frames[-1]["at"],
            "spanSec": (frames[-1]["at"] - frames[0]["at"]) / 1000}
    for field in ["privateResidentBytes", "privateCommitBytes", "cpuPercent", "processes"]:
        values = sorted(f[field] for f in frames if f.get(field) is not None)
        if values:
            data[field] = {"count": len(values), "median": statistics.median(values),
                           "p95": values[math.ceil(.95 * len(values)) - 1], "max": values[-1]}
    return data


def run(minutes, resume=None):
    root = Path(__file__).resolve().parents[1]
    folder = root / "dist" / "qual"
    folder.mkdir(parents=True, exist_ok=True)
    cmd = ["pwsh", "-NoProfile", "-File", "scripts/qualify-resource-idle.ps1",
           "-Minutes", str(minutes), "-HiddenWindow"]
    log = folder / f"watch-{resume or os.getpid()}.log"
    status = log.with_suffix(".json")
    if resume:
        info = json.loads(status.read_text(encoding="utf8"))
        if info.get("finished") or psutil.pid_exists(info["owner"]):
            raise ValueError("Run already finished or supervised")
        parent = psutil.Process(info["runner"])
        minutes = info["minutes"]
        if (not 1 <= minutes <= 480 or abs(parent.create_time() - info["started"]) > 5
                or parent.cmdline()[1:] != cmd[1:4] + ["-Minutes", str(minutes), "-HiddenWindow"]
                or Path(parent.cwd()).resolve() != root):
            raise ValueError("Unexpected runner identity")
        info.setdefault("supervisionGaps", []).append({
            "from": info["updated"], "to": time.time(), "previousOwner": info["owner"]})
        info["owner"] = os.getpid()
        child = None
    else:
        with log.open("x", encoding="utf8") as output:
            child = subprocess.Popen(cmd, cwd=root, stdout=output, stderr=subprocess.STDOUT)
        parent = psutil.Process(child.pid)
        info = {"owner": os.getpid(), "runner": child.pid, "minutes": minutes,
                "started": time.time(), "state": "starting"}
    write_status(status, info)
    print(status, flush=True)
    tracked = set()
    data = None
    with log.with_suffix(".jsonl").open("a" if resume else "x", encoding="utf8") as journal:
        while True:
            if data is None:
                match = next(folder.glob(f"idle-*-{parent.pid}-status.json"), None)
                if match:
                    data = folder / match.name.removesuffix("-status.json")
                    info["run"] = data.name
            try:
                for proc in parent.children(recursive=True):
                    if proc.name().lower() in ("electron.exe", "oxe-pty-daemon.exe"):
                        tracked.add(proc)
            except psutil.Error:
                pass
            live = []
            for proc in tracked:
                try:
                    if proc.is_running():
                        live.append({"pid": proc.pid, "exe": proc.name(), "rss": proc.memory_info().rss})
                except psutil.Error:
                    pass
            now = time.time()
            info.update(updated=now, freeBytes=psutil.virtual_memory().available, children=live)
            if data:
                events = list(rows(data, "lifecycle.jsonl"))
                info["checkpoints"] = [e for e in events if e["event"] == "checkpoint"]
                info["metrics"] = summarize(list(rows(data, "idle.jsonl")))
                age = now - info["metrics"].get("lastMs", info["started"] * 1000) / 1000
                info["state"] = "stale" if age > 60 else "sampling" if info["metrics"]["samples"] else "starting"
            journal.write(json.dumps({"time": now, "free": info["freeBytes"], "children": live}) + "\n")
            journal.flush()
            write_status(status, info)
            try:
                code = child.wait(timeout=10) if child else parent.wait(timeout=10)
                break
            except (subprocess.TimeoutExpired, psutil.TimeoutExpired):
                pass
    time.sleep(3)
    info.update(finished=time.time(), exitCode=code, state="failed",
                remaining=[p.pid for p in tracked if p.is_running()])
    if data:
        events = list(rows(data, "lifecycle.jsonl"))
        info["checkpoints"] = [e for e in events if e["event"] == "checkpoint"]
        info["metrics"] = summarize(list(rows(data, "idle.jsonl")))
        info["events"] = [e for e in events if e["event"] != "progress"]
        expected = sorted({m for m in (5, 30, 120, minutes) if m <= minutes})
        hidden = next((e["at"] for e in events if e["event"] == "hidden"), None)
        if (hidden is not None and code == 0 and not info["remaining"]
                and [e["minute"] for e in info["checkpoints"] if e["valid"]] == expected
                and not any(e["event"] in ("renderer-crash", "renderer-gone", "child-gone") or
                            (e["at"] >= hidden and e["event"] in ("window-shown", "window-restored"))
                            for e in events)):
            info["state"] = "collected"
    write_status(status, info)
    return int(info["state"] != "collected")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--minutes", type=int, default=480)
    parser.add_argument("--resume", type=int, help="Original monitor PID on the local watch file")
    args = parser.parse_args()
    if not 1 <= args.minutes <= 480:
        parser.error("minutes must be between 1 and 480")
    raise SystemExit(run(args.minutes, args.resume))
