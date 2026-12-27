# Komorebi 项目交接文档（Handoff）

> 更新时间：2026-12-27  
> 工作目录：`e:\视频转换器`  
> 当前版本：`package.json` = `5.43.1`（基于 `v5.43.0` / `ad2e5a2` 全面修复与交互统一）  
> 分支：`main`  
> 当前状态：**已完成 Komorebi Studio（体检医生、三段式学习桥梁、5 秒 A/B 对比实验室、真 2-Pass 与专业滤镜、监控文件夹与全能工具）、可视化画布编辑器、5 标签专业工作台、全链路实时生效统一与全仓 35+ 项真机/代码审计缺陷修复，21 套自动化测试（含本机 FFmpeg/NVENC 实测）全部通过，发布 `v5.43.1`。**

---

## 0. `5.43.1` 验收基线与最新修复摘要

- **最新验收产物**：`release/Komorebi_5.43.1.exe`（Windows x64 标准安装包）、`release/Komorebi_5.43.1_win-x64_portable.zip`（免安装便携版）与 `release/win-unpacked/Komorebi.exe`，不再使用旧版 `5.40.1` / `5.41.0` 作为验收基线。
- **本轮核心升级与修复**：
  1. **可视化画布编辑器 + 5 标签专业工作台**：所见即所得框选打码（高斯模糊/像素马赛克/纯色条，源坐标空间前置执行防止叠加裁切/旋转/缩放偏移）、自由裁切（含左上/右下双向比例锁与自动吸附黑边）、自由拖放水印、时间轴防乱序抽帧裁剪、含真实 SVG Gamma 曲线的实时调色预览，以及 5 标签专业工作台（全部管线节点可点击聚焦并支持一键 `×` 移除）。
  2. **统一交互心智与稳定性加固**：全面实时生效并移除重复开始按钮与多余应用按钮；修改已完成/失败任务参数自动复位待开始；修复 14 处 `.bridge`→`.entity` 与 3 处 `openFileDialog`→`showOpenDialog` 崩溃；修复 `loudnorm` 导致 96 kHz AAC 静音问题；加固 GPU 2 并发探针与最多 2 路并行硬编上限；修复关机倒计时新队列启动撤销、NCM 未完成任务持久化、监控文件夹不唤醒暂停任务/失败重试/抗非媒体挤占/多工作流分发、同内容不同名远端分片合并、更新器重复检查保留已下载状态与目录创建报错处理、远程任务 2-Pass 支持。

### 历史版本 `5.41.0` 功能升级与 `5.40.3` 审计修复摘要

### `5.41.0` 新增核心能力
1. **更广更科学的预设场景体系**：视频压缩场景扩展至 9 个（`general` 默认通用均衡、`anime`、`screen`、`live`、`cinema`、`social`、`lecture`、`archive`、`mastering`），音频转换新增 4 个快捷场景（`music`、`lossless`、`voice`、`compact`）；按编码器独立校准 CRF/CQ 刻度（SVT-AV1/VP9 0–63 刻度）并同步接入体积预测模型。
2. **自定义方案管理（Profiles）**：新增 `src/common/komorebiProfiles.ts` 与 `KomorebiProfileBar.vue`，支持保存、更新、重命名、删除、恢复默认以及跨设备 JSON 导入/导出（导入自动清洗纠错）。
3. **渐进式进阶自定义 + 前后端统一自动纠错引擎**：默认收起「进阶自定义」面板保持无脑体验；展开可精细配置码控（CRF/VBR）、8/10-bit 色深、缩放适配（填充/裁切/拉伸）与自定义宽高、HDR→SDR、去隔行、GOP、音频编解码/码率/声道/采样率/响度归一化/音量增益、字幕/元数据/`faststart`、片段裁剪与附加 FFmpeg 参数；新增 `src/common/komorebiValidator.ts` 双端覆盖 20+ 类冲突自动纠错并实时说明。
4. **GitHub Releases 自动更新**：新增零外部依赖 `src/main/updater.ts` + `UpdateDialog.vue`，支持启动静默检查、手动检查、更新日志、自动区分安装版/便携版、实时下载进度、`SHA-256`/`SHA-512` 哈希校验，以及释放 `KomorebiService.exe` 后安全拉起安装程序。

