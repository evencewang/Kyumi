from contextlib import closing, contextmanager
from io import BytesIO
from pathlib import Path
from threading import Lock

from PIL import Image
from pypdfium2 import PdfDocument

_pdfium_lock = Lock()
_raster_formats = ("JPEG", "PNG", "WEBP")


@contextmanager
def open_pdf(source: bytes | Path):
    # PDFium permits only one caller per process, even across independent documents.
    with _pdfium_lock, PdfDocument(source) as document:
        yield document


def rasterize_page(page, size: int, *, max_scale: float = float("inf")) -> Image.Image:
    width, height = page.get_size()
    if min(width, height) <= 0:
        raise ValueError("Page has no area.")
    with closing(page.render(scale=min(size / max(width, height), max_scale), rev_byteorder=True)) as bitmap:
        return bitmap.to_pil().convert("RGB")


class ImageTooLarge(ValueError):
    pass


def rasterize_image(source: bytes | Path, size: int, *, max_pixels: int) -> Image.Image:
    try:
        with Image.open(BytesIO(source) if isinstance(source, bytes) else source, formats=_raster_formats) as image:
            width, height = image.size
            if width * height > max_pixels:
                raise ImageTooLarge(f"Image exceeds the pixel limit ({width}×{height}).")
            scale = size / max(width, height)
            dimensions = max(1, round(width * scale)), max(1, round(height * scale))
            if image.format == "JPEG":
                image.draft("RGB", dimensions)
            resized = image.convert("RGBA").resize(dimensions, Image.Resampling.LANCZOS)
            paper = Image.new("RGB", dimensions, "white")
            paper.paste(resized, mask=resized.getchannel("A"))
            return paper
    except Image.DecompressionBombError as error:
        raise ImageTooLarge("Image exceeds the pixel limit.") from error


def png_bytes(image: Image.Image) -> bytes:
    output = BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()
