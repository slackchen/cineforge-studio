# CineForge Studio · 影铸工坊

面向零影视基础创作者与专业团队的 **Windows 本地开源 AI 短剧 / 影视全流程工作流桌面软件**（支持 `9:16` 竖屏商业短剧与 `16:9` 横屏影视双栖）。

新工作流以 **ComfyUI + MiniMax H3（原生声画视频） + Qwen-Image 2.1（角色/场景/关键帧锁脸） + Sherpa-ONNX SenseVoice（本地离线字幕对齐）** 为核心，开箱支持**一键自动下载并部署**框架与模型到默认 `runtime/` 目录，无需再手动配置旧版 FLUX / Wan 模型。

---

## 核心特性

1. **五站式导演工作流**
   - **1 灵感立项室**：内置商业题材模板与「黄金 3 秒钩子 / 反转 / 卡点悬念」实时节奏体检。
   - **2 视觉圣经与定妆**：基于 **Qwen-Image 2.1** 锁定角色肖像、三视图、服饰与场景空镜板，支持多参考一致性与图片位置快速打开。
   - **3 智能导演分镜台**：支持镜内多子机位 `[Shot N]`、180° 轴线/空间备注、无损多版本 Take 切换、视频状态下查看关键帧画廊，以及逐张/批量 AI 重绘子关键帧。
   - **4 声画剪辑与调色室**：影院级监视器 + H3 **连贯转场（首末帧桥接）** + 氛围音乐分段与自动闪避 + **本地 SenseVoice 离线字幕时间戳对齐** + 一键导出 **1080P MP4 + SRT + ASS + FCPXML**。
   - **5 本地引擎指挥中心**：内置 **MiniMax H3 + Qwen-Image 2.1 一键环境部署**卡片（支持断点续传、国内 ModelScope 加速源与 HuggingFace 官方源切换）、16GB 显存自动接力调度。
2. **极简依赖与本地开源生态**
   - 前端仅 3 个运行时依赖（`react`、`react-dom`、`lucide-react`），Electron 主进程 **0 第三方运行时依赖**。
   - 图像与设定：**Qwen-Image 2.1 INT8 ConvRot** + `Qwen3-VL 8B` + `qwen_image_2.1_vae_bf16`。
   - 原生声画视频：**MiniMax H3 FL2VA W6A8** + `Qwen3-VL 32B` + 视频/音频 VAE + 8 步 Turbo LoRA（可选 **H3 Ref2VA** 多参考主模型）。
   - 字幕对齐：**Sherpa-ONNX + SenseVoice-Small int8**（完全离线，无需云端 API）。
   - 氛围配乐（可选）：**Stable Audio 3 Medium**。
   - 成片合成：**FFmpeg**（支持 `h264_nvenc` 硬件加速与 `libass` 字幕烧录）。

---

## 快速启动与一键部署运行环境

仓库**不包含**大体积模型权重与 ComfyUI 运行时（已加入 `.gitignore`）。首次使用只需两步：

### 1. 安装并启动桌面应用

```powershell
pnpm install
pnpm run dev
```

（或直接双击根目录的 `start-cineforge.bat`。）

### 2. 一键下载并部署 H3 / Qwen / ComfyUI

- **方式 A（软件内一键部署，推荐）**：进入 **第 5 站「本地引擎」**，在顶部 **「MiniMax H3 + Qwen-Image 2.1 一键环境部署」** 卡片中选择下载源（国内加速优先 ModelScope / 官方 HuggingFace）与可选项，点击 **「一键下载并部署 H3 / Qwen / ComfyUI」**。
- **方式 B（命令行脚本部署）**：
  ```powershell
  pnpm run setup:h3
  # 可选参数：
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/runtime/setup-h3-runtime.ps1 `
    -Mirror cn_mirror -IncludeStableAudio -IncludeRef2VA
  ```

默认部署位置：
- ComfyUI 框架 + 隔离 Python 3.12 + PyTorch CUDA 12.8：`runtime/comfyui/`
- 模型权重：`runtime/comfyui/models/`
- 离线字幕对齐（Sherpa-ONNX + SenseVoice-Small int8）：`runtime/sherpa/`

所有下载均支持 **断点续传**；若网络中断或手动取消，重新执行会跳过已校验完成的文件并从断点继续。

---

## H3 + Qwen-Image 2.1 默认部署模型清单

| 分组 | 模型 | 默认位置（相对 `runtime/comfyui/models/`） | 体积约 |
|---|---|---|---|
| **MiniMax H3 核心（必选）** | `minimax_h3_fl2va_pruned_w6a8.safetensors` | `diffusion_models/` | 14.9 GiB |
| | `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` | `text_encoders/` | 14.6 GiB |
| | `minimax_h3_video_vae_int8_convrot.safetensors` | `vae/` | 2.6 GiB |
| | `minimax_h3_audio_vae_fp32.safetensors` | `vae/` | 0.6 GiB |
| | `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors` | `loras/` | 1.8 GiB |
| **Qwen-Image 2.1（必选）** | `qwen_image_2.1_int8_convrot.safetensors` | `diffusion_models/` | 6.8 GiB |
| | `qwen3vl_8b_int8_convrot.safetensors` | `text_encoders/` | 8.7 GiB |
| | `qwen_image_2.1_vae_bf16.safetensors` | `vae/` | 0.6 GiB |
| **SenseVoice 字幕对齐（默认勾）** | Sherpa-ONNX + SenseVoice-Small int8 | `runtime/sherpa/` | ~180 MB |
| **Stable Audio 3 配乐（可选）** | `stable_audio_3_medium.safetensors` + `t5gemma_b_b_ul2.safetensors` | `checkpoints/` & `text_encoders/` | ~9.7 GiB |
| **H3 Ref2VA 多参考（可选）** | `minimax_h3_ref2va_pruned_w6a8.safetensors` | `diffusion_models/` | 14.9 GiB |

---

## 开发测试与构建

```powershell
pnpm run typecheck
pnpm test
pnpm run build
```

---

## 目录结构

- `src/main/`：Electron 主进程、原子化工程存储、H3 运行时一键安装器、VRAM 调度器、ComfyUI / Sherpa-ONNX / FFmpeg 服务
- `src/preload/`：安全隔离 IPC 桥接
- `src/shared/`：核心领域类型、H3 模型清单与提示词编译器
- `src/renderer/`：暗黑曜石 + 暖琥珀金电影工作台 UI
- `scripts/runtime/`：`setup-h3-runtime.ps1` 等一键部署与打包脚本
- `scripts/h3/`：H3 / Qwen-Image 2.1 CLI 批处理辅助脚本
- `productions/`：示例短剧脚本、工作流文档与参考设定图
- `tests/`：Vitest 单元测试与端到端集成测试