### `5.40.3` 安全与稳定性审计修复

1. **Electron 主进程 & Preload 安全加固**：`contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` / `webSecurity: true` + `will-navigate` 拦截；Preload 显式 IPC 白名单（移除裸 `process`/`spawn`/`exec`）；渲染进程严格 CSP 并清理旧 DOM-XSS `markdown-render/` 目录；`KOMOREBI_IPC_TOKEN` 每启动随机生成；加固 `will-download`、`openFile`、`getLocalFileChunk`、`listItemsInDirectory` 与 `localConfig`；修复 `createService()` 并发锁与异步 `getMachineId()`。
2. **后端 API、鉴权与 SSRF 防护**：`sessionManager` 改用 256-bit `crypto.randomBytes(32)` + 24h TTL + 100 LRU 上限 + `constantTimeEqual`；`uiBridge` 移除 `CORS *`，启用 Host/Origin 校验（HTTP + WS）、`KOMOREBI_IPC_TOKEN`、登录限流、`/api/v1/auth/logout`、本地限定 NCM API、鉴权后 256 MiB multipart 上传、`resolveSafeUploadPath` 拦截 Windows 保留设备名与尾随点/空格；`webhookManager` 改用 Node 内置 `http`/`https`（无重定向 + 连接时 DNS 校验）阻断 SSRF 与 DNS Rebinding。
3. **路径安全、FFmpeg / NCM 核心与并发修复**：修复本地 `#` 路径截断与 `.gif` 拖入；输出模板使用回调 replacer 防 `\$&`/`\$\$` 误展开；禁止 `mov` 封装 `av1`/`vp9`、`ts` 封装 `vp9`；忽略 `attached_pic` 封面流并采用 `-map 0:V?`；扩展零拷贝保护（奇数分辨率、旋转、10-bit QSV/AMF、4:2:2）；奇数分辨率自动偶化缩放、WMA 5.1/96kHz 保护、单次 GIF 调色板；修复 `FFmpegInvoke`/`NcmDumpInvoke` 启动窗口孤儿进程泄漏；`FFBoxService` 增加 `readyPromise` 门控、防输入覆写与并发重名、独立暂存目录 NCM 管线与流式原子合并上传。
4. **渲染进程状态、UI 与传输中心修复**：修复 `eventsHandler` 同步死循环、`appStore` 全局预设持久化与工作流过滤、`transferManager2` 重试与 Worker 泄漏、`KomorebiNormalView` 异步分辨率重置、以及 `ListArea`/`TaskItem`/`TaskInfo`/`TitleBar`/`TransferCenter`/`AddTasks`/`ServerConfig`/`Msgbox`/`Popup`/`Slider`/`MenuCenter` 等交互与资源泄漏问题。
5. **版本同步、打包与三语 i18n**：构建脚本自动注入 `package.json` 版本号（清除 `5.3-alpha.1` 硬编码）、生产包关闭 `.map`、后端 `pkg` 升级至 `node18-win-x64`（零警告独立启动）、补齐 `licenses/FFBox-LICENSE.txt` 与英/日文 `service`/`ffmpeg` 翻译。

---

## 1. 本轮已完成的核心任务总览

本轮工作围绕 3 大核心业务痛点 + 全仓源码深度审计（5 Critical / 13 High / 11 Medium / 3 Low）完成了端到端修复、实机 FFmpeg 验证与打包：

