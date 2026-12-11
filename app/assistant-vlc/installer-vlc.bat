@echo off
rem ===== Assistant VLC pour Planétarium M80 =====
rem Double-clic : installe l'assistant (aucun droit administrateur requis).
rem Pour le retirer :  installer-vlc.bat desinstaller
chcp 65001 >nul
set "ARG=%~1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText('%~f0',[Text.Encoding]::UTF8); iex $t.Substring($t.IndexOf('::PS'+'::')+6)"
echo.
pause
exit /b
::PS::
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'PlanetariumM80'
$cle = 'HKCU:\Software\Classes\m80vlc'

if ($env:ARG -eq 'desinstaller') {
  Remove-Item $cle -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host 'Assistant VLC désinstallé.'
  return
}

New-Item -ItemType Directory -Force -Path $dir | Out-Null

$script = @'
# Assistant VLC — Planétarium M80
# Appelé par le navigateur via des liens m80vlc://play?file=...  |  m80vlc://stop  |  m80vlc://test
# Ne lit que le fichier vidéo demandé (jamais modifié) et ne lance que VLC.
param([string]$url)
$dir = Join-Path $env:LOCALAPPDATA 'PlanetariumM80'
$pidFile = Join-Path $dir 'vlc.pid'
$extensions = '.mp4', '.m4v', '.mov', '.mkv', '.avi', '.webm'

function Arreter {
  if (Test-Path $pidFile) {
    $p = 0
    [void][int]::TryParse(((Get-Content $pidFile -Raw) + '').Trim(), [ref]$p)
    if ($p -gt 0) {
      Get-Process -Id $p -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'vlc*' } | Stop-Process -Force -ErrorAction SilentlyContinue
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  }
}

function TrouverVlc($choisi) {
  if ($choisi -and (Test-Path -LiteralPath $choisi -PathType Leaf) -and ([IO.Path]::GetFileName($choisi) -ieq 'vlc.exe')) { return $choisi }
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if ($base) { $c = Join-Path $base 'VideoLAN\VLC\vlc.exe'; if (Test-Path -LiteralPath $c) { return $c } }
  }
  return $null
}

try { $u = [Uri]$url } catch { exit 1 }
$q = @{}
foreach ($part in $u.Query.TrimStart('?').Split('&')) {
  if ($part) { $kv = $part.Split('=', 2); if ($kv.Count -eq 2) { $q[$kv[0]] = [Uri]::UnescapeDataString($kv[1]) } }
}

function Message($texte) { [void](New-Object -ComObject WScript.Shell).Popup($texte, 6, 'Planétarium M80', 64) }

switch ($u.Host) {
  'stop' { Arreter }
  'test' {
    $v = TrouverVlc $q['vlc']
    if ($v) { Message "Assistant VLC opérationnel.`nVLC trouvé : $v" } else { Message "Assistant installé, mais VLC est introuvable.`nIndiquez son chemin dans les Réglages." }
  }
  'play' {
    $file = $q['file']
    if (-not $file -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { Message "Vidéo introuvable :`n$file"; exit 1 }
    if ($extensions -notcontains ([IO.Path]::GetExtension($file).ToLower())) { exit 1 }
    $vlc = TrouverVlc $q['vlc']
    if (-not $vlc) { Message 'VLC est introuvable. Installez-le ou indiquez son chemin dans les Réglages.'; exit 1 }
    Arreter
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $arguments = @('--no-one-instance', '--fullscreen', '--no-video-title-show', '--no-qt-fs-controller', '--play-and-exit', ('"' + $file + '"'))
    $proc = Start-Process -FilePath $vlc -ArgumentList $arguments -PassThru
    Set-Content -Path $pidFile -Value $proc.Id
  }
}
'@
Set-Content -Path (Join-Path $dir 'lancer-vlc.ps1') -Value $script -Encoding UTF8

New-Item -Path $cle -Force | Out-Null
Set-ItemProperty -Path $cle -Name '(default)' -Value 'URL:Planetarium M80 VLC'
New-ItemProperty -Path $cle -Name 'URL Protocol' -Value '' -Force | Out-Null
New-Item -Path "$cle\shell\open\command" -Force | Out-Null
$commande = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + (Join-Path $dir 'lancer-vlc.ps1') + '" "%1"'
Set-ItemProperty -Path "$cle\shell\open\command" -Name '(default)' -Value $commande

Write-Host ''
Write-Host 'Assistant VLC installé.'
Write-Host "Dossier : $dir"
Write-Host 'Dans Planétarium M80 : Réglages > Lecteur vidéo > VLC, puis « Tester l''assistant ».'
