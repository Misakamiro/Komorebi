# Komorebi Agent Guide

本文件用于让新的 Codex/代码代理快速理解 Komorebi 项目，并按一致方式继续开发、修复、打包和发布。

## 项目定位

Komorebi 是一个 Windows 桌面端媒体转换软件，目标是把复杂的 FFmpeg 参数包装成简单、高效、自动化的图形化工作流。

当前 Windows 主线项目基于 FFBox 5.x 改造，技术栈为 Electron、Vue 3、Pinia、TypeScript、Vite、Koa、WebSocket。底层工具包括 FFmpeg、FFprobe 和 ncmdump。

核心功能包括：

- 视频压缩：支持动画/二次元、录屏/游戏、摄影等场景预设，支持 H.264、H.265/HEVC、AV1、VP9、MPEG-4、GIF、AMV；支持 AVI 下选择 H.264 或 MPEG-4（4 档质量 `-q:v 4/7/12/18`）与自适应音轨码率（192k/128k/96k/64k）。
- 硬件加速编码：支持 NVIDIA NVENC、Intel QSV、AMD AMF；启动时并发执行轻量 1 帧实机探针识别真实可用编码器并推送前端显示，优先启用 CUDA/QSV/D3D11 零拷贝硬解管线，失败时按“零拷贝 GPU → 软解 GPU → 下一可用 GPU 厂商 → CPU”逐级回退，并自动处理 10-bit 源转 `h264_nvenc` 及 GPU 线程保护。
- 音频转换：支持 MP3、FLAC、WAV、AAC、M4A、OGG、WMA、OPUS、AC3、MP2。
- 转封装：优先使用流复制，按容器能力处理字幕与 `faststart`/元数据，容器或编码不兼容时自动 fallback 到高保真转码（支持硬件编码与多级回退）。
- NCM 转换：通过 ncmdump 支持单文件、文件夹递归、输出目录、删除源文件、指定目标音频格式及后处理清理。
- 拖入识别：任何受支持格式都应允许拖入，并自动切换到可用工作流；用户主动选择不兼容模式时应弹窗说明原因。
- 转换参数：支持质量、封装、编码器、硬件编码、音频来源、画面比例、分辨率、帧率、速度档位、输出目录和输出命名模板；从 AVI/AMV 切回常规容器时自动恢复分辨率与帧率。
- 预测与结果：通过独立预测模块 `src/common/komorebiEstimator.ts` 区分 CPU/GPU、MPEG-4 与 AMV 帧内模型，预测输出大小、压缩率及大体积增长预警（≥1.5×）；转换后显示真实输出大小和真实压缩率；文件变大或数据缺失时图表与界面不能卡死。
- 安全边界：`uiBridge.ts` 默认绑定 `127.0.0.1`（可通过 `--host` 显式覆盖），上传与缓存检查均通过 `resolveSafeUploadPath` 防路径穿越。
- 任务队列：支持添加、批量、多选、开始、暂停、恢复、停止、重置、删除。
- 进度显示：显示时间、码率、速度、输出大小、剩余时间、日志、图表和 Windows 任务栏进度。
- UI：支持简体中文、English、日本語；设置中可切换语言和动画速度；关于页说明 Komorebi 理念及引用项目。

## 重要目录和文件

