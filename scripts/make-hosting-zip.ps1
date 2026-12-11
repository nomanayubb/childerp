# Makes the ZIP you upload to Hostinger (or any Node.js host): the app's source files only.
# It leaves out your data, secrets, test files and node_modules (the host installs those itself).
# Run from the erp folder:   powershell -ExecutionPolicy Bypass -File scripts\make-hosting-zip.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root "tmp\hosting"
New-Item -ItemType Directory -Force $out | Out-Null
$zip = Join-Path $out "childerp-upload.zip"
Remove-Item $zip -Force -ErrorAction SilentlyContinue

$excludes = @("node_modules", ".next", ".next-*", ".git", ".claude", ".npm-cache", "data", "tmp", "docs", "coverage", ".env", ".env.*", "*.db", "*.db-wal", "*.db-shm", ".secret-key", "next-env.d.ts", "*.tsbuildinfo")
$args = @("-a", "-c", "-f", $zip)
foreach ($e in $excludes) { $args += @("--exclude", $e) }
$args += @("-C", $root, ".")
& tar.exe @args
if ($LASTEXITCODE -ne 0) { throw "tar failed with exit code $LASTEXITCODE" }

$size = [math]::Round((Get-Item $zip).Length / 1MB, 2)
Write-Host "Created: $zip  ($size MB)" -ForegroundColor Green
