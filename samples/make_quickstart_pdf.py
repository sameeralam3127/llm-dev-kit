"""Write samples/quickstart.pdf, the document `make quickstart` uploads.

    python samples/make_quickstart_pdf.py

The text is fictional, so a model cannot answer the quick start's question from
what it already knows: a correct answer proves retrieval found the passage. The
checked fact is the year Lantern Rock lighthouse was first lit, 1897. Standard
library only; the PDF is plain Helvetica text, one page.
"""

from pathlib import Path

LINES = [
    "Lantern Rock Lighthouse: a short history",
    "",
    "Lantern Rock is a granite islet two miles off the fictional harbour town of",
    "Wrenmouth. The lighthouse on it was first lit on 14 March 1897, after six",
    "winters of building work that stopped every November when the sea rose.",
    "",
    "The tower is 31 metres tall and painted in red and white bands. Its lamp",
    "shows two white flashes every fifteen seconds and can be seen from 19",
    "nautical miles away in clear weather.",
    "",
    "The first keeper was Ada Pellow, who kept the light for 22 years. The",
    "station was automated in 1968, and the keepers' cottage is now a small",
    "museum, open on weekends from May to September.",
]

OUT = Path(__file__).with_name("quickstart.pdf")


def _escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build(lines: list[str]) -> bytes:
    """A one-page PDF with one line of text per item; an empty item is a blank line."""
    ops = ["BT /F1 11 Tf 14 TL 56 740 Td"]
    ops += [f"({_escape(line)}) Tj T*" for line in lines]
    ops.append("ET")
    content = "\n".join(ops).encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        + b"/Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n".encode()
    out += f"startxref\n{xref}\n%%EOF\n".encode()
    return out


if __name__ == "__main__":
    OUT.write_bytes(build(LINES))
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")
