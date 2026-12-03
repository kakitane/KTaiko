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
import sys

from PIL import Image


def crop_save(im, dst, width):
    box = im.getchannel("A").point(lambda a: 255 if a > 24 else 0).getbbox()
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
    bg = im.getpixel((4, 4))
    out = Image.new("RGBA", im.size)
    px, po = im.load(), out.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b = px[x, y]
            d = abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2])
            if d < 24:
                continue   # background
            v = min(1.0, max(0.0, (0.299 * r + 0.587 * g + 0.114 * b - 30) / 175))
            c = int(70 + v * 178)
            po[x, y] = (c, c, min(255, c + 3), 255 if d > 60 else int(255 * (d - 24) / 36))
    crop_save(out, dst, width)


if __name__ == "__main__":
    mode, src, dst, width = sys.argv[1:5]
    {"board": board, "case": case}[mode](src, dst, int(width))
