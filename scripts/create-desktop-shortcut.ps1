# Create a clean zero-console Desktop shortcut for Acappella AI DesktopPet
$ErrorActionPreference = 'Stop'
$appDir = Split-Path -Parent $PSScriptRoot
$vbsPath = Join-Path $PSScriptRoot 'launch-pet.vbs'
$desktop = [Environment]::GetFolderPath('Desktop')
$oldLnk = Join-Path $desktop 'DeepSeek 桌宠.lnk'
if (Test-Path $oldLnk) { Remove-Item $oldLnk -Force -ErrorAction SilentlyContinue }
$lnkPath = Join-Path $desktop '阿卡贝拉.lnk'

$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnkPath)
$sc.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$sc.Arguments = "`"$vbsPath`""
$sc.WorkingDirectory = $appDir
$sc.Description = '阿卡贝拉 (Acappella) · 3D AI 桌面伙伴'
$iconIco = Join-Path $appDir 'public\app-icon.ico'
if (Test-Path $iconIco) {
  $sc.IconLocation = "$iconIco,0"
} else {
  $sc.IconLocation = (Join-Path $appDir 'node_modules\electron\dist\electron.exe') + ',0'
}
$sc.Save()
Write-Output "已创建桌面快捷方式：$lnkPath"
