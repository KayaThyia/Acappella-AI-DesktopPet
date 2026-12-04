# One-click DeepSeek Harness (DSH) plugin installer for dsh-desktop-pet
param(
  [string]$ProfileDir = (Join-Path $env:USERPROFILE '.dsh\profiles\desktop')
)
$ErrorActionPreference = 'Stop'
$appDir = Split-Path -Parent $PSScriptRoot
$pluginSrc = Join-Path $appDir 'plugins\dsh-desktop-pet'
$pkgFile = Join-Path $ProfileDir 'package.json'
$nmDir = Join-Path $ProfileDir 'node_modules'
$linkDest = Join-Path $nmDir 'dsh-desktop-pet'

if (-not (Test-Path $pkgFile)) {
  throw "未找到 DSH 配置文件：$pkgFile（请先安装并启动一次 DeepSeek Harness，或通过 -ProfileDir 指定目录）"
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $pkgFile "$pkgFile.bak-$stamp" -Force

if (-not (Test-Path $nmDir)) { New-Item -ItemType Directory -Path $nmDir | Out-Null }
if (Test-Path $linkDest) {
  cmd /c rmdir "$linkDest" 2>$null | Out-Null
  if (Test-Path $linkDest) { Remove-Item $linkDest -Recurse -Force }
}
New-Item -ItemType Junction -Path $linkDest -Target $pluginSrc | Out-Null

$json = Get-Content $pkgFile -Raw -Encoding UTF8 | ConvertFrom-Json
$linkSpec = 'link:' + ($pluginSrc -replace '\\', '/')
if (-not $json.dependencies) { $json | Add-Member -NotePropertyName dependencies -NotePropertyValue ([PSCustomObject]@{}) }
$json.dependencies | Add-Member -NotePropertyName 'dsh-desktop-pet' -NotePropertyValue $linkSpec -Force

if (-not $json.dsh) { $json | Add-Member -NotePropertyName dsh -NotePropertyValue ([PSCustomObject]@{}) }
if (-not $json.dsh.profile) { $json.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([PSCustomObject]@{}) }
$bundles = @($json.dsh.profile.bundles)
if ($bundles -notcontains 'dsh-desktop-pet') {
  $bundles += 'dsh-desktop-pet'
  $json.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue $bundles -Force
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($pkgFile, ($json | ConvertTo-Json -Depth 12) + "`n", $utf8NoBom)

Write-Output "安装完成！"
Write-Output "  插件软链：$linkDest -> $pluginSrc"
Write-Output "  已注册到：$pkgFile（原文件已备份为 .bak-$stamp）"
Write-Output "请彻底退出并重启 DeepSeek Harness，再启动 DeepSeek 桌宠即可自动握手。"
