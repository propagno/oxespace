"""Synthetic integrity regressions, independent of the application and user data."""
import importlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

audit = importlib.import_module("audit-resource-idle").audit


class AuditTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "result").mkdir()
        self.frames = [dict(at=2000*i, processes=8, privateResidentBytes=0, privateCommitBytes=2,
                            cpuPercent=i/100) for i in range(30)]
        self.events = [dict(event="checkpoint", minute=1, valid=True, samples=30, p95=.28),
                       dict(event="sampling-complete", samples=30)]
        self.status = dict(run="test", state="collected", minutes=1, finished=1, remaining=[], exitCode=0)

    def check(self):
        for name, lines in (("idle", self.frames), ("lifecycle", self.events)):
            path = self.root / "result" / (name + ".jsonl")
            path.write_text("".join(json.dumps(row) + "\n" for row in lines), encoding="utf8")
        return audit(self.status, self.root)

    def test_zero_is_known(self):
        self.assertTrue(self.check()["accepted"])

    def test_missing_counter(self):
        del self.frames[1]["privateCommitBytes"]
        result = self.check()
        self.assertFalse(result["accepted"])
        self.assertTrue(result["temporalAndCpuComplete"])
        self.assertEqual(result["missing"][0]["absent"], ["privateCommitBytes"])

    def test_p95_mismatch(self):
        self.events[0]["p95"] = .27
        self.assertFalse(self.check()["accepted"])

    def test_incomplete(self):
        self.events.pop()
        self.assertFalse(self.check()["accepted"])

    def test_duplicate(self):
        self.frames[5]["at"] = self.frames[4]["at"]
        self.assertFalse(self.check()["accepted"])

    def test_gap(self):
        self.frames[-1]["at"] += 31000
        self.assertFalse(self.check()["accepted"])

    def test_monitor_restart_preserves_measurements(self):
        self.status["supervisionGaps"] = [{"from": 1, "to": 4}]
        result = self.check()
        self.assertTrue(result["temporalAndCpuComplete"])
        self.assertFalse(result["accepted"])

    def test_windows_reader_race(self):
        from unittest.mock import patch
        import os
        target = self.root / "status.json"
        target.write_text("{}", encoding="utf8")
        replace = os.replace
        attempts = []

        def busy_once(src, dst):
            attempts.append(1)
            if len(attempts) == 1:
                raise PermissionError()
            replace(src, dst)

        with patch("os.replace", side_effect=busy_once):
            importlib.import_module("watch-resource-idle").write_status(target, self.status)
        self.assertEqual(json.loads(target.read_text(encoding="utf8")), self.status)
        self.assertEqual(len(attempts), 2)

    @unittest.skipUnless(os.name == "nt", "Windows file sharing semantics")
    def test_real_reader_releases_status_file(self):
        from unittest.mock import patch
        write = importlib.import_module("watch-resource-idle").write_status
        target = self.root / "status.json"
        write(target, {"previous": True})
        with target.open(encoding="utf8") as reader:
            def release(_delay):
                self.assertEqual(json.load(reader), {"previous": True})
                reader.close()

            with patch("time.sleep", side_effect=release) as wait:
                write(target, self.status)
            wait.assert_called_once()
        self.assertEqual(json.loads(target.read_text(encoding="utf8")), self.status)
        self.assertFalse(target.with_suffix(".tmp").exists())

    def test_permanent_lock_keeps_previous_status_and_fails(self):
        from unittest.mock import patch
        write = importlib.import_module("watch-resource-idle").write_status
        target = self.root / "status.json"
        write(target, {"previous": True})
        with patch("os.replace", side_effect=PermissionError), patch("time.sleep") as wait:
            with self.assertRaises(PermissionError):
                write(target, self.status)
        self.assertLessEqual(sum(call.args[0] for call in wait.call_args_list), 2)
        self.assertEqual(json.loads(target.read_text(encoding="utf8")), {"previous": True})

    def test_residual_pid(self):
        self.status["remaining"] = [1]
        self.assertFalse(self.check()["accepted"])


if __name__ == "__main__":
    unittest.main()
