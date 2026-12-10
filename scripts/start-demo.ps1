# Starts the DEMO (production build, demo database, practice FBR) and a temporary public link to it.
# Run from the erp folder:   powershell -ExecutionPolicy Bypass -File scripts\start-demo.ps1
# Needs once:  npm run build   |   npx tsx scripts/seed-demo.mts --reset   |   tmp\tools\cloudflared.exe
# Prints the link to give your tester. Close the two background windows (or restart the PC) to stop it.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$tools = Join-Path $root "tmp\tools"
if (-not (Test-Path (Join-Path $tools "cloudflared.exe"))) { throw "tmp\tools\cloudflared.exe is missing (download it from github.com/cloudflare/cloudflared/releases)." }
if (-not (Test-Path (Join-Path $root "data\demo.db"))) { throw "No demo data yet. Run: npx tsx scripts/seed-demo.mts --reset" }
if (-not (Test-Path (Join-Path $root ".next\BUILD_ID"))) { throw "No production build yet. Run: npm run build" }

Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath "node" -ArgumentList "scripts\demo-server.mjs" -WorkingDirectory $root -WindowStyle Minimized
Start-Sleep -Seconds 6
$err = Join-Path $tools "tunnel.err"
Remove-Item $err -Force -ErrorAction SilentlyContinue
Start-Process -FilePath (Join-Path $tools "cloudflared.exe") -ArgumentList @("tunnel", "--no-autoupdate", "--url", "http://localhost:9600") `
  -RedirectStandardError $err -RedirectStandardOutput (Join-Path $tools "tunnel.out") -WindowStyle Hidden
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  if (Test-Path $err) {
    $m = Select-String -Path $err -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" | Select-Object -First 1
    if ($m) { Write-Host "`nDemo link: $($m.Matches[0].Value)`nLogins: tmp\demo-share\credentials.txt" -ForegroundColor Green; return }
  }
}
Write-Host "The tunnel did not give a link yet. Look inside tmp\tools\tunnel.err" -ForegroundColor Yellow
