# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Turn a render into a home page image: cut to the subject with a small margin, scale to the given width, save as
WebP with transparency. Needs Pillow (KiCad's own python.exe has it).

Usage: to_webp.py board|case <render .png> <output .webp> <width>
  board  KiCad render: keep only the board's own pixels (drops the soft floor shadow, which would show as a grey
         halo on the black hero).
  case   OpenSCAD render (default colour scheme): the background becomes transparent and the yellow model a neutral
         light grey, shaded as rendered.
"""
from collections import deque
import sys

from PIL import Image


def crop_save(im, dst, width):
    box = im.getchannel("A").point(lambda a: 255 if a > 24 else 0).getbbox()
    if box is None:
        sys.exit(f"to_webp.py: empty image after transparency extraction ({dst})")
    m = int(0.03 * max(box[2] - box[0], box[3] - box[1]))
    box = (max(0, box[0] - m), max(0, box[1] - m), min(im.width, box[2] + m), min(im.height, box[3] + m))
    im = im.crop(box)
    im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    im.save(dst, "WEBP", quality=88, method=6)
    print(f"{dst}: {im.width} x {im.height}")


def board(src, dst, width):
    im = Image.open(src).convert("RGBA")
    im.putalpha(im.getchannel("A").point(lambda v: 255 if v > 235 else 0))
    crop_save(im, dst, width)


def case(src, dst, width):
    im = Image.open(src).convert("RGB")
    w, h = im.size
    bg = im.getpixel((4, 4))
    px = im.load()

    def dist(x, y):
        r, g, b = px[x, y]
        return abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2])

    # Flood-fill exterior background from the image borders so bright interior highlights stay opaque
    is_bg = bytearray(w * h)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            if dist(x, y) < 24 and not is_bg[y * w + x]:
                is_bg[y * w + x] = 1
                q.append((x, y))
    for y in range(1, h - 1):
        for x in (0, w - 1):
            if dist(x, y) < 24 and not is_bg[y * w + x]:
                is_bg[y * w + x] = 1
                q.append((x, y))
    while q:
        x, y = q.popleft()
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not is_bg[idx] and dist(nx, ny) < 24:
                    is_bg[idx] = 1
                    q.append((nx, ny))

    out = Image.new("RGBA", im.size)
    po = out.load()
    for y in range(h):
        row = y * w
        for x in range(w):
            if is_bg[row + x]:
                continue
            r, g, b = px[x, y]
            v = min(1.0, max(0.0, (0.299 * r + 0.587 * g + 0.114 * b - 30) / 175))
            c = int(70 + v * 178)
            d = abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2])
            if d < 60 and (
                (x > 0 and is_bg[row + x - 1]) or (x + 1 < w and is_bg[row + x + 1]) or
                (y > 0 and is_bg[row - w + x]) or (y + 1 < h and is_bg[row + w + x])
            ):
                alpha = max(0, int(255 * (d - 24) / 36))
            else:
                alpha = 255
            po[x, y] = (c, c, min(255, c + 3), alpha)
    crop_save(out, dst, width)


if __name__ == "__main__":
    if len(sys.argv) != 5 or sys.argv[1] not in ("board", "case"):
        sys.exit("Usage: to_webp.py board|case <render .png> <output .webp> <width>")
    mode, src, dst, width = sys.argv[1:5]
    {"board": board, "case": case}[mode](src, dst, int(width))
