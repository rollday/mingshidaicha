"""Bounded rasterization for the configured vision API. No model calls here."""
import base64
import os
import pymupdf
try:
    from .pdf_tools import PdfError
except ImportError:
    from pdf_tools import PdfError


def prepare_visual(payload):
    path = payload.get('path') if isinstance(payload, dict) else None
    if not isinstance(path, str) or not os.path.isabs(path):
        raise PdfError('INVALID_PATH', 'An absolute internal document path is required')
    requested = payload.get('pages')
    limit = payload.get('max_pages', 4)
    image_format = payload.get('format', 'png')
    if image_format not in ('png', 'jpeg'):
        raise PdfError('INVALID_FORMAT', 'Only png and jpeg rasters are supported')
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 8:
        raise PdfError('INVALID_PAGE_LIMIT', 'Vision supports at most eight pages')
    try:
        doc = pymupdf.open(path)
    except Exception as exc:
        raise PdfError('VISUAL_OPEN_FAILED', 'The image or PDF could not be opened') from exc
    try:
        if doc.needs_pass:
            raise PdfError('PDF_ENCRYPTED', 'Encrypted PDFs are not supported')
        pages = requested if requested is not None else list(range(1, doc.page_count + 1))
        if not isinstance(pages, list) or not pages or len(pages) > limit:
            raise PdfError(
                'VISION_PAGE_LIMIT',
                'Too many image pages; use a searchable PDF or manual entry',
                {'page_count': len(pages) if isinstance(pages, list) else None, 'max_pages': limit},
            )
        images = []
        total_bytes = 0
        for page_number in pages:
            if not isinstance(page_number, int) or isinstance(page_number, bool) or not 1 <= page_number <= doc.page_count:
                raise PdfError('INVALID_PAGE', 'Invalid page number')
            page = doc.load_page(page_number - 1)
            longest = max(page.rect.width, page.rect.height)
            if longest <= 0:
                raise PdfError('INVALID_IMAGE', 'The page has invalid dimensions')
            scale = min(2, 1600 / longest)
            pixmap = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
            # JPEG 85 与 PNG 在文字识别上差别很小，体积通常是 1/2.6–1/6，
            # 长扫描件因此更不容易撞上 8MB 上限；页面预览仍用 PNG 以保住原始像素。
            if image_format == 'jpeg':
                encoded = pixmap.tobytes('jpeg', jpg_quality=85)
                mime = 'image/jpeg'
            else:
                encoded = pixmap.tobytes('png')
                mime = 'image/png'
            total_bytes += len(encoded)
            if total_bytes > 8 * 1024 * 1024:
                raise PdfError('VISION_TOO_LARGE', 'Rasterized material is too large')
            images.append({'page': page_number, 'mime': mime, 'data': base64.b64encode(encoded).decode('ascii')})
        return {'images': images}
    finally:
        doc.close()