### A. GPU 硬件编码真实探测、零拷贝管线与多级回退链
- **启动真实 GPU 探针**（`src/backend/FFBoxService.ts`）：在加载 FFmpeg 编码器清单后，对候选硬件编码器（`h264/hevc/av1` × `nvenc/qsv/amf`）并发执行轻量 1 帧实机探针（`256x256` 输出到 `null`），通过 `ffmpegInfo.availableHardwareEncoders` 推送给前端；`taskStart()` 若遇探针仍在进行会先等待完成，消除启动竞态。
- **逐厂商修复非法/不兼容编码参数**（`src/common/komorebiPresets.ts`）：
  - **NVIDIA NVENC**：显式添加 `-b:v 0` 保证 VBR+CQ 生效；`av1_nvenc` 映射 AV1 CQ 区间；遇到 10-bit 片源转 `h264_nvenc` 自动绕过 10-bit 零拷贝并强制 `-pix_fmt yuv420p`；兼容不支持 HEVC B 帧的显卡自动降级。
  - **AMD AMF**：移除 `hevc_amf` 非法参数 `-qp_b`，三款 AMF 编码器统一改为 `-rc qvbr -qvbr_quality_level <crf>` + `-usage transcoding` + `-async_depth`，并修正低占用档位反向映射（`low -> speed`）。
  - **Intel QSV**：仅 `h264_qsv` 在非快速档追加 `-look_ahead 1`（`hevc_qsv`/`av1_qsv` 绝不传 `-look_ahead`），新增 `-async_depth 8`。
- **零拷贝硬解管线与 GPU 线程保护**：
  - 无 CPU 滤镜且格式兼容时自动启用 `-hwaccel cuda -hwaccel_output_format cuda` / `qsv` / `d3d11va -> d3d11`。
  - `applyKomorebiThreadLimit` 不再误将纯 CPU 低线程限制施加到均衡档 GPU 任务，避免饿死 GPU 编码引擎；`initSettings` 尊重用户设置的 `maxThreads = 1`。
- **多级渐进回退链**（`src/backend/FFBoxService.ts` + `src/backend/FFmpegInvoke.ts`）：
  - 按「1. 零拷贝 GPU → 2. 软解/自动解 + 同厂商 GPU → 3. `auto` 模式尝试下一实测可用 GPU 厂商 → 4. CPU 软件编码兜底」逐级回退。
  - 修复 `FFmpegInvoke` 在进程关闭前同步冲刷所有 stderr 行（消除 10ms 关闭早于逐行解析导致漏判硬件错误的竞态），并补全 FFmpeg 8.x 硬件报错正则（含双空格 `Failed to create  hardware device context (AMF)`、`No capable devices found`、`Cannot load nvcuda.dll`、`10 bit encode not supported`、`Codec not supported` 等）。
  - `buildKomorebiRemuxParams` / `buildKomorebiRemuxFallbackParams` 均已补齐 `komorebiCpuFallback: true`。

### B. 体积与压缩率预测模型重构
- 新增独立预测模块 [src/common/komorebiEstimator.ts](../src/common/komorebiEstimator.ts)，并在 [KomorebiNormalView.vue](../src/renderer/src/App/MainFrame/MainArea/ParaBox/KomorebiNormalView.vue) 中全面接入：
  - 精确剥离源视频与源音频码率，移除原先扭曲的 `pixelRatio >= 0.05` 截断、`120 kbps` 硬保底与 `1.02×/1.18×` 硬上限。
  - 区分 CPU 与硬件编码器效率（如 `libx265` vs `hevc_nvenc`），校准 MPEG-4 四档梯度与 AMV 独立帧内 MJPEG 模型，计入封装容器开销与实际音轨码率。
  - 预估体积 ≥ 原文件 `1.5×` 时在界面展示醒目预警条（已同步中/英/日三语 i11n）。
  - 硬件编码器下拉选项实时显示本机探针检测状态（`可用` / `未检测到`）。

