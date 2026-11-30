# T177: fetch the PDFium binary that matches pdfium-render 0.9.6 (pdfium_8125).
# Run from anywhere: powershell -ExecutionPolicy Bypass -File scripts/fetch-pdfium.ps1
$ErrorActionPreference = 'Stop'

$url = 'https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8125/pdfium-win-x64.tgz'
$sha = '9a964261760cff52570aabf038ab346d3a5034dd8b30d0d5fe8861235d356b8b'
$repo = Split-Path -Parent $PSScriptRoot
$targetDir = Join-Path $repo 'native/lh-pdf/bin'
$target = Join-Path $targetDir 'pdfium.dll'

if (Test-Path $target) {
    Write-Host "pdfium.dll already present at $target"
    exit 0
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) "lh-pdfium-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $scratch | Out-Null
try {
    $archive = Join-Path $scratch 'pdfium.tgz'
    Write-Host "Downloading $url"
    Invoke-WebRequest -Uri $url -OutFile $archive
    $actual = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash.ToLowerInvariant()
    if ($actual -ne $sha) { throw "SHA-256 mismatch: expected $sha, got $actual" }

    $extract = Join-Path $scratch 'extract'
    New-Item -ItemType Directory -Path $extract | Out-Null
    tar -xzf $archive -C $extract
    $dll = Get-ChildItem -Path $extract -Filter 'pdfium.dll' -Recurse | Select-Object -First 1
    if (-not $dll) { throw 'The archive did not contain pdfium.dll' }

    New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    Copy-Item -Path $dll.FullName -Destination $target -Force
    Write-Host "Installed $target"
    Write-Host 'The GNU Rust binary loads this C-ABI DLL at runtime; no MSVC toolchain is needed.'
}
finally {
    Remove-Item -Recurse -Force $scratch -ErrorAction SilentlyContinue
}
