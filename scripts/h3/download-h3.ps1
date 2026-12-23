# CineForge H3 model downloader (resumable, hf-mirror)
# Target: Comfy Desktop shared model directory.
$ErrorActionPreference = 'Continue'

$RepoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$ModelsRoot = if ($env:COMFY_MODELS_DIR) { $env:COMFY_MODELS_DIR } else { Join-Path $RepoRoot 'runtime\comfyui\models' }
# 2026-12-16: hf-mirror 实测 0.1MB/s 且挂死；ModelScope CDN 约 8MB/s，优先使用。
$BaseUrls   = @(
  'https://modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master',
  'https://hf-mirror.com/Comfy-Org/MiniMax-H3/resolve/main'
)
$LogDir     = Join-Path $RepoRoot 'runtime\logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'download.log'

function Write-Log($msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $Log -Value $line -Encoding UTF8
  Write-Host $line
}

# path (relative to models root), minimum expected size in GiB
$Files = @(
  @{ Rel = 'diffusion_models/minimax_h3_fl2va_pruned_w6a8.safetensors'; MinGiB = 14.0 },
  @{ Rel = 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'; MinGiB = 13.5 },
  @{ Rel = 'diffusion_models/minimax_h3_ref2va_pruned_w6a8.safetensors'; MinGiB = 14.0 }
)

Write-Log "=== H3 download start ==="
foreach ($f in $Files) {
  $dest = Join-Path $ModelsRoot ($f.Rel -replace '/', '\')
  $dir  = Split-Path $dest -Parent
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $url  = "$BaseUrl/$($f.Rel)"
  $minBytes = [int64]($f.MinGiB * 1024 * 1024 * 1024)

  for ($attempt = 1; $attempt -le 30; $attempt++) {
    $cur = 0
    if (Test-Path $dest) { $cur = (Get-Item $dest).Length }
    $baseUrl = $BaseUrls[(($attempt - 1) % $BaseUrls.Count)]
    $url  = "$baseUrl/$($f.Rel)"
    Write-Log "DOWNLOAD $($f.Rel) attempt=$attempt mirror=$baseUrl existing=$([math]::Round($cur/1GB,2))GiB"

    # -C - resume; --fail on HTTP errors; retry transient network errors
    & curl.exe -L --fail --silent --show-error `
      --retry 3 --retry-delay 5 --retry-all-errors `
      --connect-timeout 30 --speed-time 60 --speed-limit 512000 `
      -C - -o "$dest" "$url" 2>&1 | ForEach-Object { Add-Content -Path $Log -Value "  curl: $_" -Encoding UTF8 }

    $code = $LASTEXITCODE
    $sz = 0
    if (Test-Path $dest) { $sz = (Get-Item $dest).Length }
    Write-Log "curl exit=$code size=$([math]::Round($sz/1GB,2))GiB"

    if ($code -eq 0 -and $sz -ge $minBytes) {
      Write-Log "DONE $($f.Rel)"
      break
    }
    if ($attempt -eq 30) {
      Write-Log "FAILED $($f.Rel) after 30 attempts (exit=$code, size=$sz)"
      exit 1
    }
    Start-Sleep -Seconds 8
  }
}
Write-Log "=== ALL H3 DOWNLOADS COMPLETE ==="
