<#
Prepares this Windows computer for Beris AI: the program that runs the models (Ollama), the Beris
speech server, and the models that suit the hardware. Nothing is installed or downloaded before you
say yes. Running it again is safe: what is already there is skipped.

  setup-beris-ai.cmd              set everything up
  setup-beris-ai.cmd -CheckOnly   only show what was found and what is recommended
  setup-beris-ai.cmd -SkipModels  install the programs; download the models later from Beris Settings
  setup-beris-ai.cmd -Yes         do not ask
#>
param(
  [switch]$CheckOnly,
  [switch]$SkipModels,
  [switch]$Yes,
  # Used by the tests: a base64 JSON list of computers; prints the recommendation for each.
  [string]$AdviseFor
)
$ErrorActionPreference = 'Stop'
$tiers = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'model-tiers.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json

# The same rules as recommendModels in server/ai/modelAdvice.ts; a test compares the two.
function Get-Advice($Hardware, [string[]]$Installed = @()) {
  $room = [double]::PositiveInfinity
  if ($null -ne $Hardware.freeDiskGb) { $room = $Hardware.freeDiskGb - $tiers.diskReserveGb }
  $vram = 0
  if ($Hardware.gpu -and $Hardware.gpu.vramGb) { $vram = $Hardware.gpu.vramGb }
  $advice = @{}
  foreach ($part in 'chat', 'hear', 'speak') {
    $advice[$part] = $null
    foreach ($tier in $tiers.$part) {
      $onGpu = $tier.gpu -and $vram -ge $tier.gpu.minVramGb -and $Hardware.ramGb -ge $tier.gpu.minRamGb
      $onCpu = $tier.cpu -and $Hardware.ramGb -ge $tier.cpu.minRamGb -and $Hardware.cpuCores -ge $tier.cpu.minCores
      if (-not ($onGpu -or $onCpu)) { continue }
      $have = $Installed -contains $tier.id
      if (-not $have -and $tier.sizeGb -gt $room) { continue }
      if (-not $have) { $room -= $tier.sizeGb }
      $advice[$part] = $tier
      break
    }
  }
  $advice
}

if ($AdviseFor) {
  $computers = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($AdviseFor)) | ConvertFrom-Json
  $answers = foreach ($computer in $computers) {
    $advice = Get-Advice $computer
    [ordered]@{ chat = $advice.chat.id; hear = $advice.hear.id; speak = $advice.speak.id }
  }
  ConvertTo-Json -Compress -InputObject @($answers)
  exit 0
}

function Confirm-Step([string]$Question) {
  if ($Yes) { return $true }
  (Read-Host "$Question [y/N]") -match '^\s*y'
}

# Runs a program and stops the script when it fails; a non-zero exit is not an error in PowerShell 5.1.
function Invoke-Program([string]$File, [string[]]$Arguments) {
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$File failed (exit code $LASTEXITCODE)." }
}

function Get-FreeGb([string]$Folder) {
  try { [math]::Round((New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($Folder))).AvailableFreeSpace / 1GB, 1) } catch { $null }
}

function Get-Gpu {
  $smi = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
  if (Test-Path $smi) {
    try {
      $cards = & $smi '--query-gpu=name,memory.total' '--format=csv,noheader,nounits' | Where-Object { $_ -match '^(.+),\s*(\d+)\s*$' } | ForEach-Object {
        $null = $_ -match '^(.+),\s*(\d+)\s*$'
        [pscustomobject]@{ name = $Matches[1].Trim(); vramGb = [math]::Round([double]$Matches[2] / 1024, 1) }
      }
      $best = $cards | Sort-Object vramGb -Descending | Select-Object -First 1
      if ($best) { return $best }
    } catch { }
  }
  try {
    $cards = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' -ErrorAction SilentlyContinue |
      Where-Object { $_.DriverDesc -and $_.DriverDesc -notlike 'Microsoft *' } | ForEach-Object {
        $bytes = [double]$_.'HardwareInformation.qwMemorySize'
        $usable = $_.DriverDesc -match 'nvidia|geforce|radeon rx|radeon pro' -and $bytes -gt 0
        [pscustomobject]@{ name = $_.DriverDesc; vramGb = $(if ($usable) { [math]::Round($bytes / 1GB, 1) } else { $null }) }
      }
    return $cards | Sort-Object { if ($_.vramGb) { $_.vramGb } else { -1 } } -Descending | Select-Object -First 1
  } catch { return $null }
}