### C. AVI / AMV 编码策略与音频码率优化
- `normalizeKomorebiVideoPreset` 解除 AVI 强制覆盖回 H.264 的限制，允许自由选择 **H.264** 或 **MPEG-4**。
- MPEG-4 质量梯度改为清晰的 4 档：Q1 `-q:v 4` / Q2 `-q:v 7` / Q3 `-q:v 12` / Q4 `-q:v 18`（非快速档配 `-mbd rd -trellis 1`）；`remux -> avi` 兜底不再写死 `mpeg4 -q:v 3`。
- AMV 质量梯度调整为 Q1 `q=3` / Q2 `q=6` / Q3 `q=12` / Q4 `q=20`，`remux -> amv` 默认质量改为 `2`（`q=6`），AMV 容器下界面禁用“无声视频”。
- 视频压缩音频码率随质量档位自适应：`192k / 128k / 96k / 64k`（不高于已知源音频码率；AMV 固定 88.2k ADPCM）。
- 从 `avi` / `amv` 切回常规容器（如 `mp4` / `mkv`）时，若未手动修改则自动恢复 `source` 分辨率与 `auto` 帧率。
- 补齐 MP4/M4V/MOV 的 `-movflags +faststart`、`-map_metadata 0`，并按容器能力智能处理字幕映射（仅 MKV/TS 直接 `-c:s copy`，MP4/MOV 文本字幕转 `mov_text`，不支持容器不映射字幕）。

### D. 全仓稳定性、生命周期与安全缺陷修复（C1–C5, H1–H13, M1–M11, L1–L3）
| 模块 | 文件 | 核心修复内容 |
| --- | --- | --- |
| 后端服务 | `src/backend/FFBoxService.ts` | `storeUnfinishedTask` 改 `break` 为 `continue`（C2）；`initFFmpeg` 加重试上限与 token（C3）；`taskDelete` 先杀子进程并清 timer + 多处判空（C4）；`taskStart` 防重入与等待元数据期间状态检查（H3）；NCM 文件夹递归/防碰撞/后处理与中止判断（H8）；保留暂停前 `elapsed`、结束释放 `task.ffmpeg`、`taskReset` 清全部 fallback 状态（H13）；`mergeUploaded` 顺序 `await` 写盘与探针超时 `forceKill`（M2/M9）。 |
| 进程控制 | `src/backend/osBridge.ts`, `FFmpegInvoke.ts`, `NcmDumpInvoke.ts`, `src/common/spawnInvoker.ts` | 同一 PID 暂停/恢复 Promise 串行化，暂停态 `exit()` 先 `await resume()` 再发 `'q'`（H5）；启动失败全模式 emit `closed`（H4）。 |
| API 安全 | `src/backend/uiBridge.ts` | 默认仅监听 `127.0.0.1`（支持 `--host` 覆盖）；新增导出 `resolveSafeUploadPath` 拦截 `/api/v1/upload/check` 与 `/api/v1/upload/file` 路径穿越；修正 `Content-Disposition` 缺失引号与 `Access-Control-Max-Age: 86400`（C5/M5）。 |
| 主进程 | `src/main/index.ts`, `src/main/mica.ts` | 幂等 `shutdownPromise` + `before-quit` 等待 `killTree()` 完成再退出；`createService()` 先检路径再赋值；修复 macOS `getAllWindows().length`；`listItemsInDirectory` 单目录/符号链接容错；`openFile` 去除多余引号；`mica.ts` 全定时器加 `isDestroyed()` 保护（H8/H11/L3）。 |
| 状态与桥接 | `src/renderer/src/stores/appStore.ts`, `eventsHandler.tsx`, `dashboardCalc.ts`, `serviceBridge.ts`, `nodeBridge.ts`, `transferManager2.ts` | 修正 `'notificationUpdate'` 监听移除拼写、去重属性刷新、修复 `removeServer` 断连与越界、拆分 `saveFrontendSettingsTimer`（H10/M3）；`handleCmdUpdate`/`handleProgressUpdate` 与 `task.before?.[0]?.duration` 判空、整体进度纳入 NCM 并过滤历史已完成任务（C4/H1/H12）；`serviceBridge` 抛出 HTTP 错误与 WS 安全解析（M1）；`transferManager2` 移除 `debugger`、修复 worker 错误槽位泄漏与分片判空（M2）。 |
| 界面组件 | `KomorebiNormalView.vue`, `ProgressLog.vue`, `ActionBar.vue`, `TaskItem.tsx`, `MediaInfo.vue`, `TitleBar.vue`, `MainArea.vue`, `App.vue`, `ListArea.vue`, `DragFilesOverlay.vue`, `MenuCenter.vue` | `ProgressLog` 空数组/canvas 判空与 `try/finally` 防图表死锁（H2）；`ActionBar` 应用到全部任务走当前 Komorebi 工作流并跳过 NCM（H6）；`TaskItem`/`MediaInfo` 修复 `openFile` 多余双引号与 `showDashboard.value`（H9/H13）；`TitleBar` 任务栏 watcher 监听未完成任务变化（H12）；`MainArea` 重连 `await startService()` 用动态端口（H11）；`App.vue` 下载完成态与 null 保护（M4）；`ListArea` 虚拟列表补齐 `index ± 1`（M11）；`DragFilesOverlay`/`MenuCenter` 清理定时器与事件监听（L1/L2）。 |
| 多语言与文档 | `src/common/i11n/*`, `src/common/utils.ts`, `README.md`, `AGENTS.md`, `docs/GITHUB_UPLOAD.md`, `docs/HANDOFF.md` | 中英日三语同步新增硬件探针与体积预警文案；`parseTimeString` 边界校验；全套项目文档与交接文档更新。 |

