# Build a privacy-scrubbed clean open-source distribution folder (strips all personal API keys, logs, usage & runtime configs)
$ErrorActionPreference = 'Stop'
$appDir = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $appDir 'release\Acappella-AI-DesktopPet'
$zipPath = Join-Path $appDir 'release\Acappella-AI-DesktopPet-clean.zip'

if (Test-Path $outDir) { Remove-Item $outDir -Recurse -Force }
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

# Copy clean project sources & assets only (never node_modules, audit, .local, release, or personal runtime files)
$includeTop = @('electron', 'src', 'public', 'characters', 'motions', 'plugins', 'ref_portrait_lens', 'scripts', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts', '.gitignore', 'README.md', 'LICENSE')
foreach ($item in $includeTop) {
  $src = Join-Path $appDir $item
  if (Test-Path $src) {
    Copy-Item $src -Destination (Join-Path $outDir $item) -Recurse -Force
  }
}

# Scrub any personal runtime data, python bytecode cache, or accidental secrets
Get-ChildItem $outDir -Recurse -Directory -Filter '__pycache__' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
$scrubPatterns = @(
  'plugins\dsh-desktop-pet\runtime-config.json',
  'plugins\dsh-desktop-pet\usage.json',
  'plugins\dsh-desktop-pet\knowledge-base.json',
  'plugins\dsh-desktop-pet\.status.json',
  'settings.json',
  '.env'
)
foreach ($rel in $scrubPatterns) {
  $p = Join-Path $outDir $rel
  if (Test-Path $p) { Remove-Item $p -Force }
}

# Privacy scan: verify no real API keys (ignoring xxxx placeholders) or personal user paths exist in staged text files
$textExts = @('.ts', '.js', '.cjs', '.mjs', '.json', '.yml', '.yaml', '.html', '.css', '.md', '.ps1', '.vbs', '.py')
$hits = @()
Get-ChildItem $outDir -Recurse -File | Where-Object { $textExts -contains $_.Extension.ToLower() } | ForEach-Object {
  $content = Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue
  $cleanDummy = $content -replace 'sk-x{8,}|AIzaSyx{8,}', ''
  if ($cleanDummy -match 'sk-[A-Za-z0-9_-]{20,}|gho_[A-Za-z0-9]{20,}|AIzaSy[A-Za-z0-9_-]{20,}|C:\\Users\\[^\\$\s"`'']+') {
    $hits += $_.FullName
  }
}
if ($hits.Count -gt 0) {
  throw ("隐私扫描拦截！以下文件疑似包含个人密钥或本机绝对路径，已中止打包：`n" + ($hits -join "`n"))
}

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path "$outDir\*" -DestinationPath $zipPath -CompressionLevel Optimal
Write-Output "隐私扫描通过（0 密钥 / 0 个人路径）！"
Write-Output "纯净开源包已生成：$zipPath"