- `package.json`：项目版本、脚本、依赖。
- `electron-builder.json5`：安装包配置、图标、NSIS 多语言安装器、额外工具文件。
- `config/installer.nsh`：安装后快捷方式图标修正逻辑。
- `config/256.ico`：Windows 安装包、快捷方式和应用图标。
- `tools/ffmpeg.exe`、`tools/ffprobe.exe`、`tools/ncmdump.exe`：本地打包和运行所需外部工具。
- `src/main/index.ts`：Electron 主进程，负责窗口、服务进程、IPC、下载、任务栏进度、幂等退出清理与目录扫描容错。
- `src/main/mica.ts`：Windows 毛玻璃特效及窗口销毁保护。
- `src/backend/FFBoxService.ts`：核心任务服务，负责任务列表、队列、启动 GPU 实机探针、多级硬件回退链、FFmpeg/ncmdump 调用、进度、通知、持久化与子进程清理。
- `src/backend/uiBridge.ts`：Koa REST API 和 WebSocket 事件桥（默认监听 `127.0.0.1`、上传路径穿越校验 `resolveSafeUploadPath`）。
- `src/backend/osBridge.ts`：Windows 进程暂停/恢复串行化封装。
- `src/backend/FFmpegInvoke.ts`：FFmpeg 进程封装，同步冲刷 stderr 进度、码率、速度、硬件编码/硬解失败分类。
- `src/backend/NcmDumpInvoke.ts`：ncmdump 进程封装，支持启动、暂停、恢复、退出和强制结束。
- `src/common/komorebiPresets.ts`：Komorebi 自定义工作流核心，包含预设、格式、NVENC/QSV/AMF 参数与零拷贝策略、帧率/分辨率限制、GIF/AVI/AMV 策略、自适应音频码率与 FFmpeg 参数生成。
- `src/common/komorebiEstimator.ts`：独立输出体积与压缩率预测模型（区分 CPU/GPU 编码效率、MPEG-4 梯度、AMV 帧内模型、GIF 与容器开销）。
- `src/common/mediaExtensions.ts`：拖入文件格式识别、输入类型判断、工作流自动选择。
- `src/common/i11n/`：中英日三语文本。
- `src/renderer/src/stores/appStore.ts`：Pinia 全局状态，含语言、动画速度、任务状态、服务连接、预设应用（含“应用到全部任务”）、前端设置。
- `src/renderer/src/App/MainFrame/MainArea/ParaBox/KomorebiNormalView.vue`：主参数面板，负责视频/音频/转封装/NCM 参数 UI、预测压缩率与大体积预警、硬件探针状态标注、帧率和分辨率禁用及恢复逻辑。
- `src/renderer/src/App/MainFrame/MainArea/DragFilesOverlay/DragFilesOverlay.vue`：拖入覆盖层。
- `src/renderer/src/components/misc/AddTasks.tsx`：添加任务入口。
- `src/renderer/src/App/MainFrame/MenuCenter/LocalSettings/LocalSettings.vue`：设置页面。
- `src/renderer/src/App/MainFrame/MenuCenter/AboutPanel.vue`：关于页面。
- `src/renderer/src/assets/komorebi-guides/`：Komorebi 引导图片。
- `docs/HANDOFF.md`：最新交接文档（记录当前工作区状态、已完成升级、测试结果、构建产物与后续待办）。
- `scripts/test-komorebi-*.mjs`：自动化单测与本机 FFmpeg 实测脚本（共 8 个）。

## 常用命令

在项目根目录执行：

```powershell
pnpm install
pnpm run dev:frontend
pnpm run typecheck
pnpm run build:frontend
pnpm run build:backend
pnpm run build:everything
```

说明：

- `pnpm run dev:frontend` 会启动 Vite 开发服务并拉起 Electron。
- `pnpm run build:frontend` 会构建 `app/main`、`app/preload`、`app/renderer`。
- `pnpm run build:backend` 会构建后端并用 `pkg` 生成 `app/backend/index.exe`。
- `pnpm run build:everything` 会构建前端、后端并调用 electron-builder 输出安装包到 `release/`。
- 若本机 PowerShell 未将 `pnpm` 加入 `PATH`，可直接调用：
  ```powershell
  .\node_modules\.bin\tsc.cmd --noEmit
  node scripts/build-frontend.mjs
  node scripts/build-backend.mjs
  .\node_modules\.bin\electron-builder.cmd
  ```
- Windows 打包前必须确保 `tools/ffmpeg.exe`、`tools/ffprobe.exe`、`tools/ncmdump.exe` 存在。

自动化测试脚本（项目根目录执行）：

```powershell
$env:KOMOREBI_AMV_SMOKE='1'; node scripts/test-komorebi-amv.mjs
$env:KOMOREBI_AVI_SMOKE='1'; node scripts/test-komorebi-avi.mjs
node scripts/test-komorebi-video-quality.mjs
node scripts/test-komorebi-hardware-encoder.mjs
node scripts/test-komorebi-fallback-fps.mjs
node scripts/test-komorebi-gpu-pipeline.mjs
node scripts/test-komorebi-estimator.mjs
node scripts/test-komorebi-audit-fixes.mjs
```

## 修改原则

