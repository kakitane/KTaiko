# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# KTaiko firmware toolchain setup (Windows, PowerShell 5.1 or 7).
# Downloads the exact versions listed in ../toolchain.lock into <repo>/.toolchain, verifies SHA256,
# extracts them, and checks out the Pico SDK at the pinned commit. Safe to run again (skips what is done).
#   powershell -ExecutionPolicy Bypass -File firmware\tools\setup.ps1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# PowerShell 5.1 on older Windows 10 defaults to TLS 1.0/1.1; enable TLS 1.2 for GitHub / Arm downloads.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$fw   = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $fw
$tc   = Join-Path $repo '.toolchain'
$dl   = Join-Path $tc 'dl'
New-Item -ItemType Directory -Force $dl | Out-Null

$lock = @{}
foreach ($line in Get-Content (Join-Path $fw 'toolchain.lock')) {
    if ($line -match '^\s*#' -or $line.Trim() -eq '') { continue }
    $f = $line.Split('|')
    $lock[$f[0]] = @{ version = $f[1]; url = $f[2]; sha = $f[3].ToLower() }
}

function Get-Verified($name, $file) {
    $e = $lock[$name]
    $path = Join-Path $dl $file
    if (Test-Path $path) {
        if ((Get-FileHash -Algorithm SHA256 $path).Hash.ToLower() -eq $e.sha) { return $path }
        Remove-Item $path
    }
    Write-Host "download $name $($e.version)"
    Invoke-WebRequest -UseBasicParsing -Uri $e.url -OutFile $path
    $h = (Get-FileHash -Algorithm SHA256 $path).Hash.ToLower()
    if ($h -ne $e.sha) { Remove-Item $path; throw "SHA256 mismatch for $name : got $h, expected $($e.sha)" }
    return $path
}

function Expand-Once($zip, $dest, $marker) {
    if (Test-Path (Join-Path $dest $marker)) { return }
    Write-Host "extract $(Split-Path -Leaf $zip) -> $dest"
    New-Item -ItemType Directory -Force $dest | Out-Null
    Expand-Archive -Force -Path $zip -DestinationPath $dest
}

$armVer = $lock['arm-gnu-toolchain'].version.ToLower()
$cmVer  = $lock['cmake'].version
$njVer  = $lock['ninja'].version
$ptVer  = ($lock['picotool'].version -split ' ')[0]
$sdkVer = $lock['pico-sdk'].version

$arm = Get-Verified 'arm-gnu-toolchain' 'arm.zip'
Expand-Once $arm (Join-Path $tc "arm-gnu-toolchain-$armVer") 'bin\arm-none-eabi-gcc.exe'
$cm = Get-Verified 'cmake' 'cmake.zip'
Expand-Once $cm (Join-Path $tc "cmake-$cmVer") "cmake-$cmVer-windows-x86_64\bin\cmake.exe"
$nj = Get-Verified 'ninja' 'ninja.zip'
Expand-Once $nj (Join-Path $tc "ninja-$njVer") 'ninja.exe'
$pt = Get-Verified 'picotool' 'picotool.zip'
Expand-Once $pt (Join-Path $tc "picotool-$ptVer") 'picotool\picotool.exe'
$wd = Get-Verified 'w64devkit' 'w64devkit.7z.exe'
if (-not (Test-Path (Join-Path $tc 'w64devkit\bin\gcc.exe'))) {
    Write-Host 'extract w64devkit (7z self-extractor)'
    & $wd -y "-o$tc" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "w64devkit extraction failed (exit $LASTEXITCODE)" }
}

# Pico SDK at the pinned commit, with only the TinyUSB submodule
$sdk = Join-Path $tc "pico-sdk-$sdkVer"
$commit = $lock['pico-sdk'].sha
if (-not (Test-Path (Join-Path $sdk '.git'))) {
    git clone --quiet --branch $sdkVer --depth 1 $lock['pico-sdk'].url $sdk
    if ($LASTEXITCODE -ne 0) { throw "git clone pico-sdk failed (exit $LASTEXITCODE)" }
}
$head = (git -C $sdk rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $head -ne $commit) { throw "pico-sdk HEAD $head != pinned $commit" }
git -C $sdk submodule update --init --depth 1 lib/tinyusb | Out-Null
if ($LASTEXITCODE -ne 0) { throw "git submodule update lib/tinyusb failed (exit $LASTEXITCODE)" }

Write-Host ''
Write-Host 'toolchain ready:'
Write-Host ('  ' + (& (Join-Path $tc "arm-gnu-toolchain-$armVer\bin\arm-none-eabi-gcc.exe") --version | Select-Object -First 1))
Write-Host ('  ' + (& (Join-Path $tc "cmake-$cmVer\cmake-$cmVer-windows-x86_64\bin\cmake.exe") --version | Select-Object -First 1))
Write-Host ('  ninja ' + (& (Join-Path $tc "ninja-$njVer\ninja.exe") --version))
Write-Host ('  ' + (& (Join-Path $tc 'w64devkit\bin\gcc.exe') --version | Select-Object -First 1))
Write-Host ('  pico-sdk ' + $head + '  tinyusb ' + (git -C (Join-Path $sdk 'lib\tinyusb') rev-parse HEAD).Trim())
