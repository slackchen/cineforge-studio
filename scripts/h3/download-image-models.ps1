# CineForge local image-model downloader
# Qwen-Image 2.1 INT8 ConvRot + Qwen3-VL 8B encoder + correct 2.1 VAE.
# ModelScope first (fast in CN), hf-mirror fallback. Exact byte verification.
$ErrorActionPreference = 'Continue'

$RepoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$ModelsRoot = if ($env:COMFY_MODELS_DIR) { $env:COMFY_MODELS_DIR } else { Join-Path $RepoRoot 'runtime\comfyui\models' }
$LogDir     = Join-Path $RepoRoot 'runtime\logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'image-download.log'

$BaseUrls = @(
  'https://modelscope.cn/models/Comfy-Org/Qwen-Image-2.1/resolve/master',
  'https://hf-mirror.com/Comfy-Org/Qwen-Image-2.1/resolve/main'
)

# Exact sizes verified against ModelScope HEAD on 2026-12-16.
$Files = @(
  @{ Rel = 'diffusion_models/qwen_image_2.1_int8_convrot.safetensors'; Bytes = 7256783064 },
  @{ Rel = 'text_encoders/qwen3vl_8b_int8_convrot.safetensors';       Bytes = 9350798360 },
  @{ Rel = 'vae/qwen_image_2.1_vae_bf16.safetensors';                  Bytes = 675509688 }
)

function Write-Log($msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $Log -Value $line -Encoding UTF8
  Write-Host $line
}

Write-Log '=== Qwen-Image 2.1 download start ==='
foreach ($f in $Files) {
  $dest = Join-Path $ModelsRoot ($f.Rel -replace '/', '\')
  New-Item -ItemType Directory -Force -Path (Split-Path $dest -Parent) | Out-Null

  if ((Test-Path $dest) -and (Get-Item $dest).Length -eq $f.Bytes) {
    Write-Log "SKIP complete $($f.Rel)"
    continue
  }

  for ($attempt = 1; $attempt -le 30; $attempt++) {
    $base = $BaseUrls[(($attempt - 1) % $BaseUrls.Count)]
    $url = "$base/$($f.Rel)"
    $cur = 0
    if (Test-Path $dest) { $cur = (Get-Item $dest).Length }
    Write-Log "DOWNLOAD $($f.Rel) attempt=$attempt existing=$([math]::Round($cur/1GB,2))GiB mirror=$base"

    & curl.exe -L --fail --show-error `
      --retry 3 --retry-delay 5 --retry-all-errors `
      --connect-timeout 30 --speed-time 60 --speed-limit 512000 `
      -C - -o "$dest" "$url" 2>&1 |
      ForEach-Object { Add-Content -Path $Log -Value "  curl: $_" -Encoding UTF8 }

    $code = $LASTEXITCODE
    $sz = 0
    if (Test-Path $dest) { $sz = (Get-Item $dest).Length }
    Write-Log "curl exit=$code size=$sz/$($f.Bytes)"

    if ($code -eq 0 -and $sz -eq $f.Bytes) {
      Write-Log "DONE $($f.Rel)"
      break
    }
    if ($sz -gt $f.Bytes) {
      Write-Log "SIZE MISMATCH $($f.Rel): $sz > $($f.Bytes); deleting and restarting"
      Remove-Item $dest -Force
    }
    if ($attempt -eq 30) {
      Write-Log "FAILED $($f.Rel) after 30 attempts"
      exit 1
    }
    Start-Sleep -Seconds 8
  }
}
Write-Log '=== Qwen-Image 2.1 ALL DOWNLOADS COMPLETE ==='
