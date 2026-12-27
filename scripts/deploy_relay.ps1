<#
.SYNOPSIS
  Build and deploy the AWS relay: staging (the default) or production.

.DESCRIPTION
  Two copies of the relay run side by side in us-east-2:
    staging  stack couch-jarvis-staging, for tests, load tests and trying relay changes first
    prod     stack couch-jarvis, what every customer's PC and phone use

  Every parameter the stack already has is kept (CloudFormation would otherwise reset an omitted
  one to its default, e.g. the budget email or the throttles); pass -Set to change one. A new stack
  starts from infra/samconfig.toml's settings for that environment.

  The stats key is never stored in git: it is read from %USERPROFILE%\.armrest\stats-token.txt
  (prod) or stats-token-staging.txt (staging), and made on the first staging deploy.

  Production refuses uncommitted changes under infra/ and shows the change set for approval,
  unless -Yes is passed.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_relay.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_relay.ps1 -Env prod
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_relay.ps1 -Env prod -Set ReservedConcurrency=50
#>
param(
    [ValidateSet("staging", "prod")]
    [string]$Env = "staging",
    [string[]]$Set = @(),
    [switch]$Yes
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$infra = Join-Path $repo "infra"
$region = "us-east-2"
$stack = if ($Env -eq "prod") { "couch-jarvis" } else { "couch-jarvis-staging" }
$configEnv = if ($Env -eq "prod") { "default" } else { "staging" }
$tokenFile = Join-Path $env:USERPROFILE (".armrest\" + $(if ($Env -eq "prod") { "stats-token.txt" } else { "stats-token-staging.txt" }))

$aws = Join-Path $env:LOCALAPPDATA "Programs\Amazon\AWSCLIV2\aws.exe"
if (-not (Test-Path $aws)) { $aws = "aws" }
$sam = "C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd"
if (-not (Test-Path $sam)) { $sam = "sam" }
$venv = Join-Path $repo ".venv\Scripts"
if (Test-Path $venv) { $env:PATH = "$venv;$env:PATH" } # sam build needs python3.12

function Invoke-Native([string]$label, [scriptblock]$block) {
    # Native tools write progress to stderr; only the exit code means failure.
    $ErrorActionPreference = "Continue"
    & $block
    if ($LASTEXITCODE -ne 0) { throw "$label failed (exit $LASTEXITCODE)" }
}

if ($Env -eq "prod") {
    $dirty = git -C $repo status --porcelain -- infra
    if ($dirty) { Write-Host $dirty; throw "infra/ has uncommitted changes: commit them before deploying production." }
}

# Current parameters, if the stack exists.
$params = [ordered]@{}
$ErrorActionPreference = "Continue"
$json = & $aws cloudformation describe-stacks --stack-name $stack --region $region --query "Stacks[0].Parameters" --output json 2>$null
$exists = $LASTEXITCODE -eq 0
$ErrorActionPreference = "Stop"
if ($exists) {
    foreach ($p in ($json | ConvertFrom-Json)) { $params[$p.ParameterKey] = $p.ParameterValue }
}

if (-not (Test-Path $tokenFile)) {
    if ($Env -eq "prod") { throw "No stats key at $tokenFile" }
    New-Item -ItemType Directory -Force (Split-Path $tokenFile) | Out-Null
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $token = [Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
    Set-Content -Path $tokenFile -Value $token -NoNewline -Encoding ascii
    Write-Host "Made a staging stats key: $tokenFile"
}
$params["StatsToken"] = (Get-Content $tokenFile -Raw).Trim()

foreach ($kv in $Set) {
    $k, $v = $kv -split "=", 2
    if (-not $v -and $kv -notmatch "=$") { throw "-Set takes Key=Value, got '$kv'" }
    if (-not $v -and $exists -and $params[$k]) {
        throw "SAM keeps the old value of $k when it is given an empty one. Clear it in the CloudFormation console (Update stack, Use existing template)."
    }
    $params[$k] = $v
}
foreach ($k in @($params.Keys)) {
    if ($params[$k] -eq "****") { throw "$k is hidden (NoEcho) in the stack: pass it with -Set $k=..." }
}

Write-Host "Deploying the $Env relay (stack $stack, $region)" -ForegroundColor Cyan
foreach ($k in $params.Keys) {
    $shown = if ($k -match "Token|Email") { "<private>" } else { $params[$k] }
    Write-Host ("  {0} = {1}" -f $k, $shown)
}

Push-Location $infra
try {
    Invoke-Native "sam build" { & $sam build }
    $overrides = @()
    if (-not $exists) {
        # A new stack: start from samconfig.toml's parameter_overrides for this environment.
        $section = (Select-String -Path "samconfig.toml" -Pattern "^\[$configEnv\.deploy\.parameters\]").LineNumber
        $line = Select-String -Path "samconfig.toml" -Pattern '^parameter_overrides\s*=\s*"(.*)"' |
            Where-Object { $_.LineNumber -gt $section } | Select-Object -First 1
        if ($line) { $overrides += @($line.Matches[0].Groups[1].Value -split "\s+" | Where-Object { $_ }) }
    }
    # SAM refuses "Name=" with nothing after it; every parameter that can be empty (BudgetEmail,
    # StatsToken) has an empty default, so leaving it out keeps it empty.
    $overrides += @($params.Keys | Where-Object { $params[$_] -ne "" } | ForEach-Object { "$_=$($params[$_])" })
    $deploy = @("deploy", "--config-env", $configEnv, "--stack-name", $stack, "--region", $region,
        "--no-fail-on-empty-changeset", "--parameter-overrides") + $overrides
    if ($Yes -or $Env -eq "staging") { $deploy += "--no-confirm-changeset" }
    Invoke-Native "sam deploy" { & $sam @deploy }
    $ErrorActionPreference = "Continue"
    & $aws cloudformation describe-stacks --stack-name $stack --region $region --query "Stacks[0].Outputs[].[OutputKey,OutputValue]" --output text
} finally {
    Pop-Location
}