---

## 2. 已完成的验证与实测结果

全部检查于本机 Windows（含 `tools/ffmpeg.exe` FFmpeg 8.x + RTX 3080）执行并 **100% 通过**：

1. **TypeScript 全局类型检查**：
   ```powershell
   .\node_modules\.bin\tsc.cmd --noEmit
   ```
   结果：**0 错误**。

2. **既有 5 个自动化测试脚本（全部 PASS）**：
   - `$env:KOMOREBI_AMV_SMOKE='1'; node scripts/test-komorebi-amv.mjs` — PASS
   - `$env:KOMOREBI_AVI_SMOKE='1'; node scripts/test-komorebi-avi.mjs` — PASS
   - `node scripts/test-komorebi-video-quality.mjs` — PASS
   - `node scripts/test-komorebi-hardware-encoder.mjs` — PASS
   - `node scripts/test-komorebi-fallback-fps.mjs` — PASS

3. **新增 3 个自动化实测脚本（全部 PASS）**：
   - `node scripts/test-komorebi-gpu-pipeline.mjs` — PASS  
     本机探针结果：`['h264_nvenc', 'hevc_nvenc']`（准确排除本机不支持的 `av1_nvenc`）；实机 `hevc_nvenc` CUDA 零拷贝转码成功（1,198,630 bytes）；实机 10-bit HEVC 片源转 `h264_nvenc` 成功（161,995 bytes）；验证 AMF/QSV/NVENC 参数与多级回退链。
   - `node scripts/test-komorebi-estimator.mjs` — PASS  
     实机转码对比：AVI MPEG-4 Q1–Q4 预测/实测比值 `1.08x–1.18x` 且体积严格递减；AMV Q1/Q2/Q4 严格递减；低码率 HEVC 转 AVI MPEG-4 Q1 及 1080p AMV 均准确预测体积暴增并触发 `isLargeGrowth`。
   - `node scripts/test-komorebi-audit-fixes.mjs` — PASS  
     验证 `resolveSafeUploadPath` 路径穿越拦截、`storeUnfinishedTask` 使用 `continue`、`dashboardCalc` 无元数据/NCM 进度、`parseTimeString` 边界值、`FFmpegInvoke` 快速失败前同步冲刷 10 条错误消息 / 1448 字符 stderr。

---

## 3. 当前构建产物状态（重要：区分最新与历史产物）

