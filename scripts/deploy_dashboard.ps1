<#
.SYNOPSIS
  Publish the owner's stats dashboard to https://armrest-stats.pages.dev (Cloudflare Pages).

.DESCRIPTION
  The page holds no numbers and no key: it reads them from the relay with the stats key, which
  only the owner's browsers hold. Sign a browser in with the link from
  scripts/dashboard_link.py (a QR for a phone). See scripts/build_dashboard_site.py for the
  headers (strict CSP, no indexing, no framing).

  Refuses uncommitted changes to dashboard/, like deploy_web.ps1. Log in once with: npx wrangler login

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_dashboard.ps1
#>
param(
    [string]$Project = "armrest-stats",
    [switch]$AllowDirty
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$out = Join-Path ([IO.Path]::GetTempPath()) "armrest-stats-site"

function Invoke-Step([string]$label, [scriptblock]$block) {
    Write-Host "==> $label" -ForegroundColor Cyan
    $ErrorActionPreference = "Continue"  # native tools write progress to stderr
    & $block
    if ($LASTEXITCODE -ne 0) { throw "$label failed (exit $LASTEXITCODE)" }
}

Push-Location $repo
try {
    $dirty = git status --porcelain -- dashboard scripts/build_dashboard_site.py
    if ($dirty -and -not $AllowDirty) {
        Write-Host $dirty
        throw "dashboard/ has uncommitted changes. Commit them first, or pass -AllowDirty."
    }
    $commit = (git rev-parse --short HEAD).Trim()
    $python = Join-Path $repo ".venv\Scripts\python.exe"
    if (-not (Test-Path $python)) { $python = "python" }
    Invoke-Step "build the site" { & $python scripts/build_dashboard_site.py $out }

    $ErrorActionPreference = "Continue"
    $projects = npx wrangler pages project list 2>$null | Out-String
    if ($projects -notmatch "\b$Project\b") {
        # --force: a plain Pages project like armrest-app (newer wrangler would make a Worker instead)
        Invoke-Step "create the Pages project" { npx wrangler pages project create $Project --production-branch main --force }
    }
    Invoke-Step "wrangler pages deploy" {
        npx wrangler pages deploy $out --project-name $Project --branch main --commit-hash $commit
    }
    Write-Host "Done: https://$Project.pages.dev (commit $commit). Sign a browser in: python scripts/dashboard_link.py" -ForegroundColor Green
} finally {
    Pop-Location
}
