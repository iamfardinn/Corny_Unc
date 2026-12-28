# Uncle Patrol — play over the internet.
# Starts the game server (if it isn't running) and opens a free Cloudflare "quick tunnel" to it.
# Share the https://....trycloudflare.com link it prints; it changes every time you run this.
# Requires: Node.js, and cloudflared (install once:  winget install --id Cloudflare.cloudflared)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Node.js is not installed (https://nodejs.org).' -ForegroundColor Red; exit 1 }
$cf = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cf) {
  $guess = Join-Path ${env:ProgramFiles(x86)} 'cloudflared\cloudflared.exe'
  if (Test-Path $guess) { $cf = Get-Item $guess } else {
    Write-Host 'cloudflared is not installed. Install it once with:' -ForegroundColor Yellow
    Write-Host '    winget install --id Cloudflare.cloudflared' -ForegroundColor Cyan
    Write-Host 'then open a NEW terminal and run this script again.'
    exit 1
  }
}
$cfPath = if ($cf.Source) { $cf.Source } else { $cf.FullName }

# start the game server in its own window unless something already listens on 8124
$listening = Get-NetTCPConnection -LocalPort 8124 -State Listen -ErrorAction SilentlyContinue
if (-not $listening) {
  Start-Process -FilePath 'node' -ArgumentList "`"$here\server.mjs`"" -WorkingDirectory $here
  Start-Sleep -Seconds 1
}

Write-Host ''
Write-Host '  Opening a secure tunnel... look for the line with  https://....trycloudflare.com' -ForegroundColor Yellow
Write-Host '  Send that link to your friends. YOU should also join through it (or http://localhost:8124).' -ForegroundColor Yellow
Write-Host '  Keep this window open while you play. Ctrl+C closes the tunnel.' -ForegroundColor Yellow
Write-Host ''
& $cfPath tunnel --url http://localhost:8124 --no-autoupdate
