"""Checks the A/A report independently of Electron or a live MCP client."""
import importlib
import unittest

bench = importlib.import_module("benchmark-oxechat-scale")


class ScaleReport(unittest.TestCase):
    def setUp(self):
        self.rows = [
            {"lane": lane, "i": i, "bytes": 64, "parseMs": ms}
            for lane, i, ms in [("A", 0, 1), ("B", 0, 3), ("B", 1, 10), ("A", 1, 4)]
        ]

    def test_paired_gap_uses_the_same_round(self):
        result = bench.compare(self.rows, 2, "parseMs")
        self.assertEqual(result["A"]["median"], 2.5)
        self.assertEqual(result["B"]["median"], 6.5)
        self.assertEqual(result["absoluteGap"], {"n": 2, "median": 4, "p95": 6, "max": 6})
        self.assertEqual(bench.stats(list(range(1, 301)))["p99"], 297)

    def test_partial_or_mispaired_result_is_not_a_completed_benchmark(self):
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            bench.compare(self.rows[:-1], 2, "parseMs")
        with self.assertRaisesRegex(ValueError, "sample order"):
            bench.compare(self.rows[:2] * 2, 2, "parseMs")
        self.rows[-1]["bytes"] = 32
        with self.assertRaisesRegex(ValueError, "payload"):
            bench.compare(self.rows, 2, "parseMs")

    def test_empty_and_invalid_metrics_do_not_become_zeroes(self):
        for values in ([], [float("nan")], [float("inf")]):
            with self.assertRaises(ValueError):
                bench.stats(values)


if __name__ == "__main__":
    unittest.main()
