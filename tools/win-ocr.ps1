param([Parameter(Mandatory=$true)][string]$Dir)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime] | Out-Null

$engine = $null
try {
  $lang = New-Object Windows.Globalization.Language("zh-Hans-CN")
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
} catch { }
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $engine) { Write-Error "这台电脑没有可用的 Windows OCR 语言包"; exit 2 }

$pages = @()
$files = Get-ChildItem -LiteralPath $Dir -Filter "page-*.png" | Sort-Object Name
foreach ($file in $files) {
  $index = 0
  if ($file.BaseName -match 'page-(\d+)') { $index = [int]$Matches[1] }
  $storage = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($storage.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @()
  foreach ($line in $result.Lines) {
    $left = 0.0; $top = 0.0; $right = 0.0; $bottom = 0.0; $first = $true
    foreach ($word in $line.Words) {
      $rect = $word.BoundingRect
      if ($first) { $left = $rect.X; $top = $rect.Y; $right = $rect.X + $rect.Width; $bottom = $rect.Y + $rect.Height; $first = $false }
      else {
        if ($rect.X -lt $left) { $left = $rect.X }
        if ($rect.Y -lt $top) { $top = $rect.Y }
        if (($rect.X + $rect.Width) -gt $right) { $right = $rect.X + $rect.Width }
        if (($rect.Y + $rect.Height) -gt $bottom) { $bottom = $rect.Y + $rect.Height }
      }
    }
    $lines += [pscustomobject]@{
      text = $line.Text
      left = [math]::Round($left, 1)
      top = [math]::Round($top, 1)
      width = [math]::Round($right - $left, 1)
      height = [math]::Round($bottom - $top, 1)
    }
  }
  $pages += [pscustomobject]@{
    page = $index
    width = $decoder.PixelWidth
    height = $decoder.PixelHeight
    lines = @($lines)
  }
  $stream.Dispose()
}
$json = ConvertTo-Json -InputObject @($pages) -Depth 6 -Compress
[Console]::Out.Write($json)