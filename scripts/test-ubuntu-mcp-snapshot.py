"""Portable fixtures for the Ubuntu diagnostic, no real user processes."""
import importlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

probe = importlib.import_module("ubuntu-mcp-snapshot")


class SnapshotTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.proc = Path(tmp.name)
        self.uid = self.proc.stat().st_uid

    def add(self, pid, parent, started, pss=45):
        path = self.proc / str(pid)
        path.mkdir()
        fields = ["S", str(parent)] + ["0"] * 17 + [str(started)]
        (path / "stat").write_text(f"{pid} (fake ) private-name) " + " ".join(fields))
        (path / "cmdline").write_text("secret-token")
        if pss is not None:
            (path / "smaps_rollup").write_text(
                f"Rss: 100 kB\nPss: {pss} kB\nPrivate_Clean: 1 kB\nPrivate_Dirty: 9 kB\nSwapPss: 0 kB\n")

    def test_3_terminals_5_chats_nested_ownership_and_privacy(self):
        self.add(101, 1, 10)
        roots = {101: "app"}
        for i in range(8):
            self.add(200 + i, 101, 20)
            self.add(300 + i, 200 + i, 30)
            self.add(400 + i, 300 + i, 40)
            roots[200 + i] = "terminal" if i < 3 else "chat"
            roots[300 + i] = "azure"
        self.add(500, 101, 1)
        self.add(501, 502, 1)
        self.add(502, 501, 1)
        with patch.object(os, "getpid", return_value=999):
            report = probe.snapshot(self.proc, roots, self.uid)
        self.assertEqual(report["total"]["processes"], 25)
        self.assertEqual(report["total"]["Pss"], 25 * 45)
        self.assertEqual(report["byLabel"]["azure"]["Private"], 160)
        self.assertEqual(report["byLabel"]["chat"]["processes"], 5)
        self.assertEqual(report["byLabel"]["terminal"]["processes"], 3)
        self.assertNotIn("private-name", json.dumps(report))
        self.assertNotIn("secret-token", json.dumps(report))

    def test_shared_backend_is_charged_once_across_provider_and_source_boundaries(self):
        roots = {101: "app", 202: "terminal", 203: "chat", 301: "azure", 302: "azure", 303: "playwright"}
        for pid, parent in [(101, 1), (202, 101), (203, 101), (301, 202), (302, 301), (303, 203), (304, 303)]:
            self.add(pid, parent, pid)
        with patch.object(os, "getpid", return_value=999):
            report = probe.snapshot(self.proc, roots, self.uid)
        result = probe.inventory(report, roots, ["202=claude", "203=codex"], [
            "301=relay:managed:stdio:202", "302=backend:managed:http:202,203", "303=backend:native:stdio:203"])
        self.assertEqual(result["attributed"]["Private"], 40)
        self.assertEqual(result["byRole"]["relay"]["Private"], 10)
        self.assertEqual(result["byRole"]["backend"]["Private"], 30)
        self.assertEqual(result["outsideBindings"]["Private"], 30)
        self.assertEqual(result["consumers"][0]["components"], [301, 302])
        self.assertEqual(result["consumers"][0]["usage"]["Private"], 10)
        self.assertEqual(result["consumers"][0]["parent"], 101)
        self.assertEqual(result["consumers"][1]["components"], [302, 303])
        self.assertEqual(result["components"][1]["parent"], 301)
        self.assertEqual(result["components"][1]["consumers"], [202, 203])
        self.assertNotIn("secret-token", json.dumps(result))
        roots[202] = "claude"
        self.assertEqual(probe.inventory(report, roots, ["202=claude"], [])["consumers"][0]["provider"], "claude")
        with self.assertRaises(ValueError):
            probe.inventory(report, roots, ["202=codex"], [])

    def test_inventory_reports_incomplete_coverage_and_rejects_ambiguous_bindings(self):
        self.add(101, 1, 1)
        self.add(202, 101, 2, None)
        roots = {101: "chat", 202: "oxe-mcp"}
        with patch.object(os, "getpid", return_value=999):
            report = probe.snapshot(self.proc, roots, self.uid)
        entry = "202=backend:unknown:unknown:"
        result = probe.inventory(report, roots, [], [entry + "-"])
        self.assertIsNone(result["attributed"]["Private"])
        self.assertEqual(result["attributed"]["PrivateCoverage"], 0)
        self.assertEqual(result["components"][0]["consumers"], [])
        for bindings in [[entry + "101,101"], [entry + "102"], [entry + "-", entry + "101"],
                         ["101=relay:managed:http:101"], ["202=relay:native:secret:101"], [entry + ""]]:
            with self.assertRaises(ValueError):
                probe.inventory(report, roots, ["101=claude"], bindings)
        for consumers in [["101=claude", "101=codex"], ["101=secret"], ["202=opencode"]]:
            with self.assertRaises(ValueError):
                probe.inventory(report, roots, consumers, [])

    def test_unavailable_is_not_zero(self):
        self.add(101, 1, 10, 0)
        self.add(102, 101, 20, None)
        with patch.object(os, "getpid", return_value=999):
            report = probe.snapshot(self.proc, {101: "app", 102: "chat"}, self.uid)
        self.assertIsNone(report["total"]["Pss"])
        self.assertEqual(report["total"]["PssCoverage"], 1)
        self.assertEqual(report["byLabel"]["app"]["Pss"], 0)
        self.assertEqual(report["byLabel"]["app"]["SwapPss"], 0)

    def test_replaced_root_and_invalid_fields(self):
        self.add(101, 1, 10)
        with patch.object(os, "getpid", return_value=999), patch.object(
            probe, "identity", side_effect=[(1, 10), (1, 10), (1, 10), (1, 11)]
        ):
            with self.assertRaises(ValueError):
                probe.snapshot(self.proc, {101: "app"}, self.uid)
        for text in ("Pss: 3 kB\nPss: 5 kB", "Pss: -1 kB", "Pss: 3 MB"):
            with self.assertRaises(ValueError):
                probe.counters(text)


if __name__ == "__main__":
    unittest.main()
