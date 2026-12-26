import csv
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from draw_label_sample import main


class DrawLabelSampleTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.source = Path(folder.name) / "match.xml"
        self.target = Path(folder.name) / "sample.csv"
        self.target.write_text("existing work", encoding="utf-8")
        self.source.write_text(
            '<Event id="7" period_id="1" type_id="1" min="2" sec="31" player_id="5"/>',
            encoding="utf-8",
        )

    def test_empty_sample_preserves_existing_work(self):
        self.source.write_text('<Event period_id="3" type_id="1" player_id="5"/>', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "No eligible"):
            main(self.source, self.target)
        self.assertEqual(self.target.read_text(encoding="utf-8"), "existing work")

    def test_write_failure_preserves_existing_work(self):
        with patch.object(csv.DictWriter, "writerows", side_effect=OSError("full")):
            with self.assertRaises(OSError):
                main(self.source, self.target)
        self.assertEqual(self.target.read_text(encoding="utf-8"), "existing work")

    def test_success_replaces_sample_with_header_and_events(self):
        main(self.source, self.target)
        with self.target.open(encoding="utf-8", newline="") as sample:
            row, = csv.DictReader(sample)
        self.assertEqual(row["source_event_id"], "7")
        self.assertEqual(row["stratum"], "pass")
        self.assertEqual(row["label_termination"], "yes")
