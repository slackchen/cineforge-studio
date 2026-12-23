# CineForge H3 ComfyUI setup for RTX 50-series (Blackwell, sm_120)
# Installs ComfyUI + PyTorch cu128 into runtime/comfyui without touching C: caches.
$ErrorActionPreference = 'Stop'

$Root       = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path 'runtime'
$ComfyDir   = Join-Path $Root 'comfyui'
$VenvPy     = Join-Path $ComfyDir 'venv\Scripts\python.exe'
$SharedBase = $env:COMFY_SHARED_DIR
$LogDir     = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $LogDir, (Join-Path $Root 'tmp') | Out-Null

$env:UV_CACHE_DIR            = Join-Path $Root 'uv-cache'
$env:UV_PYTHON_INSTALL_DIR   = Join-Path $Root 'uv-python'
$env:TEMP                    = Join-Path $Root 'tmp'
$env:TMP                     = Join-Path $Root 'tmp'
$env:HF_ENDPOINT             = 'https://hf-mirror.com'
# Do not inherit machine-specific Aliyun/Huawei mirror config (lagging packages / CPU torch).
Remove-Item Env:UV_DEFAULT_INDEX,Env:PIP_INDEX_URL,Env:PIP_CONFIG_FILE,Env:PIP_CACHE_DIR -ErrorAction SilentlyContinue
$env:UV_SYSTEM_CERTS = '1'

$Uv = 'uv'
$localUv = Join-Path $Root 'bin\uv.exe'
if (Test-Path $localUv) { $Uv = $localUv }

function Log($m) { $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m; Add-Content (Join-Path $LogDir 'setup.log') $line; Write-Host $line }

Log "=== setup start, root=$Root ==="

if (-not (Test-Path (Join-Path $ComfyDir '.git'))) {
  Log "cloning ComfyUI..."
  & git clone --depth 1 https://github.com/comfyanonymous/ComfyUI.git $ComfyDir 2>&1 | ForEach-Object { Log "git: $_" }
} else {
  Log "ComfyUI repo exists, pulling..."
  Push-Location $ComfyDir
  & git pull --ff-only 2>&1 | ForEach-Object { Log "git: $_" }
  Pop-Location
}

Log "installing python 3.12 + venv..."
& $Uv python install 3.12 2>&1 | ForEach-Object { Log "uv: $_" }
if (-not (Test-Path $VenvPy)) {
  & $Uv venv --python 3.12 (Join-Path $ComfyDir 'venv') 2>&1 | ForEach-Object { Log "uv: $_" }
}

Log "installing PyTorch 2.9.1 cu128 (Blackwell sm_120)..."
& $Uv pip install --system-certs `
  --allow-insecure-host download.pytorch.org `
  --allow-insecure-host download-r2.pytorch.org `
  --python $VenvPy `
  --index-url https://download.pytorch.org/whl/cu128 `
  "torch==2.9.1" "torchvision==0.24.1" "torchaudio==2.9.1" 2>&1 | ForEach-Object { Log "torch: $_" }
if ($LASTEXITCODE -ne 0) { Log "TORCH INSTALL FAILED ($LASTEXITCODE)"; exit 1 }

Log "installing ComfyUI requirements from official PyPI..."
& $Uv pip install --system-certs `
  --allow-insecure-host pypi.org `
  --allow-insecure-host files.pythonhosted.org `
  --python $VenvPy `
  --index-url https://pypi.org/simple `
  -r (Join-Path $ComfyDir 'requirements.txt') 2>&1 | ForEach-Object { Log "req: $_" }
if ($LASTEXITCODE -ne 0) { Log "REQUIREMENTS INSTALL FAILED ($LASTEXITCODE)"; exit 1 }

if ($SharedBase) {
  $Yaml = @"
comfy_desktop_shared:
    base_path: $SharedBase/
    checkpoints: models/checkpoints/
    configs: models/configs/
    loras: models/loras/
    embeddings: models/embeddings/
    diffusion_models: models/diffusion_models/
    text_encoders: models/text_encoders/
    vae: models/vae/
    vae_approx: models/vae_approx/
    controlnet: models/controlnet/
    clip_vision: models/clip_vision/
    style_models: models/style_models/
    upscale_models: models/upscale_models/
    latent_upscale_models: models/latent_upscale_models/
    frame_interpolation: models/frame_interpolation/
    audio_encoders: models/audio_encoders/
"@
  Set-Content -Path (Join-Path $ComfyDir 'extra_model_paths.yaml') -Value $Yaml -Encoding UTF8
}

Log "verifying torch..."
& $VenvPy -c "import torch; print('torch', torch.__version__, 'cuda', torch.version.cuda, torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')" 2>&1 | ForEach-Object { Log "verify: $_" }

New-Item -ItemType File -Force -Path (Join-Path $Root 'SETUP_DONE.flag') | Out-Null
Log "=== SETUP COMPLETE ==="
