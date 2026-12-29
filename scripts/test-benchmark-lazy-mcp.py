"""Transport smoke for the opt-in benchmark. Requires Node and psutil."""
import importlib
import json
from pathlib import Path
import secrets
import shutil
import tempfile
import unittest

bench = importlib.import_module("benchmark-lazy-mcp")


class RelayBench(unittest.TestCase):
    def test_real_relay_deferred_activation_and_sanitized_report(self):
        node = shutil.which("node")
        self.assertIsNotNone(node)
        secret = secrets.token_hex(32)
        with tempfile.TemporaryDirectory(prefix="oxe-mcp-bench-test-") as tmp:
            rows = [bench.trial(node, Path(tmp), mode, 1, 0, secret, audit=True)
                    for mode in ("direct", "cold", "warm")]
        report = bench.summary(rows)
        for mode, before, after in (("direct", 1, 1), ("cold", 2, 2), ("warm", 1, 2)):
            self.assertEqual(report[mode]["idle"]["nodeProcesses"], before)
            self.assertEqual(report[mode]["active"]["nodeProcesses"], after)
            self.assertGreater(report[mode]["idle"]["rssBytes"], 0)
            self.assertEqual(report[mode]["firstMs"]["n"], 1)
        for row in rows:
            self.assertEqual(row["audit"], {"starts": 1, "lists": 1, "effects": 2})
        data = json.dumps([report, rows])
        self.assertNotIn(secret, data)
        self.assertNotIn(Path(tmp).name, data)

    def test_partial_activation_counts_only_the_backends_used_after_discovery(self):
        node = shutil.which("node")
        self.assertIsNotNone(node)
        with tempfile.TemporaryDirectory(prefix="oxe-mcp-bench-test-") as tmp:
            secret = secrets.token_hex(32)
            rows = [bench.trial(node, Path(tmp), mode, 3, 0, secret)
                    for mode in ("direct", "cold", "warm")]
        report = bench.summary(rows)
        for mode, expected in (("direct", [3] * 4), ("cold", [6] * 4), ("warm", [3, 4, 5, 6])):
            stages = report[mode]["activation"]
            self.assertEqual([s["clientsUsed"] for s in stages], list(range(4)))
            self.assertEqual([s["nodeProcesses"] for s in stages], expected)
            self.assertEqual([s["backendProcesses"] for s in stages], list(range(4)) if mode == "warm" else [3] * 4)
            for stage in stages:
                self.assertEqual(stage["relayProcesses"], 0 if mode == "direct" else 3)
                if "ussBytes" in stage:
                    self.assertEqual(stage["ussBytes"], sum(stage[k + "UssBytes"] for k in ("relay", "backend", "aux")))
            self.assertEqual(stages[0]["rssBytes"], report[mode]["idle"]["rssBytes"])
            self.assertEqual(stages[-1]["rssBytes"], report[mode]["active"]["rssBytes"])

    def test_audit_rejects_lost_or_repeated_effect_even_if_the_total_matches(self):
        with tempfile.TemporaryDirectory(prefix="oxe-mcp-bench-test-") as tmp:
            log = Path(tmp) / "client.audit"
            for effects in ["effect:3", "effect:3\neffect:3", "effect:4\neffect:3"]:
                log.write_text("boot\nlist\n" + effects + "\n", encoding="utf8")
                with self.assertRaisesRegex(RuntimeError, "Backend activity mismatch"):
                    bench.audit_counts([log])

    def test_nearest_rank_across_clients_and_rounds(self):
        counts = {"processes": 1, "nodeProcesses": 1, "rssBytes": 10}
        rows = [{"mode": mode, "idle": counts, "active": counts,
                 "discoveryMs": [10], "firstMs": [i, i + 1], "repeatMs": [1]}
                for i in range(1, 21, 2) for mode in ("direct", "cold", "warm")]
        self.assertEqual(bench.summary(rows)["warm"]["firstMs"],
                         {"n": 20, "median": 10.5, "p95": 19})


if __name__ == "__main__":
    unittest.main()
