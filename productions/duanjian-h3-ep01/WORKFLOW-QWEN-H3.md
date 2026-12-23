# 《断剑重铸：九霄问仙》本地 Qwen-Image 2.1 + MiniMax H3 工作流

更新时间：2026-12-16

本流程只承认 `bible-local/`、`keyframes-qwen/`、`renders-h3-qwen/` 中的本地产物。早期云端定妆、FLUX2 参数验证图和旧 `keyframes/` 仅作历史对标，不进入最终身份链。

## 1. 模型与服务

- ComfyUI：`runtime/comfyui`
- 地址：`http://127.0.0.1:8188`
- Qwen-Image 2.1：
  - `diffusion_models/qwen_image_2.1_int8_convrot.safetensors`
  - `text_encoders/qwen3vl_8b_int8_convrot.safetensors`
  - `vae/qwen_image_2.1_vae_bf16.safetensors`
- MiniMax H3：
  - `diffusion_models/minimax_h3_fl2va_pruned_w6a8.safetensors`
  - `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`
  - `vae/minimax_h3_video_vae_int8_convrot.safetensors`
  - `loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors`

## 2. 专业美术设定

美术清单：`bible-manifest.json`。

```powershell
pnpm bible:qwen check
pnpm bible:qwen all
# 单项重生成：
node scripts/h3/gen-bible-qwen.mjs sheets --only=yunjue-turnaround --force
```

资产分类：

- `characters/<id>-portrait.png`：脸部与服装主身份参考。
- `characters/<id>-turnaround.png`：正/侧/背三视图。
- `characters/<id>-expressions.png`：四格表情。
- `characters/<id>-costume.png`：服装、面料、饰品平铺细节。
- `props/<id>.png`：独立道具多视图，禁止与角色混合。
- `scenes/<id>.png`：场景空镜、状态变化和天门。

Qwen2.1 自动增长图片槽在 API 中使用 `images.image_1`、`images.image_2` 这类键，而不是扁平 `image_1`。

服化页使用 `useIdentityReference: false`，即不把角色肖像作为图像参考，只在文本中保留身份服装描述。原因是 Qwen 图像编辑模式容易从仙侠角色参考中继续补出剑、拂尘等手持物；纯服装平铺 T2I 更符合“服装归服装、道具归道具”的专业设定集结构。生成后用以下脚本刷新联系表：

```powershell
& "runtime\comfyui\venv\Scripts\python.exe" scripts/h3/make-bible-contact-sheets.py
```

## 3. 镜头关键帧

```powershell
pnpm keyframes:qwen check
pnpm keyframes:qwen all
# 单镜：
node scripts/h3/gen-keyframes-qwen.mjs all --only=s07 --force
```

关键帧输出到媒体盘 `keyframes-qwen/`，并复制到仓库 `productions/duanjian-h3-ep01/keyframes-qwen/`。角色默认使用肖像作为身份源；场景按剧情前后选择觉醒前/后状态；关键道具只在对应镜头作为额外参考，避免参考图过多导致构图污染。

生成联系表做整批 QC：

```powershell
& "runtime\comfyui\venv\Scripts\python.exe" scripts/h3/make-keyframe-contact-sheet.py
```

复杂打斗镜如果出现多脸、多肢、武器融合，不在原提示词上硬加步数，而应在 `production.json` 的镜头下增加 `keyframe` 覆盖：

- `characterIds: []`：改成局部特写时移除人物肖像参考。
- `scene`、`props`、`maxRefs`：减少参考槽位。
- `prompt`、`constraints`：把双人全身动作降级为手、武器、能量轨迹等局部镜头。
- `steps`、`seedTag`：定向提高步数并改变种子。
- `h3Prompt`：让 H3 动态提示词与降级后的首帧一致，避免视频阶段重新要求双人全身而产生漂移。

重跑单镜：

```powershell
node scripts/h3/gen-keyframes-qwen.mjs all --only=s05 --force
```

## 4. H3 视频镜头

```powershell
pnpm h3:render check
# 先渲染一个短镜头验证显存、运动和输出编码：
node scripts/h3/h3-render.mjs render --shot=s03 --profile=draft
# 批量草稿：
node scripts/h3/h3-render.mjs all --profile=draft
```

默认目录：

- 关键帧：`D:\CineForge-H3-Media\duanjian-ep01\keyframes-qwen`
- 视频：`D:\CineForge-H3-Media\duanjian-ep01\renders-h3-qwen`

草稿为 480×864、124 帧、8 步 turbo；定稿候选为 768×1344、20 步。H3 原生对白不进入成片，所有角色台词使用固定 Qwen3-TTS 音色后期合成。

全部镜头完成后，用 H3 剪辑器统一放大/裁切到 1080×1920、按时间轴裁齐、叠加字幕和声音母带：

```powershell
pnpm h3:cut -- --profile=draft
# 定稿渲染后：
node scripts/h3/h3-render.mjs all --profile=final
pnpm h3:cut -- --profile=final --output=ep01-h3-final-cut.mp4
```

剪辑器只读取 `renders-h3-qwen/` 与声音母带；缺少 H3 镜头时默认报错，不回退到旧静帧故事板。复杂动作镜应在 `production.json` 的 `keyframe.h3Prompt` 中使用与局部首帧一致的克制运动描述。

## 5. 配音、动态故事板与声音母带

```powershell
node scripts/h3/gen-tts.mjs
pnpm animatic:smooth
pnpm sfx:procedural
pnpm sound:mix
```

- 时间轴：`edit-timeline.json`
- 平滑故事板：`animatic/animatic-smooth.mp4`
- 声音母带：`animatic/animatic-soundmix.mp4`
- 字幕：`animatic/subtitles.ass`、`subtitles.srt`
- 程序化音效：`audio/sfx/<shotId>-<名称>.wav`，由 `gen-sfx-procedural.mjs` 离线合成，可重复生成。

真实拟音/版权音效可放入同一目录：

```text
D:\CineForge-H3-Media\duanjian-ep01\audio\sfx\<shotId>-<名称>.wav
```

例如 `s05-impact.wav`。混音脚本会按镜头起点自动对齐；同一镜头的程序化音效和真实音效会一起进入 SFX 总线。BGM 使用本地程序化仙侠氛围垫并对人声侧链闪避；母带采用两遍 `loudnorm`，目标 `-14 LUFS / TP -2.2 dBTP`，编码前限制峰值，避免 AAC 编码后爆峰。

## 6. 质检红线

- 不使用旧 FLUX/Wan/LTX 产物冒充 Qwen+H3 结果。
- 角色图不持道具；道具图不出现人物和手。
- 三视图、表情页、服化页出现多格结构是预期；单镜头关键帧必须是单一画面。
- 天门不得生成匾额、可读汉字、现代塔碑或 X 形符号。
- 动作镜头检查多手、多剑、断剑数量、穿模和现代服饰。
- H3 镜头优先选运动稳定、身份漂移小、无畸形肢体的 take；不通过提高步数硬救错误构图。
