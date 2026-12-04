# Convert any square icon image (JPG/PNG) into a clean transparent rounded-squircle public/app-icon.png + multi-size Windows public/app-icon.ico
param(
  [Parameter(Mandatory = $true)][string]$SourceImage
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$appDir = Split-Path -Parent $PSScriptRoot
$pubDir = Join-Path $appDir 'public'
if (-not (Test-Path $pubDir)) { New-Item -ItemType Directory -Path $pubDir -Force | Out-Null }

$src = [System.Drawing.Bitmap]::new($SourceImage)

# 1. Auto-detect tight bounding box of the non-white squircle icon
$minX = $src.Width; $minY = $src.Height; $maxX = 0; $maxY = 0
for ($y = 0; $y -lt $src.Height; $y += 2) {
  for ($x = 0; $x -lt $src.Width; $x += 2) {
    $c = $src.GetPixel($x, $y)
    if ($c.A -gt 20 -and ($c.R -lt 246 -or $c.G -lt 246 -or $c.B -lt 246)) {
      if ($x -lt $minX) { $minX = $x }
      if ($x -gt $maxX) { $maxX = $x }
      if ($y -lt $minY) { $minY = $y }
      if ($y -gt $maxY) { $maxY = $y }
    }
  }
}
if ($maxX -le $minX -or $maxY -le $minY) {
  $minX = 0; $minY = 0; $maxX = $src.Width - 1; $maxY = $src.Height - 1
}
$side = [Math]::Max($maxX - $minX + 1, $maxY - $minY + 1)
$cx = [int](($minX + $maxX) / 2)
$cy = [int](($minY + $maxY) / 2)
$cropX = [Math]::Max(0, [int]($cx - $side / 2))
$cropY = [Math]::Max(0, [int]($cy - $side / 2))
$cropW = [Math]::Min($src.Width - $cropX, $side)
$cropH = [Math]::Min($src.Height - $cropY, $side)

function New-RoundedIconBitmap([System.Drawing.Bitmap]$img, [int]$outSize) {
  $bmp = New-Object System.Drawing.Bitmap $outSize, $outSize, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  # Clean rounded-squircle clip path (~22% corner radius)
  $r = [float]($outSize * 0.225)
  $d = $r * 2
  $pad = [float]($outSize * 0.015)
  $w = [float]$outSize - $pad * 2
  $h = [float]$outSize - $pad * 2
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc($pad, $pad, $d, $d, 180, 90)
  $path.AddArc($pad + $w - $d, $pad, $d, $d, 270, 90)
  $path.AddArc($pad + $w - $d, $pad + $h - $d, $d, $d, 0, 90)
  $path.AddArc($pad, $pad + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  $g.SetClip($path)

  $srcRect = New-Object System.Drawing.Rectangle $cropX, $cropY, $cropW, $cropH
  $dstRect = New-Object System.Drawing.Rectangle ([int]$pad), ([int]$pad), ([int]$w), ([int]$h)
  $g.DrawImage($img, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
  $path.Dispose()
  $g.Dispose()
  return $bmp
}

# Save crisp 512x512 transparent PNG for app window, tray & README
$png512 = New-RoundedIconBitmap $src 512
$pngPath = Join-Path $pubDir 'app-icon.png'
$png512.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
$png512.Dispose()

# Build true multi-size Windows .ico (16, 32, 48, 64, 128, 256 PNG-compressed frames)
$sizes = @(16, 32, 48, 64, 128, 256)
$frames = @()
foreach ($sz in $sizes) {
  $b = New-RoundedIconBitmap $src $sz
  $ms = New-Object System.IO.MemoryStream
  $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $frames += ,([PSCustomObject]@{ Size = $sz; Bytes = $ms.ToArray() })
  $ms.Dispose()
  $b.Dispose()
}
$src.Dispose()

$icoPath = Join-Path $pubDir 'app-icon.ico'
$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter $fs
# ICONDIR header: reserved=0, type=1 (ICO), count=N
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$frames.Count)
$offset = 6 + 16 * $frames.Count
foreach ($f in $frames) {
  $dim = if ($f.Size -ge 256) { [byte]0 } else { [byte]$f.Size }
  $bw.Write($dim)
  $bw.Write($dim)
  $bw.Write([byte]0)
  $bw.Write([byte]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]32)
  $bw.Write([uint32]$f.Bytes.Length)
  $bw.Write([uint32]$offset)
  $offset += $f.Bytes.Length
}
foreach ($f in $frames) {
  $bw.Write($f.Bytes)
}
$bw.Flush()
$bw.Dispose()
$fs.Dispose()

Write-Output "已生成透明 PNG：$pngPath"
Write-Output "已生成多尺寸 ICO：$icoPath（16/32/48/64/128/256px）"
