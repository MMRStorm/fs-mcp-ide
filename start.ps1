param(
    [Parameter(Position = 0)]
    [string]$Workspace = "",
    [int]$Port = 0,
    [ValidateSet("", "allowlist", "all", "disabled")]
    [string]$CommandMode = "",
    [switch]$NoTunnel
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

if (-not (Test-Path (Join-Path $ScriptDir "node_modules"))) {
    Write-Host "Installation des dependances npm..." -ForegroundColor Cyan
    npm install
}

$ArgsList = @("src/launch.js")
if ($Workspace -ne "") { $ArgsList += @("--workspace", (Resolve-Path $Workspace).Path) }
if ($Port -gt 0) { $ArgsList += @("--port", "$Port") }
if ($CommandMode -ne "") { $ArgsList += @("--command-mode", $CommandMode) }
if ($NoTunnel) { $ArgsList += "--no-tunnel" }

& node @ArgsList
