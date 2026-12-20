<!--
SPDX-FileCopyrightText: 2026 kakitane

SPDX-License-Identifier: Apache-2.0
-->

# Rev 1.0 USB-A host port

J3 uses GPIO19 for power, GPIO20 for active-low fault indication, GPIO21 for D−
and GPIO22 for D+. The PC and Switch firmware keeps J3 off. The [RAM diagnostic](bench.c)
exercises one directly attached HID device with up to four HID interfaces. It counts
input reports and accepted drum hits without forwarding either to the PC.

## Build and load

Follow the [toolchain setup](../BUILD.md), then run these commands from the repository
root with Python 3 available as `python` (or set `PY=python3`).

```sh
sh firmware/tests/run_tests.sh
sh firmware/host/build.sh
(cd firmware/build-host/j3 && sha256sum -c ktaiko-j3-bench.uf2.sha256)
```

The build checks the pinned SDK and [Pico-PIO-USB](https://github.com/sekigon-gonnoc/Pico-PIO-USB/tree/b186e36bea0f3bcc2ee94ca1fa81e7f71281443a)
revisions and verifies every UF2 block targets RP2350 SRAM. Distribute the diagnostic
with the generated `Pico-PIO-USB-LICENSE.txt` (MIT, © 2021 sekigon-gonnoc),
[third-party notices](../THIRD-PARTY.md) and [KTaiko licence](../../LICENSES/Apache-2.0.txt).

With J3 empty, connect USB-C to the test PC while holding BOOT. Release BOOT and copy
`firmware/build-host/j3/ktaiko-j3-bench.uf2` to the RP2350 drive. Open the
**KTaiko J3 Bench** serial port with DTR enabled. Send lowercase ASCII commands
terminated by CR or LF. A power cycle restores the installed firmware and settings.

## Power budget

U4 takes power directly from the USB-C VBUS rail. Both current [USB configurations](../src/usb_descriptors.c)
declare 100 mA for the entire board. The [USB-IF power rules](https://compliance.usb.org/index.asp?UpdateFile=Electrical)
apply to the combined current of the board and its attached device.
R24 sets the [TPS25200](https://www.ti.com/lit/ds/symlink/tps25200.pdf) current limit
to 590–710 mA. That limit protects the output and cannot enforce the upstream budget.

Use a known load profile before switching on J3. Include board consumption, the attached
device's maximum draw and charging behavior. A USB configuration descriptor read after
power-up cannot qualify the initial load. Leave J3 off if either budget is unknown.

The diagnostic has its own 500 mA CDC configuration. Use an instrumented PC port
that grants this configuration. The test limits the downstream device to 100 mA
and the combined budget to 500 mA. Both are software admission limits. Measure
actual current externally, including startup. Use a known low-power HID device
without a hub, battery charging or a separate power source.

## Supervised test

1. Confirm the board revision and [silicon stepping](https://www.raspberrypi.com/news/rp2350-a4-rp2354-and-a-new-hacking-challenge/)
   for the GPIO leakage fix. The `chip` field is the raw CHIP_ID revision.
   Send `status` twice. Expect `J3 off`, `used=0`, `fault=0` and an increasing
   `adc` count. `J3 absent` disables the test on rev 0.3.
2. Check TP8 against TP3 (ground) with J3 empty. Use 0–0.10 V as the project
   off-state tolerance. Attach the qualified HID device and confirm TP8 stays low.
3. Hold MODE while sending `arm <board_mA> <device_mA>`. Substitute positive
   integers for the worst-case current of each component. Expect `J3 ramp`.
   Release MODE. EN is now high and both data outputs are disabled.
4. Measure TP8 against TP3 under load. After at least one second and before
   30 seconds have elapsed, send `vbus <measured_mV>` only for a stable
   4750–5250 mV reading. Otherwise send `stop`. The reading is a one-time
   operator confirmation. Keep monitoring voltage and current throughout the run.
5. Send `status` after enumeration. Expect `J3 active`, `checked=1`, the intended
   `id` (VID:PID), `hid` greater than zero and `errors=0`. Operate the HID device
   while striking the drum and compare subsequent readings with the baseline.
6. Send `stop`, check TP8 discharges and remove the device. Reload the RAM image
   for another run. Each boot permits one power-up.

| Field | Meaning |
| --- | --- |
| `reason` | First stop reason, or `-` before the session stops |
| `mv`, `ma` | Entered TP8 reading and device configuration's declared current in mA |
| `checked` | HID found and declared current within the entered device budget after enumeration |
| `reports`, `detached` | Nonempty HID input reports and device removal indication |
| `adc`, `overruns` | Processed ADC frames and resynchronisations since boot |
| `hits`, `max_delay_us` | Accepted hits and longest threshold-to-decision interval on the detector clock |

Compare `overruns` before and during traffic. It should stay constant. The detector
uses rev 1.0 defaults. Its decision interval excludes HID delivery and PC latency.
The host stops on a failed power check, a fault, loss of ADC progress, suspend,
reset, device removal, closing DTR or a rejected command. The diagnostic allows
five seconds for enumeration and limits bus operation to 60 seconds.

| Stop reason | Check |
| --- | --- |
| `host_fault`, `power`, `budget` | U4 fault output, EN and measured current against both budgets |
| `vbus_timeout`, `rejected` | Measurement window, command syntax and voltage range |
| `bus_start`, `enum_timeout` | Engine setup, TP8 stability and D−/D+ activity |
| `no_hid`, `descriptor`, `hid_request` | Device type, configuration and interrupt IN endpoints |
| `adc_stall` | ADC frame counter stopped advancing |
| `detach`, `unplug`, `reset`, `suspend`, `upstream`, `dtr` | Downstream device, PC connection or terminal state |
| `stop`, `limit` | Manual stop or end of the timed run |

## Sequence

| State | EN | Data lines | Transition |
| --- | --- | --- | --- |
| Absent | untouched | untouched | Any board other than rev 1.0 |
| Off | low | high impedance | Explicit start with qualified hardware, configured and awake upstream, adequate budget, inactive fault and discharged rail |
| Ramp | high | high impedance | Wait for rail confirmation and the minimum delay, latch a fault at timeout |
| Active | high | engine controlled | Stop on suspend, upstream disconnect, loss of qualification or insufficient budget |
| Fault | low | high impedance | Latched until cold boot |

The [sequencer](port.c) defaults to a 20 ms minimum and 100 ms timeout for simulated
I/O. The diagnostic requires a one-second wait for manual confirmation and extends
the timeout to 30 seconds. Measure the actual rise with C32 and the intended
load. TP8 exposes the switched rail but has no MCU sense input. A bench fixture can
supply the rail confirmation. GPIO20 reports faults and cannot confirm that voltage
is present. A standalone implementation needs an appropriate voltage monitor or a
separately qualified startup strategy.

U5 clamps the data lines to the switched supply. On a fault interrupt the diagnostic
disables both output pads before lowering EN. The main loop then stops the frame
timer, PIO and DMA. Check D−/D+ release relative to EN and TP8 on a scope, including
a controlled fault, suspend and disconnect. The fault signal alone cannot detect
every asynchronous rail collapse.

Core 0 runs native USB CDC on port 0 and the PIO host on port 1 at a system clock
of 120 MHz. The host uses PIO1 state machines 0–2, TX DMA channel 1 and a 1 ms
frame timer. Core 1 runs the [ADC sampler and detector](sampling.c) with a separate
DMA channel. The [host tests](../tests/test_host_port.c) exercise command parsing
and the order of simulated bus and power operations.