- 优先保持现有功能和用户体验，不要为了重构破坏已验证流程。
- 修改 UI 文案时必须同步 `src/common/i11n/zh-CN.ts`、`en-US.ts`、`ja-JP.ts`。
- 修改拖入格式时优先改 `src/common/mediaExtensions.ts`，并确认自动切换工作流逻辑仍正确。
- 修改视频压缩、GIF、AVI、AMV、帧率、分辨率、速度档位、硬件编码时优先改 `src/common/komorebiPresets.ts`，预测公式改 `src/common/komorebiEstimator.ts`，同时检查 `KomorebiNormalView.vue` 的选项限制、硬件探针状态和预测显示。
- 修改转换进度或暂停/恢复时检查 `FFmpegInvoke.ts`、`NcmDumpInvoke.ts`、`FFBoxService.ts`、`TaskItem.tsx`、`ProgressLog.vue`。
- 修改 Windows 任务栏进度时检查 `src/main/index.ts` 的 `setProgressBar` IPC 和前端调用链。
- 修改安装包、图标、快捷方式时检查 `electron-builder.json5`、`config/256.ico`、`config/installer.nsh`。
- 不要直接把 `release/` 中旧安装包当作源码依据；它们是历史构建产物。
- 不要把 Android 实验目录作为 Windows 主线的一部分处理，除非用户明确要求继续 Android 端。

## 编码和乱码注意

- 项目源码应保持 UTF-8。
- 在 PowerShell 中读取中文文件时使用：

```powershell
Get-Content README.md -Encoding UTF8
```

- 如果看到中文乱码，先判断是终端编码显示问题还是文件实际损坏，不要直接重写整文件。
- README、i18n、关于页、安装器文本都需要重点检查中文是否正常。

## 自检要求

每次修改代码后，至少执行：

```powershell
pnpm run typecheck
```

涉及构建、后端、FFmpeg 参数、安装包时继续执行：

```powershell
pnpm run build:frontend
pnpm run build:backend
pnpm run build:everything
```

涉及媒体转换逻辑时，应额外做最小实际验证：

- 视频压缩：普通 MP4 输入，检查进度、输出大小、压缩率。
- GIF：检查有进度、帧率限制、输出大小预测、速度档位是否生效。
- 转封装：检查 copy 路径和 fallback 转码路径。
- 音频转换：检查纯音频输入能自动切换到音频转换。
- 拖入：检查视频、音频、NCM、FLV、网络/UNC 路径。
- 退出：检查关闭软件后没有残留高占用 Node/KomorebiService/FFmpeg 进程。

涉及 UI 动画时，应实际打开界面验证：

- 工作流切换动画。
- 参数选择动画。
- 设置和关于页面动画。
- 进度数字、图表、任务列表更新是否流畅。
- 动画速度设置是否影响所有相关动画。

## 发布和仓库

GitHub 仓库：

```text
https://github.com/Misakamiro/Komorebi
```

Gitee 仓库：

```text
https://gitee.com/misakamiro/Komorebi
```

发布前应确认：

- `package.json` 版本正确。
- `electron-builder.json5` 输出文件名正确。
- `release/` 中安装包和免安装包是最新构建。
- 安装包安装后桌面快捷方式和开始菜单快捷方式使用 Komorebi 新图标。
- GitHub Release 最新版本指向当前安装包。
- Gitee Release 有单文件 100 MB 限制，大文件需要分卷并附合并说明。

## 当前仓库注意事项

截至本文件创建时，Windows 主线在 `main` 分支。仓库中可能存在未跟踪的 Android 实验文件，例如：

- `android/`
- `scripts/monitor-komorebi-android.ps1`
- `start-adb-monitor.bat`

除非用户明确要求处理 Android 端，否则不要提交、删除或重构这些文件。

## 给后续代理的工作方式

- 先读真实代码，再判断问题；不要只按猜测修改。
- 用户通常希望直接修复、验证、打包或上传，不只是给方案。
- 如果用户提供截图或具体文件路径，优先检查实际文件和对应代码路径。
- 修完后必须自检，发现明显问题要继续修正再交付。
- 不要回滚用户已有改动；如果工作区有不相关改动，保留并绕开。
- 每次只编辑 1–2 个文件、分小步提交工具调用，避免在长上下文中一次性构造超大体积 `edit_file` 参数导致流式卡顿或超时。
- 需要打包时要明确区分“代码已修复”、“前后端产物已构建”和“安装包已重新生成”。