| 产物路径 | 状态 | 构建时间 | 说明 |
| --- | --- | --- | --- |
| `app/main/index.cjs`、`app/preload/index.cjs`、`app/renderer/*` | **最新** | `2026/12/22 09:03` | `node scripts/build-frontend.mjs` 已构建 |
| `app/backend/index.cjs`、`app/backend/index.exe` | **最新** | `2026/12/22 09:03` | `node scripts/build-backend.mjs` 已构建 |
| `release/win-unpacked/` | **最新** | `2026/12/22 09:37` | 含最新 `Komorebi.exe`、`KomorebiService.exe`、`ffmpeg.exe`、`ncmdump.exe`、`Komorebi.ico` |
| `release/Komorebi_5.40.1.exe`（及 `.blockmap`、`latest.yml`） | **最新** | `2026/12/22 09:38` | `.\node_modules\.bin\electron-builder.cmd` 已生成（约 143.2 MB） |
| `release/Komorebi_5.40.1_win-x64_portable.zip` | **旧版历史产物** | `2026/5/3` | 未重新打包，发布前如需免安装 zip 请从最新 `release/win-unpacked/` 重压 |
| `release/gitee-v5.40.1-split/` | **旧版历史产物** | `2026/5/3` | 未重新分卷，发 Gitee Release 前需重做 |

> 注：本次（2026-12-27）仅更新了 Markdown 文档（`README.md`、`AGENTS.md`、`docs/GITHUB_UPLOAD.md`、`docs/HANDOFF.md`），未改动任何源码，因此 `app/` 与 `release/Komorebi_5.40.1.exe` 仍是与当前源码完全一致的最新构建。

---

## 4. 待办事项与后续建议（给新对话）

1. **人工实机 UI 验收**（推荐优先做）：
   - 直接运行 `release\win-unpacked\Komorebi.exe`（或安装 `release\Komorebi_5.40.1.exe`）测试：
     - 拖入普通 MP4、10-bit 动画 MKV（带字幕）、纯音频、NCM 文件，观察硬件编码器下拉框探针标注、任务日志是否走 `hevc_nvenc`/`h264_nvenc`、以及任务管理器 GPU Video Encode 负载与 CPU 占用。
     - 切换 AVI（H.264 / MPEG-4 Q1–Q4）与 AMV（Q1–Q4 及原分辨率），核对预估体积、大体积预警、实际体积以及切回 MP4 后的自动恢复。
     - 测试暂停/恢复、删除运行中任务、点击打开输出文件、进度图表不卡死、关闭软件后无残留 `KomorebiService.exe`/`ffmpeg.exe`。
2. **如验收无误，准备发版与 Git 提交**：
   - 决定是否升级版本号（例如 `5.40.2` 或 `5.41.0`；若升版需同步 `package.json`、重跑构建和打包）。
   - 如需免安装 `.zip` 或 Gitee 100 MB 分卷，基于最新 `release/win-unpacked/` 重新生成。
   - **选择性 `git add` 提交 Windows 主线文件**（切勿 `git add .` 把未跟踪的实验目录一并提交），然后推送 GitHub / Gitee 并发布 Release。

---

## 5. 新对话防踩坑提醒

1. **PowerShell 环境与命令**：本机终端为 Windows PowerShell 5.1（不支持 `&&` 链式符，请用 `;` 并检查 `$LASTEXITCODE`），且 `pnpm` 可能不在当前 `PATH` 中，直接用 `node` 和 `.\node_modules\.bin\*.cmd`（如 `.\node_modules\.bin\tsc.cmd --noEmit`、`.\node_modules\.bin\electron-builder.cmd`）。
2. **工具调用粒度**：遇到 `FFBoxService.ts`、`komorebiPresets.ts`、`KomorebiNormalView.vue` 等大文件时，**每轮只改 1–2 个文件**，避免在长上下文下构造超大 `edit_file` 参数导致服务端流式卡顿。
3. **保留未跟踪的本地实验文件**：以下路径目前在工作区中为未跟踪状态，除非用户明确要求，**不要提交、删除或重构**：
   - `android/`
   - `_codex_archive/`
   - `scripts/monitor-komorebi-android.ps1`
   - `start-adb-monitor.bat`
   - `release/Komorebi_Android_0.1.3-alpha_debug_arm64-v8a.apk`
4. **编码与行尾**：源码与文档一律保持 UTF-8（无 BOM）；在 PowerShell 读取中文文件请加 `-Encoding UTF8`；若某历史文件 `edit_file` 匹配异常，先检查是否混用 CRLF/LF（`appStore.ts` 已统一为 LF）。
