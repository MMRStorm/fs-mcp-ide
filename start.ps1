param(
    [Parameter(Position = 0)]
    [string]$Workspace = "",
    [int]$Port = 3001,
    [ValidateSet("allowlist", "all", "disabled")]
    [string]$CommandMode = ""
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

if (-not (Test-Path (Join-Path $ScriptDir "node_modules"))) {
    Write-Host "Installation des dependances npm..." -ForegroundColor Cyan
    npm install
}

# Prepare node arguments
$NodeArgs = @("src/server.js", "--port", "$Port")
if ($Workspace -ne "") {
    $ResolvedWs = (Resolve-Path $Workspace).Path
    $NodeArgs += @("--workspace", $ResolvedWs)
}
if ($CommandMode -ne "") {
    $NodeArgs += @("--command-mode", $CommandMode)
}

# Find cloudflared if installed
$CloudflaredCmd = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $CloudflaredCmd) {
    $DefaultCfPath = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
    if (Test-Path $DefaultCfPath) { $CloudflaredCmd = Get-Item $DefaultCfPath }
}

$TunnelProc = $null
$TunnelLog = Join-Path $ScriptDir "cloudflared.log"

try {
    if ($CloudflaredCmd) {
        if (Test-Path $TunnelLog) { Remove-Item $TunnelLog -Force }
        Write-Host ""
        Write-Host "Ouverture du tunnel HTTPS Cloudflare..." -ForegroundColor Cyan

        $TunnelProc = Start-Process -FilePath $CloudflaredCmd.Source `
            -ArgumentList @("tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate") `
            -RedirectStandardError $TunnelLog `
            -NoNewWindow -PassThru

        $PublicUrl = $null
        for ($i = 0; $i -lt 40; $i++) {
            Start-Sleep -Milliseconds 300
            if (Test-Path $TunnelLog) {
                $content = Get-Content $TunnelLog -Raw -ErrorAction SilentlyContinue
                if ($content -match "(https://[a-z0-9-]+\.trycloudflare\.com)") {
                    $PublicUrl = $Matches[1]
                    break
                }
            }
        }

        if ($PublicUrl) {
            Write-Host ""
            Write-Host "==============================================================" -ForegroundColor Green
            Write-Host "  TUNNEL HTTPS PRET POUR FRANCE STUDENT IA" -ForegroundColor Green
            Write-Host "==============================================================" -ForegroundColor Green
            Write-Host "  URL MCP (SSE)  : $PublicUrl/sse" -ForegroundColor Yellow
            Write-Host "  URL MCP (HTTP) : $PublicUrl/mcp" -ForegroundColor Gray
            Write-Host "==============================================================" -ForegroundColor Green
        } else {
            Write-Host "Tunnel demarre, mais URL pas encore detectee. Verifie cloudflared.log." -ForegroundColor Yellow
        }
    } else {
        Write-Host ""
        Write-Host "[Info] cloudflared n'est pas installe." -ForegroundColor Yellow
        Write-Host "Pour exposer le serveur a France Student IA en 1 commande :" -ForegroundColor Yellow
        Write-Host "  winget install Cloudflare.cloudflared" -ForegroundColor Cyan
        Write-Host "Puis relance ce script (ouvre un nouveau terminal apres installation)." -ForegroundColor Yellow
        Write-Host ""
    }

    # Run MCP server in foreground so logs are visible and Ctrl+C stops cleanly
    & node @NodeArgs
}
finally {
    if ($TunnelProc -and -not $TunnelProc.HasExited) {
        Write-Host "`nFermeture du tunnel Cloudflare..." -ForegroundColor Cyan
        Stop-Process -Id $TunnelProc.Id -Force -ErrorAction SilentlyContinue
    }
}
