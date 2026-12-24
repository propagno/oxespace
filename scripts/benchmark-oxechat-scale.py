"""Bounded OxeChat A/A component run. Execute from the checkout with Python, psutil and Node."""
import argparse
import json
import math
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile

import psutil

ROOT = Path(__file__).resolve().parents[1]


def stats(values):
    if not values or not all(math.isfinite(x) for x in values):
        raise ValueError("Missing or invalid timing")
    ordered = sorted(values)
    result = {"n": len(values), "median": statistics.median(values),
              "p95": ordered[math.ceil(len(values) * .95) - 1], "max": ordered[-1]}
    if len(values) >= 300:
        result["p99"] = ordered[math.ceil(len(values) * .99) - 1]
    return result


def compare(rows, pairs, metric):
    if len(rows) != 2 * pairs:
        raise ValueError("Incomplete pair count")
    a, b = [], []
    for i in range(pairs):
        left, right = rows[2 * i:2 * i + 2]
        if i % 2:
            left, right = right, left
        if (left["lane"], right["lane"], left["i"], right["i"]) != ("A", "B", i, i):
            raise ValueError("Unexpected sample order")
        if left["bytes"] != right["bytes"]:
            raise ValueError("Different payload sizes")
        a.append(left[metric])
        b.append(right[metric])
    return {"A": stats(a), "B": stats(b), "absoluteGap": stats([abs(x - y) for x, y in zip(a, b)])}


def summarize(folder):
    def read(name):
        return json.loads((folder / (name + ".json")).read_text(encoding="utf8"))

    info = read("environment")
    pairs = info["pairs"]
    if read("components")["pagesChecked"] != 2 * math.ceil(info["total"] / 50):
        raise ValueError("Incomplete history")
    result = {}
    for turns in (50, 5000):
        key = f"history-{turns}"
        rows = read(key)
        result[key] = {m: compare(rows, pairs, m) for m in ("readMs", "cloneMs")}
        result[key]["jsonBytes"] = rows[0]["bytes"]
    tables = read("tables")
    for size in (50, 100, 250, 500):
        rows = [row for row in tables if row["n"] == size]
        result[f"table-{size}"] = {m: compare(rows, pairs, m) for m in ("splitMs", "parseMs")}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--full", action="store_true", help="30 warmups and 300 pairs instead of 3 and 12")
    parser.add_argument("--clients", type=int, choices=(1, 3, 5), default=1)
    args = parser.parse_args()
    node = shutil.which("node")
    if not node:
        parser.error("Node is required")
    if psutil.virtual_memory().available < 2 * 1024**3:
        parser.error("Less than 2 GiB available")
    (ROOT / "dist").mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(dir=ROOT / "dist", prefix="oxechat-scale-"))
    print("OxeChat A/A:", folder, flush=True)
    subprocess.run([node, "scripts/bench-oxechat-components.mjs", folder.name, "full" if args.full else "quick"],
                   check=True, cwd=ROOT)
    result = summarize(folder)
    for name, row in result.items():
        metric = "parseMs" if name.startswith("table") else "readMs"
        print(name, metric, "A/B medians:", *(round(row[metric][k]["median"], 3) for k in ("A", "B")), flush=True)
    # Isolate audited discovery from the component timings. A failed run never gets a completion report.
    print("Synthetic MCP, direct/cold/warm", flush=True)
    mcp = subprocess.run([sys.executable, "-B", "scripts/benchmark-lazy-mcp.py", "--audit",
                          "--clients", str(args.clients), "--samples", str(folder / "mcp.jsonl")], check=True, cwd=ROOT, stdout=subprocess.PIPE)
    report = json.loads(mcp.stdout)
    if len(report["rows"]) != 3 * report["options"]["rounds"]:
        raise ValueError("Incomplete MCP run")
    (folder / "mcp.json").write_bytes(mcp.stdout)
    result["mcp"] = report["summary"]
    (folder / "summary.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf8")
    print("Complete:", folder / "summary.json")


if __name__ == "__main__":
    main()
