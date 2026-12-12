"""Local PDF text and layout extraction using PyMuPDF, without OCR or rendering."""

from __future__ import annotations

import contextlib
import io
import os
import re
from typing import Any, Callable


class PdfError(Exception):
    def __init__(self, code: str, message: str, details: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details


def _format_markdown_table(rows: list[list[Any]]) -> str | None:
    cleaned: list[list[str]] = []
    for row in rows[:200]:
        if not isinstance(row, (list, tuple)):
            continue
        cells = [re.sub(r"\s+", " ", str(cell or "")).strip().replace("|", "\\|") for cell in row]
        if any(cells):
            cleaned.append(cells)
    if len(cleaned) < 2:
        return None
    col_count = max(len(r) for r in cleaned)
    if col_count < 2:
        return None
    normalized = [r + [""] * (col_count - len(r)) for r in cleaned]
    header = "| " + " | ".join(normalized[0]) + " |"
    separator = "| " + " | ".join(["---"] * col_count) + " |"
    body = ["| " + " | ".join(row) + " |" for row in normalized[1:]]
    return "\n".join([header, separator, *body])


def _extract_page_tables(page: Any, page_text: str) -> list[str]:
    if not page_text.strip():
        return []
    try:
        # PyMuPDF 1.28+ prints a pymupdf_layout suggestion to stdout on first find_tables() call.
        with contextlib.redirect_stdout(io.StringIO()):
            found = page.find_tables()
    except Exception:
        return []
    tables: list[str] = []
    total_chars = 0
    for tab in getattr(found, "tables", [])[:20]:
        try:
            md = _format_markdown_table(tab.extract())
        except Exception:
            continue
        if not md:
            continue
        if total_chars + len(md) > 40000:
            break
        tables.append(md)
        total_chars += len(md)
    return tables


def parse_pdf(
    payload: Any,
    progress: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise PdfError("INVALID_INPUT", "payload must be an object")
    path = payload.get("path")
    if not isinstance(path, str) or not os.path.isabs(path):
        raise PdfError("INVALID_PATH", "path must be an absolute local file path")
    max_pages = payload.get("max_pages", 30)
    if isinstance(max_pages, bool) or not isinstance(max_pages, int) or max_pages < 1:
        raise PdfError("INVALID_PAGE_LIMIT", "max_pages must be a positive integer")
    try:
        import pymupdf as fitz  # type: ignore[import-not-found]
    except ImportError as exc:
        raise PdfError("PDF_DEPENDENCY_MISSING", "PyMuPDF is required for PDF parsing") from exc
    try:
        document = fitz.open(path)
    except Exception as exc:
        raise PdfError("PDF_OPEN_FAILED", "PDF is damaged or could not be opened") from exc
    try:
        if document.needs_pass:
            raise PdfError("PDF_ENCRYPTED", "Encrypted PDFs are not supported")
        page_count = document.page_count
        if page_count > max_pages:
            raise PdfError("PDF_PAGE_LIMIT_EXCEEDED", "PDF exceeds max_pages",
                           {"page_count": page_count, "max_pages": max_pages})
        pages: list[dict[str, Any]] = []
        for page_index in range(page_count):
            page = document.load_page(page_index)
            rect = page.rect
            rotation = page.rotation_matrix
            def display_box(box):
                return [float(v) for v in fitz.Rect(*box) * rotation]
            blocks = []
            for block in page.get_text("blocks"):
                if len(block) < 5:
                    continue
                text = str(block[4]).strip()
                if not text:
                    continue
                blocks.append({"bbox": [float(v) for v in block[:4]], "display_bbox": display_box(block[:4]), "text": text})
            words = [{"bbox": [float(v) for v in word[:4]], "display_bbox": display_box(word[:4]), "text": str(word[4])}
                     for word in page.get_text("words", sort=True)]
            text = page.get_text("text")
            tables = _extract_page_tables(page, text)
            page_entry: dict[str, Any] = {
                "page": page_index + 1, "width": float(rect.width), "height": float(rect.height),
                "rotation": page.rotation, "text": text, "blocks": blocks, "words": words,
            }
            if tables:
                page_entry["tables"] = tables
            pages.append(page_entry)
            if progress is not None:
                progress({"stage": "parse_pdf", "page": page_index + 1, "total_pages": page_count})
        return {"page_count": page_count, "pages": pages,
                "needs_vision": any(not p["text"].strip() for p in pages)}
    finally:
        document.close()
