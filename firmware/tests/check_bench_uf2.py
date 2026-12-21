# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Check every load address in the standalone RP2350 RAM diagnostic."""
from pathlib import Path
import struct
import sys


def check(image):
    if not image or len(image) % 512:
        raise ValueError('Incomplete UF2')
    blocks = len(image) // 512
    for index in range(blocks):
        offset = index * 512
        first, second, flags, address, size, number, total, family = struct.unpack_from('<8I', image, offset)
        end, = struct.unpack_from('<I', image, offset + 508)
        if (first, second, end) != (0x0A324655, 0x9E5D5157, 0x0AB16F30):
            raise ValueError(f'Invalid UF2 block {index}')
        if (flags, family) != (0x2000, 0xE48BFF59) or (number, total) != (index, blocks):
            raise ValueError(f'Unexpected target or block order at block {index}')
        if size != 256 or address != 0x20000000 + index * 256 or address + size > 0x20080000:
            raise ValueError(f'Expected contiguous RP2350 SRAM, got {address:#010x} at block {index}')


if __name__ == '__main__':
    check(Path(sys.argv[1]).read_bytes())
    print('J3 bench UF2: RP2350 SRAM only')