function Find-Ollama {
  $command = Get-Command ollama.exe -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  $usual = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
  if (Test-Path $usual) { return $usual }
}

function Test-Url([string]$Url) {
  try { $null = Invoke-RestMethod $Url -TimeoutSec 3; $true } catch { $false }
}

function Wait-Url([string]$Url, [int]$Seconds) {
  for ($i = 0; $i -lt $Seconds; $i++) { if (Test-Url $Url) { return $true }; Start-Sleep 1 }
  $false
}

$ollamaUrl = 'http://127.0.0.1:11434'
$speechPort = if ($env:BERIS_SPEECH_PORT) { $env:BERIS_SPEECH_PORT } else { '8771' }
$speechUrl = "http://127.0.0.1:$speechPort"
$modelFolder = if ($env:OLLAMA_MODELS) { $env:OLLAMA_MODELS } else { Join-Path $env:USERPROFILE '.ollama\models' }

$installed = @()
try { $installed += (Invoke-RestMethod "$ollamaUrl/api/tags" -TimeoutSec 3).models | ForEach-Object { $_.name } } catch { }
try { $installed += (Invoke-RestMethod "$speechUrl/v1/models" -TimeoutSec 3).data | ForEach-Object { $_.id } } catch { }

$system = Get-CimInstance Win32_ComputerSystem
$hardware = [pscustomobject]@{
  ramGb = [math]::Round($system.TotalPhysicalMemory / 1GB, 1)
  cpuCores = $system.NumberOfLogicalProcessors
  freeDiskGb = Get-FreeGb $modelFolder
  gpu = Get-Gpu
}
$advice = Get-Advice $hardware $installed

Write-Host "`nThis computer" -ForegroundColor Cyan
Write-Host "  Memory:        $($hardware.ramGb) GB"
Write-Host "  Processor:     $($hardware.cpuCores) threads"
Write-Host "  Free disk:     $(if ($null -ne $hardware.freeDiskGb) { "$($hardware.freeDiskGb) GB" } else { 'unknown' })"
$gpuText = if (-not $hardware.gpu) { 'none found' } elseif ($hardware.gpu.vramGb) { "$($hardware.gpu.name), $($hardware.gpu.vramGb) GB" } else { "$($hardware.gpu.name) (not counted on)" }
Write-Host "  Graphics card: $gpuText"
Write-Host "`nRecommended models" -ForegroundColor Cyan
$labels = @{ chat = 'Chat, tools and photos'; hear = 'Understanding voice'; speak = 'Reading aloud' }
foreach ($part in 'chat', 'hear', 'speak') {
  $tier = $advice[$part]
  $text = if (-not $tier) { 'none: not enough memory, processor or disk space' } elseif ($installed -contains $tier.id) { "$($tier.id) (already here)" } else { "$($tier.id), $($tier.sizeGb) GB to download" }
  Write-Host "  $($labels[$part]): $text"
}
if ($CheckOnly) { exit 0 }

if (-not ($advice.chat -or $advice.hear -or $advice.speak)) {
  Write-Host "`nNothing suits this computer. Beris keeps working with its built-in rules." -ForegroundColor Yellow
  exit 0
}

