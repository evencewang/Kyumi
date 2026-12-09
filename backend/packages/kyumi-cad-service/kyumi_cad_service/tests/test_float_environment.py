"""Conversion refuses a floating-point environment that flushes subnormals (add-converter-golden-gate Decision 14)."""

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from kyumi_cad_service import convert as converter
from kyumi_cad_service.convert import FloatingPointEnvironmentError, convert, subnormals_survive


class FloatEnvironment(unittest.TestCase):
    def test_this_environment_keeps_subnormals(self):
        self.assertTrue(subnormals_survive())

    def test_flushing_is_an_environment_error_not_a_read_failure(self):
        self.assertTrue(issubclass(FloatingPointEnvironmentError, RuntimeError))
        self.assertFalse(issubclass(FloatingPointEnvironmentError, ValueError))

    def assert_refused_without_a_bundle(self, source, probe):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "out" / "model.kcb"
            target.parent.mkdir()
            with mock.patch.object(converter, "subnormals_survive", probe), \
                    mock.patch.object(converter, "read_step", side_effect=AssertionError("the source was read")):
                with self.assertRaises(FloatingPointEnvironmentError):
                    convert(source if source == "demo" else Path(folder) / source, target)
            self.assertFalse(target.exists())
            bundles = target.parent / "bundles"
            self.assertEqual(sorted(path.name for path in bundles.iterdir()) if bundles.exists() else [], [])

    def test_a_flushing_environment_is_refused_before_the_source_is_read(self):
        self.assert_refused_without_a_bundle("never-read.step", mock.Mock(return_value=False))

    def test_flushing_switched_on_during_the_conversion_is_refused_before_the_bundle_moves_into_place(self):
        probe = mock.Mock(side_effect=[True, False])
        self.assert_refused_without_a_bundle("demo", probe)  # the demo is built in memory, so it reaches the end
        self.assertEqual(probe.call_count, 2)

    def test_the_guard_leaves_every_output_byte_unchanged(self):
        outputs = []
        for guard in (converter.check_float_environment, lambda: None):
            with tempfile.TemporaryDirectory() as folder, mock.patch.object(converter, "check_float_environment", guard):
                payload = convert("demo", Path(folder) / "demo.kcb")
                bundle = Path(folder) / "bundles" / payload["bundleId"]
                outputs.append((payload["bundleId"], {path.name: path.read_bytes() for path in bundle.iterdir()}))
        self.assertEqual(outputs[0], outputs[1])


if __name__ == "__main__":
    unittest.main()
