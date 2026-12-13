"""CPU-only tests. No NVIDIA imports or device queries."""

import math
import unittest

import bandwidth as bench


def brute_force(warp):
    total = 0
    for lane in range(bench.WARP):
        thread = warp * bench.WARP + lane
        block, local = divmod(thread, bench.THREADS)
        for step in range(bench.VECTORS_PER_THREAD):
            i = (block * bench.VECTORS_PER_THREAD + step) * bench.THREADS + local
            tile = i // (bench.TILE_BYTES // 16)
            total += i * 0x9E3779B9 + 7 + tile
            total += i * 0x85EBCA6B + 13
            total += i * 0xC2B2AE35 + 31
            total += i * 0x27D4EB2D + 17
    return total % (1 << 32)


class ReadTest(unittest.TestCase):
    def test_reference_matches_explicit_lane_mapping(self):
        for warp in [0, 1, 7, 8, 9, 901, 32767, 65536, 131071]:
            self.assertEqual(bench.expected_checksum(warp), brute_force(warp))

    def test_supported_sizes_are_tiled_and_have_distinct_nonzero_signatures(self):
        for mib in [32, 64, 128, 256, 512, 1024]:
            self.assertEqual(mib * bench.MIB % bench.TILE_BYTES, 0)
        count = 1024 * bench.MIB // bench.TILE_BYTES * (bench.THREADS // bench.WARP)
        signatures = {bench.expected_checksum(i) for i in range(count)}
        self.assertEqual(len(signatures), count)
        self.assertNotIn(0, signatures)

    def test_bad_results_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "warp 1"):
            bench.verify([4, 0], [4, 5])
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            bench.verify([], [4])

    def test_rate_counts_input_bytes_and_all_passes_in_decimal_units(self):
        result = bench.summarize(250_000_000, [4, 5, 10])
        self.assertEqual(result["read_GB_s"], [500, 400, 200])
        self.assertEqual(result["median_read_GB_s"], 400)
        self.assertEqual(result["median_ms_per_pass"], 5 / 8)
        for samples in [[], [math.nan], [math.inf], [0], [2, -1]]:
            with self.assertRaises(ValueError):
                bench.summarize(250_000_000, samples)


if __name__ == "__main__":
    unittest.main()