if ($advice.chat) {
  Write-Host "`n1. Ollama (runs the chat model)" -ForegroundColor Cyan
  $ollama = Find-Ollama
  if (-not $ollama) {
    if (-not (Confirm-Step 'Ollama is not installed. Install it from ollama.com?')) { Write-Host 'Stopped.'; exit 1 }
    Invoke-Program 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '$ErrorActionPreference = "Stop"; irm https://ollama.com/install.ps1 | iex')
    $ollama = Find-Ollama
    if (-not $ollama) { throw 'Ollama was not found after the installation. Install it from https://ollama.com/download and run this again.' }
  }
  if (-not (Test-Url "$ollamaUrl/api/version")) {
    Start-Process $ollama -ArgumentList 'serve' -WindowStyle Hidden
    if (-not (Wait-Url "$ollamaUrl/api/version" 60)) { throw 'Ollama is installed but does not answer. Start it from the Start menu and run this again.' }
  }
  Write-Host '  Ready.'

  if (-not $SkipModels) {
    $id = $advice.chat.id
    if ($installed -notcontains $id -and -not (Confirm-Step "Download $id ($($advice.chat.sizeGb) GB)?")) {
      Write-Host '  Skipped; you can download it later from Beris Settings.'
    } else {
      if ($installed -notcontains $id) { Invoke-Program $ollama @('pull', $id) }
      # Ollama cuts long texts short by default; this copy shares the same files and holds more.
      $body = @{ model = "beris-$id"; from = $id; parameters = @{ num_ctx = $tiers.contextTokens }; stream = $false } | ConvertTo-Json
      $null = Invoke-RestMethod "$ollamaUrl/api/create" -Method Post -ContentType 'application/json' -Body $body
      Write-Host "  $id is ready."
    }
  }
}

if ($advice.hear -or $advice.speak) {
  Write-Host "`n2. Voice (the Beris speech server)" -ForegroundColor Cyan
  $home_ = Join-Path $env:LOCALAPPDATA 'BerisAI'
  $python = Join-Path $home_ 'python\Scripts\pythonw.exe'
  if (-not (Test-Url "$speechUrl/api/version")) {
    if (-not (Confirm-Step 'Set up the speech server (Python and two libraries, a few hundred MB) and start it with Windows?')) {
      Write-Host '  Skipped; Beris will not hear or speak.'
      exit 0
    }
    $null = New-Item -ItemType Directory -Force $home_
    $uv = (Get-Command uv.exe -ErrorAction SilentlyContinue).Source
    if (-not $uv) { $uv = Join-Path $env:USERPROFILE '.local\bin\uv.exe' }
    if (-not (Test-Path $uv)) {
      Invoke-Program 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '$ErrorActionPreference = "Stop"; irm https://astral.sh/uv/install.ps1 | iex')
      if (-not (Test-Path $uv)) { throw 'uv was not found after the installation. See https://docs.astral.sh/uv and run this again.' }
    }
    if (-not (Test-Path $python)) { Invoke-Program $uv @('venv', '--python', '3.12', (Join-Path $home_ 'python')) }
    Invoke-Program $uv @('pip', 'install', '--python', (Join-Path $home_ 'python\Scripts\python.exe'), 'faster-whisper==1.2.1', 'piper-tts==1.9.3')
    Copy-Item (Join-Path $PSScriptRoot 'beris_speech_server.py'), (Join-Path $PSScriptRoot 'model-tiers.json') $home_ -Force
    $arguments = "`"$(Join-Path $home_ 'beris_speech_server.py')`" --port $speechPort"
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Beris Speech.lnk'))
    $shortcut.TargetPath = $python
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = $home_
    $shortcut.Save()
    Start-Process $python -ArgumentList $arguments -WorkingDirectory $home_
    if (-not (Wait-Url "$speechUrl/api/version" 30)) { throw 'The speech server did not start.' }
  }
  Write-Host '  Ready.'
  if (-not $SkipModels) {
    foreach ($tier in @($advice.hear, $advice.speak) | Where-Object { $_ -and $installed -notcontains $_.id }) {
      if (-not (Confirm-Step "Download $($tier.id) ($($tier.sizeGb) GB, licence $($tier.license))?")) { continue }
      Write-Host "  Downloading $($tier.id)..."
      $answer = Invoke-WebRequest "$speechUrl/api/pull" -Method Post -ContentType 'application/json' -Body (@{ model = $tier.id } | ConvertTo-Json) -UseBasicParsing -TimeoutSec 7200
      $text = if ($answer.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($answer.Content) } else { $answer.Content }
      if ($text -notmatch '"success"') { throw "The download of $($tier.id) did not finish. Run this again; it continues where it stopped." }
    }
  }
}

Write-Host "`nDone. In Beris open Settings, the AI card, and press Look again." -ForegroundColor Green
