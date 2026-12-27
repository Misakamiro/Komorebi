<h1 align="center">Komorebi</h1>

<p align="center">
  <strong>简单、高效、自动化的 Windows 桌面媒体转换工具 — 默认零门槛，展开专业全能</strong><br/>
  <sub>A simple, fast, and automated Windows desktop media converter — effortless by default, deeply customizable when you need it</sub>
</p>

<p align="center">
  <a href="https://github.com/Misakamiro/Komorebi/releases/latest">
    <img src="https://img.shields.io/github/v/release/Misakamiro/Komorebi?label=Release&color=0ea5e9" alt="Latest Release" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-2563eb" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Stack-Electron%20%7C%20Vue%203%20%7C%20FFmpeg-10b981" alt="Tech Stack" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-See%20LICENSE-64748b" alt="License" />
  </a>
</p>

<p align="center">
  <a href="#zh-cn">简体中文</a> ·
  <a href="#en">English</a> ·
  <a href="#ja">日本語</a>
</p>

---

<a id="zh-cn"></a>

## 简体中文

[English](#en) | [日本語](#ja)

**Komorebi** 基于 [FFBox](https://github.com/ttqftech/FFBox) 5.x 深度重构，底层驱动 FFmpeg / FFprobe 与 ncmdump，专为 Windows 日常与进阶媒体处理打造：

- **新手无脑好用**：拖入文件自动识别工作流，选场景、格式和质量即可转换；软件自动探针检测显卡并拦截非法参数组合。
- **高阶专业可调**：一键展开「进阶自定义」，精细控制码控（CRF / VBR）、色深、裁切缩放、HDR→SDR、响度归一化、片段裁剪与附加 FFmpeg 参数，并保存为个人方案复用。
- **开箱自带更新与安全隔离**：内置 GitHub Releases 自动更新（含加密哈希校验）与严格本地安全边界，退出不留后台残留进程。

### 四大核心工作流

| 工作流 | 支持格式 / 能力 | 典型用途 |
| --- | --- | --- |
| **视频压缩** | H.264、H.265/HEVC、AV1、VP9、MPEG-4、GIF、AMV；MP4/MKV/WebM/MOV/M4V/FLV/TS/AVI/GIF/AMV | 压小体积、社媒分享、番剧/电影收藏、网课归档、制作 GIF / AMV |
| **音频转换** | MP3、FLAC、WAV、AAC、M4A、OGG、WMA、OPUS、AC3、MP2；4 大音频快捷场景 | 音乐格式互转、无损提取、播客语音单声道 + 响度均衡 |
| **无损转封装** | MP4、MKV、MOV、M4V、WebM、FLV、TS、AVI、WMV、3GP、AMV | 优先流复制零画质损失换容器；不兼容时自动高保真转码兜底 |
| **NCM 批量转换** | 单文件 / 文件夹递归扫描、保留源格式或转指定音频格式、核验成功后可选删源 | 网易云 `.ncm` 音乐一键批量解密与格式转换 |

### 核心亮点

#### 1. 9 大科学视频场景 + 4 大音频场景
不再共用一套粗糙参数，按编码器真实视觉刻度（如 x264/x265 0–51 与 SVT-AV1/VP9 0–63）独立校准 CRF/CQ、GOP 与自适应量化：

| 视频场景 | 适用内容 | 核心科学策略 |
| --- | --- | --- |
| **通用均衡** *(默认)* | 日常混合视频 | HEVC MP4 + `faststart`，画质与体积最稳妥平衡 |
| **动画 / 二次元** | 番剧、手绘、平面线条 | 保护锐利边缘并抑制暗场色带（`aq-mode=3` / `animation`） |
| **录屏 / 游戏实况** | 高帧率游戏、桌面操作 | 强化文字与 UI 清晰度，长关键帧（`keyint=300` / SVT `scm=2`） |
| **摄影 / 实拍 Vlog** | 相机与手机实拍 | 时空自适应量化保护自然纹理，减少运动涂抹 |
| **电影 / 剧集收藏** | 电影压制与高保真保存 | 优先 10-bit HEVC MKV，`-2 CRF` 偏移，保留暗部胶片质感与字幕 |
| **社媒 / 微信 / 手机分享** | 微信、短视频、网页播放 | 强制 H.264 8-bit `yuv420p` + High@4.1 + `faststart`，杜绝黑屏/发不出 |
| **网课 / PPT / 会议录屏** | 静态画面、文字演示 | 超长 GOP（600）+ 24 FPS + 单声道 64k 语音，极限瘦身 |
| **监控 / 行车记录 / 长期归档** | 长时长低体积归档 | 存储空间优先（`+3 CRF` 偏移 + 长 GOP） |
| **剪辑代理 / 高保真母版** | PR / 达芬奇二次剪辑 | 短 GOP（1s）逐帧拖拽流畅 + `-3 CRF` 高画质 + 256k 音频 |

> 音频工作流同步内置 **通用音乐**、**无损收藏（FLAC）**、**语音 / 播客（Opus 64k 单声道 + 响度归一化）** 与 **小体积分享（AAC 96k）** 四大快捷场景。

#### 2. 自定义方案管理（Profiles）
- 参数面板顶部集成「我的方案」管理栏，可将基础 + 进阶参数保存为命名方案，支持一键切换、更新修改、重命名、删除与恢复默认。
- 支持 **JSON 导出 / 导入** 跨设备迁移或分享方案，导入时自动清洗并纠错畸形配置。

#### 3. 渐进式进阶自定义 + 智能自动纠错引擎
- **默认收起，保持清爽**；展开「进阶自定义」可调整：码控模式（智能 / 自定义 CRF / 目标码率 VBR）、8/10-bit 色深、画面适配（黑边填充 / 居中裁切 / 拉伸）与自定义宽高、HDR→SDR 色调映射、去隔行（`yadif`）、关键帧间隔（GOP）、音频编码器/码率/声道/采样率/EBU R128 响度归一化/音量增益、字幕/元数据/`faststart`、时间片段裁剪，以及附加 FFmpeg 参数。
- **前后端双端自动纠错**：实时拦截并自动修正 20+ 类常见踩坑组合（如 WebM 选 AAC/H.264、10-bit 搭配不支持的硬件 H.264、音频流复制叠加滤镜、Opus 非法采样率、WMA 超 2 声道/48 kHz、奇数自定义宽高、非法裁剪区间、危险附加参数注入等），给出清晰温和的原因提示，保证用户自由自定义也不会跑挂。

#### 4. GPU 硬件加速探针、零拷贝管线与多级回退
- 支持 **NVIDIA NVENC**、**Intel QSV**、**AMD AMF**，启动时对本机显卡执行 1 帧实机探针并在界面标注真实可用状态。
- 兼容时优先启用 CUDA / QSV / D3D11 零拷贝硬解管线；遇驱动、色深、旋转或分辨率异常时按 **「零拷贝 GPU → 软解 GPU → 下一可用 GPU → CPU」** 自动无感回退。

#### 5. 独立体积预测与实时监控
- 转换前通过独立预测模型区分 CPU/GPU 效率、场景、自定义 CRF/VBR、自定义分辨率与裁剪时长，准确估算输出体积与压缩率；预计体积增长 ≥ 1.5× 时自动预警。
- 实时展示进度、速度、码率、输出大小、剩余时间、日志与 Windows 任务栏进度；转换后显示真实输出大小与实际压缩率。

#### 6. GitHub Releases 自动更新与安全边界
- **内置自动更新**：支持启动静默检查（可在设置中开关）与手动检查，标题栏与设置/关于页一键查看更新日志、实时下载并校验 `SHA-256 / SHA-512` 哈希；自动识别安装版（先安全关闭后台服务再拉起安装向导）与便携版（下载便携压缩包后自动定位文件夹）。
- **安全加固**：Electron 启用 `contextIsolation`、`sandbox`、`webSecurity` 与严格 CSP；本地服务默认绑定 `127.0.0.1` 并采用每次启动随机生成的 `KOMOREBI_IPC_TOKEN`、`Host`/`Origin` 校验及路径穿越/SSRF 防护；删除任务与退出软件彻底清理子进程树。

### 下载与安装

请前往 GitHub Releases 获取最新版：

👉 **[https://github.com/Misakamiro/Komorebi/releases/latest](https://github.com/Misakamiro/Komorebi/releases/latest)**

- **`Komorebi_*.exe`**：Windows x64 标准安装版（推荐，支持安装后自动更新）。
- **`Komorebi_*_win-x64_portable.zip`**：Windows x64 免安装便携版，解压即用。

### 界面与多语言

- 内置 **简体中文**、**English**、**日本語** 三语界面与多语言安装器，可在设置中随时切换。
- 支持浅色 / 深色 / 跟随系统主题，以及默认 / 快速 / 慢速过渡动画速率。

### 开源致谢与许可

Komorebi 基于以下优秀开源项目构建：

- [FFBox](https://github.com/ttqftech/FFBox) — 桌面架构与任务队列基础
- [FFmpeg](https://ffmpeg.org/) — 核心音视频编解码、滤镜与封装引擎
- [ncmdump](https://github.com/taurusxin/ncmdump) — NCM 音频解密工具

许可与声明文件：`LICENSE`、`NOTICE-Komorebi.md`、`licenses/FFBox-LICENSE.txt`、`tools/LICENSE-ffmpeg.txt`、`tools/LICENSE-ncmdump.txt`。

### 本地开发与测试

技术栈：Electron、Vue 3、Pinia、TypeScript、Vite、Koa、WebSocket。

准备外部工具（仓库不提交大型二进制）：将 `ffmpeg.exe`、`ffprobe.exe`、`ncmdump.exe` 放入 `tools/` 目录。

```powershell
# 安装依赖与开发运行
pnpm install
pnpm run dev:frontend

# 类型检查与全量构建（若 pnpm 不在 PATH，可用下方等效命令）
.\node_modules\.bin\tsc.cmd --noEmit
node scripts/build-frontend.mjs
node scripts/build-backend.mjs
.\node_modules\.bin\electron-builder.cmd
```

项目内置 **13 套自动化回归与本机 FFmpeg / GPU 实测脚本**（`scripts/test-komorebi-*.mjs`），覆盖场景与方案、自动纠错、自动更新、安全审计、边界条件、GPU 零拷贝、体积预测及 AVI/AMV 编码。更多架构与协作规范见 [AGENTS.md](AGENTS.md) 与 [docs/HANDOFF.md](docs/HANDOFF.md)。

---

<a id="en"></a>

## English

[简体中文](#zh-cn) | [日本語](#ja)

**Komorebi** is a Windows desktop media converter rebuilt on top of [FFBox](https://github.com/ttqftech/FFBox) 5.x, powered by FFmpeg / FFprobe and ncmdump. It combines an effortless guided workflow with deep customization and automatic safety checks:

- **Effortless by default**: Drop files or folders, auto-detect the right workflow, pick a scene and quality tier, and convert—Komorebi probes your GPU and fixes incompatible settings automatically.
- **Deeply customizable when needed**: Expand **Advanced Options** for custom CRF/VBR, 8/10-bit depth, pad/crop/stretch & custom dimensions, HDR-to-SDR tone mapping, deinterlacing, GOP, audio codec/loudnorm, trim ranges, and extra FFmpeg flags—then save your setup as reusable personal profiles.
- **Built-in auto-updates & hardened security**: Verifies GitHub Release downloads via `SHA-256 / SHA-512`, cleanly stops background services before updating, and enforces strict Electron/API security boundaries.

### Four Core Workflows

| Workflow | Formats & Capabilities | Typical Use Cases |
| --- | --- | --- |
| **Video Compression** | H.264, H.265/HEVC, AV1, VP9, MPEG-4, GIF, AMV across MP4/MKV/WebM/MOV/M4V/FLV/TS/AVI/GIF/AMV | Shrinking files, social sharing, movie/anime archival, lecture compression, GIF/AMV export |
| **Audio Conversion** | MP3, FLAC, WAV, AAC, M4A, OGG, WMA, OPUS, AC3, MP2 + 4 quick audio scenes | Music format conversion, lossless FLAC extraction, mono + loudnorm podcasts |
| **Lossless Remux** | MP4, MKV, MOV, M4V, WebM, FLV, TS, AVI, WMV, 3GP, AMV | Fast stream copy without re-encoding; auto-transcodes with GPU fallback when incompatible |
| **NCM Batch Convert** | Single `.ncm` or recursive folder scan, auto or target format, verified post-delete | Batch decrypting and converting `.ncm` audio collections |

### Key Highlights

- **9 Scientific Video Scenes + 4 Audio Scenes**: General Balanced *(default)*, Anime / 2D, Screen / Gameplay, Photography / Vlog, Cinema / Archival Movie, Social / Mobile / Messaging (`H.264 8-bit MP4 + faststart`), Lecture / Slides (long GOP + 24 FPS + mono speech), Dashcam / Archive, and Editing Proxy / Mastering (short 1s GOP). Per-codec calibrated CRF scales (`0–51` for x264/x265 vs. `0–63` for SVT-AV1/VP9).
- **Custom Profile Management**: Save, update, rename, delete, reset, and export/import profiles as JSON directly from the top Profile Bar (imported JSON is auto-validated and sanitized).
- **Progressive Customization + Dual-End Auto-Correction Engine**: Keeps the default UI clean while unlocking full control when expanded. A shared validator runs in both the UI and backend to catch and auto-correct 20+ error-prone combinations (container/codec mismatches, unsupported 10-bit HW encodes, audio stream copy + filters, Opus sample rates, WMA/MP3/AC3 limits, odd dimensions, invalid trims, unsafe extra flags) with plain-language explanations.
- **Real GPU Probing & Multi-Stage Fallback**: Probes NVIDIA NVENC, Intel QSV, and AMD AMF with a real 1-frame test on startup, prefers zero-copy hardware decode (CUDA/QSV/D3D11), and falls back gracefully (`zero-copy GPU → soft-decode GPU → next GPU → CPU`).
- **Accurate Size Estimator**: Accounts for CPU vs. GPU encoder efficiency, scene, custom CRF/VBR, custom dimensions, and trimmed duration, with a warning when output is predicted to grow ≥ 1.5×.
- **GitHub Releases Auto-Updater**: Silent startup check (toggleable) + manual check in Settings/About and a subtle TitleBar badge; distinguishes Installed vs. Portable editions, verifies `SHA-256 / SHA-512` checksums, shuts down `KomorebiService.exe` cleanly, and launches the installer (or reveals the portable zip).
- **Desktop Security Hardening**: Enforces `contextIsolation`, `sandbox`, `webSecurity`, strict CSP, per-launch random `KOMOREBI_IPC_TOKEN`, `127.0.0.1` loopback binding with `Host`/`Origin` checks, path traversal defense, and Webhook SSRF blocking.

### Download

Get the latest release from GitHub Releases:

👉 **[https://github.com/Misakamiro/Komorebi/releases/latest](https://github.com/Misakamiro/Komorebi/releases/latest)**

- **`Komorebi_*.exe`**: Windows x64 installer (recommended; supports in-app updates).
- **`Komorebi_*_win-x64_portable.zip`**: Windows x64 portable archive.

### Credits & Licenses

Built with [FFBox](https://github.com/ttqftech/FFBox), [FFmpeg](https://ffmpeg.org/), and [ncmdump](https://github.com/taurusxin/ncmdump). See `LICENSE`, `NOTICE-Komorebi.md`, `licenses/FFBox-LICENSE.txt`, `tools/LICENSE-ffmpeg.txt`, and `tools/LICENSE-ncmdump.txt`.

### Development

Built with Electron, Vue 3, Pinia, TypeScript, Vite, and Koa. Place `ffmpeg.exe`, `ffprobe.exe`, and `ncmdump.exe` inside `tools/` before local builds:

```powershell
pnpm install
pnpm run dev:frontend
.\node_modules\.bin\tsc.cmd --noEmit
node scripts/build-frontend.mjs
node scripts/build-backend.mjs
.\node_modules\.bin\electron-builder.cmd
```

13 automated regression and live FFmpeg/GPU test suites live in `scripts/test-komorebi-*.mjs`.

---

<a id="ja"></a>

## 日本語

[简体中文](#zh-cn) | [English](#en)

**Komorebi** は [FFBox](https://github.com/ttqftech/FFBox) 5.x をベースに再構築された Windows デスクトップ向けメディア変換ツールです。FFmpeg / FFprobe と ncmdump を内部エンジンに採用し、日常利用の手軽さと高度なカスタマイズ性を両立しています。

- **迷わず使える標準設計**：ファイルやフォルダをドロップするだけで最適なワークフローを自動判別。GPU 実機プローブと自動補正機能により、設定ミスによる失敗を防ぎます。
- **必要なときだけ詳細カスタム**：折りたたみ式の「詳細カスタム」を開くと、CRF/VBR 制御、8/10-bit 色深度、クロップ/パディング/カスタム解像度、HDR→SDR トーンマッピング、インターレース解除、GOP、音声コーデック・ラウドネス正規化、区間切り出し、追加 FFmpeg 引数まで調整でき、マイプロファイルとして保存できます。
- **GitHub Releases 自動更新 & セキュリティ強化**：`SHA-256 / SHA-512` 検証付きの自動更新と堅牢なローカル分離設計を備え、終了時にバックグラウンドプロセスを残しません。

### 4 つの主要ワークフロー

| ワークフロー | 対応形式・機能 | 主な用途 |
| --- | --- | --- |
| **動画圧縮** | H.264 / H.265(HEVC) / AV1 / VP9 / MPEG-4 / GIF / AMV、MP4・MKV・WebM・MOV・M4V・FLV・TS・AVI 等 | 容量削減、SNS 共有、アニメ・映画保存、講義録画圧縮、GIF/AMV 作成 |
| **音声変換** | MP3 / FLAC / WAV / AAC / M4A / OGG / WMA / OPUS / AC3 / MP2 + 4 種のクイックシーン | 音楽変換、ロスレス保存、モノラル + 音量正規化ポッドキャスト作成 |
| **リマックス** | MP4 / MKV / MOV / M4V / WebM / FLV / TS / AVI / WMV / 3GP / AMV | ストリームコピー優先で無劣化コンテナ変換（非対応時は高画質再エンコードへ自動切替） |
| **NCM 一括変換** | 単体ファイル・フォルダ再帰スキャン、元形式自動出力 / 形式指定、検証後の元ファイル削除 | `.ncm` 音楽ファイルの一括復号と変換 |

### 主な特徴

- **9 種類の科学的な動画シーン + 4 種類の音声シーン**：標準バランス *(既定)*、アニメ / 2D、画面録画 / ゲーム実況、実写 / Vlog、映画 / 高画質保存、SNS / スマホ共有（H.264 8-bit MP4 + `faststart`）、講義 / PPT（長 GOP + 24fps + モノラル音声）、ドラレコ / 長期保存、編集プロキシ / マスター（短 GOP 1 秒）を収録。コーデック別の CRF 刻度（x264/x265 と SVT-AV1/VP9）を独立校正。
- **カスタムプロファイル管理**：画面上部のプロファイルバーから設定の保存・上書き更新・名前変更・削除・初期化・JSON 書き出し/読み込みが可能（読み込み時に自動検証・補正）。
- **段階的詳細カスタム & 前後端自動補正エンジン**：普段はシンプルな画面を保ち、展開時のみ詳細設定を表示。コンテナとコーデックの不整合、非対応 10-bit ハードウェアエンコード、音声コピーとフィルタの競合、Opus サンプルレート、奇数解像度、不正な切り出し範囲や危険な追加引数など 20 種以上の衝突をリアルタイム＆実行前に自動補正し、理由をわかりやすく表示します。
- **GPU 実機プローブと段階的フォールバック**：起動時に NVIDIA NVENC / Intel QSV / AMD AMF を 1 フレーム実機検証して UI に表示。ゼロコピー硬解を優先し、障害時は「ゼロコピー GPU → ソフトデコード GPU → 他社 GPU → CPU」へ自動フォールバックします。
- **出力サイズ予測 & リアルタイム監視**：CPU/GPU 効率・シーン・カスタム CRF/VBR・解像度・切り出し長さを考慮して事前に容量と圧縮率を推定し、1.5 倍以上の増加が見込まれる場合は警告を表示します。
- **GitHub Releases 自動更新 & セキュリティ**：起動時の静かな更新確認（設定で切替可）と手動確認に対応。インストール版とポータブル版を自動判別し、`SHA-256 / SHA-512` 検証後に安全に更新します。Electron サンドボックス・厳格 CSP・起動ごとのランダム `KOMOREBI_IPC_TOKEN`・`127.0.0.1` バインドおよび SSRF/パストラバーサル防御を実装。

### ダウンロード

最新版は GitHub Releases から取得できます：

👉 **[https://github.com/Misakamiro/Komorebi/releases/latest](https://github.com/Misakamiro/Komorebi/releases/latest)**

- **`Komorebi_*.exe`**：Windows x64 インストーラー版（推奨・アプリ内自動更新対応）
- **`Komorebi_*_win-x64_portable.zip`**：Windows x64 ポータブル版（解凍してすぐ起動）

### クレジット・ライセンス

[FFBox](https://github.com/ttqftech/FFBox)、[FFmpeg](https://ffmpeg.org/)、[ncmdump](https://github.com/taurusxin/ncmdump) を利用しています。詳細は `LICENSE`、`NOTICE-Komorebi.md`、`licenses/FFBox-LICENSE.txt`、`tools/LICENSE-ffmpeg.txt`、`tools/LICENSE-ncmdump.txt` を参照してください。

### 開発・ビルド

Electron / Vue 3 / Pinia / TypeScript / Vite / Koa で構築されています。ローカルビルド時は `tools/` に `ffmpeg.exe`、`ffprobe.exe`、`ncmdump.exe` を配置してください。

```powershell
pnpm install
pnpm run dev:frontend
.\node_modules\.bin\tsc.cmd --noEmit
node scripts/build-frontend.mjs
node scripts/build-backend.mjs
.\node_modules\.bin\electron-builder.cmd
```

`scripts/test-komorebi-*.mjs` に 13 セットの自動回帰テスト（実機 FFmpeg / GPU テスト含む）を収録しています。
