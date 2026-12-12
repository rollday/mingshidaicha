import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import pymupdf as fitz
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Table, TableStyle

from python.pdf_tools import _format_markdown_table, parse_pdf


ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / "python" / "worker.py"


class PdfTableTests(unittest.TestCase):
    def make_table_pdf(self, directory: str) -> Path:
        path = Path(directory) / "table.pdf"
        doc = SimpleDocTemplate(str(path))
        data = [
            ["Fee Item", "Amount", "Timing", "In Disclosure"],
            ["Principal", "10000", "Once", "Yes"],
            ["Service Fee", "50", "Per Month", "No"],
        ]
        table = Table(data)
        table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.5, colors.black)]))
        doc.build([Paragraph("Loan Contract Summary", getSampleStyleSheet()["Normal"]), table])
        return path

    def test_extracts_markdown_tables_and_keeps_worker_stdout_clean(self):
        with tempfile.TemporaryDirectory() as directory:
            path = self.make_table_pdf(directory)
            parsed = parse_pdf({"path": str(path)})
            completed = subprocess.run(
                [sys.executable, str(WORKER)],
                input=json.dumps({
                    "operation": "parse_pdf",
                    "payload": {"path": str(path)},
                    "stream_progress": True,
                }),
                text=True,
                capture_output=True,
                cwd=ROOT,
                check=False,
            )

        page = parsed["pages"][0]
        self.assertIn("tables", page)
        self.assertEqual(len(page["tables"]), 1)
        table_md = page["tables"][0]
        self.assertIn("| Fee Item | Amount | Timing | In Disclosure |", table_md)
        self.assertIn("| Service Fee | 50 | Per Month | No |", table_md)
        self.assertNotIn("Col2", table_md)
        self.assertIn("Service Fee", page["text"])

        self.assertEqual(completed.returncode, 0)
        lines = completed.stdout.splitlines()
        self.assertGreaterEqual(len(lines), 2)
        decoded = [json.loads(line) for line in lines]
        self.assertTrue(decoded[-1]["ok"])
        self.assertEqual(decoded[-1]["result"]["pages"][0]["tables"], page["tables"])

    def test_plain_text_and_blank_pages_omit_tables(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "mixed.pdf"
            doc = fitz.open()
            doc.new_page().insert_text((72, 72), "Plain contract clause without table")
            doc.new_page()
            doc.save(path)
            doc.close()
            parsed = parse_pdf({"path": str(path)})

        self.assertNotIn("tables", parsed["pages"][0])
        self.assertNotIn("tables", parsed["pages"][1])
        self.assertTrue(parsed["needs_vision"])

    def test_format_markdown_table_rejects_degenerate_boxes_and_escapes_pipes(self):
        self.assertIsNone(_format_markdown_table([["Only Header", "Col2"]]))
        self.assertIsNone(_format_markdown_table([["Single"], ["Col"]]))
        self.assertIsNone(_format_markdown_table([["", ""], ["", ""]]))
        md = _format_markdown_table([
            ["Item", "Note"],
            ["Service\nFee", "50 | per month"],
        ])
        self.assertEqual(
            md,
            "| Item | Note |\n| --- | --- |\n| Service Fee | 50 \\| per month |",
        )


if __name__ == "__main__":
    unittest.main()
