# Draws the app icon: a near-black rounded square with a lowercase "k" and the square dot of the
# kodawa. wordmark, saved as build/icon.png (512 px) and a multi-size build/icon.ico.
Add-Type -AssemblyName System.Drawing
$dir = $PSScriptRoot

function New-IconBitmap([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.TextRenderingHint = 'AntiAliasGridFit'
    $g.Clear([System.Drawing.Color]::Transparent)
    $r = [int]($size * 0.22)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $r, $r, 180, 90); $path.AddArc($size - $r - 1, 0, $r, $r, 270, 90)
    $path.AddArc($size - $r - 1, $size - $r - 1, $r, $r, 0, 90); $path.AddArc(0, $size - $r - 1, $r, $r, 90, 90)
    $path.CloseFigure()
    $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 18, 18, 17))), $path)
    $fg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 236, 235, 230))
    $font = New-Object System.Drawing.Font('Segoe UI Semibold', [single]($size * 0.62), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    $fmt = New-Object System.Drawing.StringFormat
    $fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
    $g.DrawString('k', $font, $fg, (New-Object System.Drawing.RectangleF ([single]($size * -0.06)), ([single]($size * -0.05)), $size, $size), $fmt)
    $dot = [int]($size * 0.11)
    $g.FillRectangle($fg, [int]($size * 0.63), [int]($size * 0.664) - $dot, $dot, $dot)
    $g.Dispose()
    return $bmp
}

$big = New-IconBitmap 512
$big.Save((Join-Path $dir 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)

# ICO with PNG-compressed entries at the sizes Windows uses.
$sizes = 256, 128, 64, 48, 32, 16
$pngs = foreach ($s in $sizes) {
    $b = New-IconBitmap $s
    $ms = New-Object System.IO.MemoryStream
    $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose()
    , $ms.ToArray()
}
$fs = [System.IO.File]::Create((Join-Path $dir 'icon.ico'))
$w = New-Object System.IO.BinaryWriter $fs
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s = $sizes[$i]; $len = $pngs[$i].Length
    $w.Write([Byte]($(if ($s -ge 256) { 0 } else { $s }))); $w.Write([Byte]($(if ($s -ge 256) { 0 } else { $s })))
    $w.Write([Byte]0); $w.Write([Byte]0); $w.Write([UInt16]1); $w.Write([UInt16]32)
    $w.Write([UInt32]$len); $w.Write([UInt32]$offset)
    $offset += $len
}
foreach ($p in $pngs) { $w.Write($p) }
$w.Close()
"icon.png and icon.ico written"
