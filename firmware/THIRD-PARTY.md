<!--
SPDX-FileCopyrightText: 2026 kakitane

SPDX-License-Identifier: Apache-2.0
-->

# Third-party software in the KTaiko firmware

The firmware binary (`release/ktaiko-x.y.z.uf2`, and every board that has it in its flash) contains, besides the
KTaiko sources (Apache-2.0, [`LICENSES/Apache-2.0.txt`](../LICENSES/Apache-2.0.txt)), code from the projects below.
Their copyright notices and licence terms apply to that code and are reproduced here in full, so this file is
complete on its own. Distribute it together with the firmware.

| Component | Version | Licence | Licence text |
|---|---|---|---|
| Raspberry Pi Pico SDK (runtime, hardware drivers, boot stage 2 `boot2_w25q080`) | 2.1.1 (`bddd20f9`) | BSD-3-Clause | [`LICENSES/BSD-3-Clause.txt`](../LICENSES/BSD-3-Clause.txt) |
| TinyUSB (USB device stack, HID class, RP2040 driver, also used for the RP2350; bundled with the SDK) | `86ad6e56` | MIT | [`LICENSES/MIT.txt`](../LICENSES/MIT.txt) |
| newlib C library (memory allocation, string and conversion functions) | from Arm GNU Toolchain 14.2.Rel1 | BSD-style, per file | see below |
| libgcc (integer division helper) | from Arm GNU Toolchain 14.2.Rel1 | GPL-3.0 with the GCC Runtime Library Exception | see below |

## Raspberry Pi Pico SDK
```
Copyright 2020 (c) 2020 Raspberry Pi (Trading) Ltd.
```
(Individual files: Copyright (c) 2020, 2021, 2023, 2024 Raspberry Pi (Trading) Ltd.)

Licence (BSD-3-Clause, the text of the SDK's `LICENSE.TXT`):
```
Copyright 2020 (c) 2020 Raspberry Pi (Trading) Ltd.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
   disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products
   derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## TinyUSB
```
Copyright (c) 2018, hathach (tinyusb.org)
Copyright (c) 2019 Ha Thach (tinyusb.org)
Copyright (c) 2019 Nathan Conrad
Copyright (c) 2019 Sylvain Munaut <tnt@246tNt.com>
Copyright (c) 2020 Peter Lawrence
Copyright (c) 2020 Raspberry Pi (Trading) Ltd.
Copyright (c) 2020 Reinhard Panhuber, Jerzy Kasenberg
Copyright (c) 2021 Koji KITAYAMA
Copyright (c) 2021 XMOS LIMITED
```
Licence (MIT, the text of TinyUSB's `LICENSE`):
```
The MIT License (MIT)

Copyright (c) 2018, hathach (tinyusb.org)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## newlib and libgcc
The C library (newlib) and the compiler runtime (libgcc) come with the
[Arm GNU Toolchain 14.2.Rel1](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads) that builds the
firmware (`toolchain.lock`).
- newlib: each file carries its own permissive (BSD-style or similar) licence; they are collected in
  [`COPYING.NEWLIB`](https://sourceware.org/git/?p=newlib-cygwin.git;a=blob;f=COPYING.NEWLIB) of the newlib sources.
- libgcc: GPL-3.0 with the GCC Runtime Library Exception, which allows distributing the firmware under its own
  licence without further conditions.

The list above was taken from the linker map of the firmware build (`build/ktaiko.elf.map`); update it when the
SDK or the toolchain version changes.
