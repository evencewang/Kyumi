"""Fit the first drawing sheet on an opaque white page with transparent margins."""
from math import floor
from pathlib import Path

from PIL import Image

from app.core.constants import ErrorCode
from app.core.errors import ProcessingError
from app.services.cad_bundle.thumbnail import MARGIN, SIZE
from app.services.document_raster import ImageTooLarge, open_pdf, png_bytes, rasterize_image, rasterize_page

MAX_IMAGE_PIXELS = 100_000_000


def render_drawing_thumbnail(input_path: Path, size: int = SIZE) -> bytes:
    inner = max(1, floor(size * (1.0 - 2.0 * MARGIN)))
    try:
        with input_path.open("rb") as source:
            is_pdf = b"%PDF-" in source.read(1024)
        if is_pdf:
            with open_pdf(input_path) as document:
                if not len(document):
                    raise ValueError("Drawing has no pages.")
                paper = rasterize_page(document[0], inner)
        else:
            paper = rasterize_image(input_path, inner, max_pixels=MAX_IMAGE_PIXELS)
        canvas = Image.new("RGBA", (size, size))
        canvas.paste(paper, ((size - paper.width) // 2, (size - paper.height) // 2))
        return png_bytes(canvas)
    except ImageTooLarge as error:
        raise ProcessingError(ErrorCode.PROCESSING_FAILED, f"Drawing '{input_path.name}' is too large to render.") from error
    except Exception as error:
        raise ProcessingError(
            ErrorCode.PROCESSING_FAILED, f"Failed to render a thumbnail for '{input_path.name}'.",
            details={"exception": str(error)},
        ) from error
