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
