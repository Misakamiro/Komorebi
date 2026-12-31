# Komorebi 项目交接文档（Handoff）

> 更新时间：2026-12-31  
> 工作目录：`e:\视频转换器`  
> 当前版本：`package.json` = `5.43.6`（`buildNumber = 31`）  
> 分支：`main`  
> 当前状态：**已完成 `v5.43.6` AMD AMF 码控级联回退修复（`QVBR → 同卡 CQP → 同卡自适应 VBR → 其他 GPU / CPU` + 按编码器隔离的会话级记忆 + 5 秒试压适配 + Adrenalin 驱动回归报错识别），`tsc --noEmit` 0 错误，全部 26 个自动化与实机 FFmpeg 测试套件 100% 通过，`release/Komorebi_5.43.6.exe`、`release/Komorebi_5.43.6_win-x64_portable.zip` 与 `release/update.json` 已重新生成。**

---

## 1. 当前版本（`5.43.6`）核心验收基线

- **最新验收产物**：
  - `release/Komorebi_5.43.6.exe`（Windows x64 标准安装程序）
  - `release/Komorebi_5.43.6_win-x64_portable.zip`（免安装便携包）
  - `release/win-unpacked/Komorebi.exe`（解包直跑目录）
  - `release/update.json`（零 GitHub REST API 限流的静态更新清单，随 Release 附件一并上传）

### 本轮（`5.43.6`）修复摘要
- **AMD AMF QVBR 驱动回归同卡自动回退（`src/common/komorebiPresets.ts`、`src/backend/FFmpegInvoke.ts`、`src/backend/FFBoxService.ts`）**：
  - 针对部分 AMD Adrenalin 驱动（如 `32.0.32031.5009`）在 `hevc_amf` / `av1_amf` QVBR 模式下必然初始化失败的问题，建立同卡级联回退链 **`QVBR → CQP → 自适应 VBR (vbr_peak) → 其他 GPU / CPU`**，最大限度保留 AMD GPU 硬件加速。
  - `CQP` 回退按目标编码器映射量化参数（H.264/HEVC 为 `qp_i = qp - 2, qp_p = qp`，AV1 映射至 `0–255`）；次级 `VBR` 回退通过 `computeAdaptiveAmfVbrKbps` 按目标分辨率、帧率、场景与源片码率上限自动计算 `vbr_peak` 码率。
  - `FFBoxService` 新增按编码器隔离的会话级记忆 `amfFallbackModeByEncoder`（`hevc_amf` 降级不影响 `h264_amf`），同会话后续任务、远程任务及 5 秒试压对比（`runPreviewEncode`）直接生效；新增回归测试 `scripts/test-komorebi-amf-fallback.mjs`。

---

## 2. 历代版本（`5.43.5`）全仓取证审计修复摘要（33 项，含专业工作台常驻输出栏）
1. **进程信号、暂停防冻结与状态机回执（`FFmpegInvoke.ts`、`NcmDumpInvoke.ts`、`FFBoxService.ts`、`uiBridge.ts`）**：
   - 修复被信号强杀（`code === null`）的 FFmpeg/ncmdump 被 `code ?? 0` 误判为退出码 `0`（成功）的 P0 漏洞；在 `pause()` 增加 `pauseInFlight` 防重入锁，杜绝 Windows 连续双击暂停导致 `NtSuspendProcess` 引用计数为 2 永久冻结进程。
   - 引入单调 `taskRunTokens` 并在 `taskReset`/`taskDelete`/`taskPause` 立即撤销 `taskRunTokens` 与 `activeNcmRunTokens`，彻底消除重置/重启竞态重复写同输出文件与已重置 NCM 仍删源文件的隐患；`initSettings()` 补齐 `await initFFmpeg()`。
   - `setParameters()` 与 `PUT /api/v1/tasks/parameters` 返回逐任务回执 `{ appliedIds, skipped }`，明确区分已写入与因任务进入运行/暂停态被跳过。
2. **远程安全沙箱、无损转封装、拼接与 5 秒试压校准（`FFBoxService.ts`、`komorebiPresets.ts`、`updater.ts`、`watchFolderManager.ts`、`webhookManager.ts`）**：
   - 远程任务经 `sanitizeRemoteOutputParams` 剥离全部 `.custom` 与非缓存目录本地路径，封堵 `--host 0.0.0.0` 任意文件读写；`normalizeKomorebiTaskBeforeStart` 对纯音频不兼容转封装不再置 `komorebiFallbackTried = true`，恢复秒级无损 `-c:v copy`；`setCmdText` 读取动态 `entry.start` 修复超 512 KB 丢日志。
   - `concatMediaFiles` 提前探测全部输入流拓扑，第 1 段无音轨 + 第 2 段有音轨时自动跳过直拷走补静音重编码，不再输出整段无声成品。
   - `runPreviewEncode` 在 `target-size` 模式下按最终导出总时长（含原 trim 与倍速）换算等效视频码率，消除 5 秒试压码率虚高 12 倍的问题。
   - 抽出共享 `detectKomorebiHdrTransfer`，严格依据 HDR 传递函数（`smpte2084`/`arib-std-b67`/`hlg`/`pq`/HDR 元数据）识别，不再将 BT.2020 SDR 误判为 PQ。
   - `WatchFolderManager` `markExistingFilesAsSeen` 按 `workflow` 仅对媒体文件计数且上限提至 200,000（避免 20,000 个非媒体文本文件截断旧媒体基线），`setRules` 原地变更目录/递归/工作流时清理旧 `pending`；`WebhookManager` 校验 `filter.task_id` 且重启用时重置 `failureCount`；`uiBridge` WS 升级捕获非法 URL；`updater.ts` 严格校验 `release.html_url` 防镜像钓鱼跳转。
3. **主进程 IPC、远程上传、画布/试压与 UI 交互全面修复（`src/main/index.ts`、`src/renderer/`）**：
   - `getLocalFileStats` 经 `resolveSafeLocalFilePath` 并返回纯对象 `{ size, atimeMs, birthtimeMs, mtimeMs }`，彻底修复 Electron IPC 丢失 `fs.Stats` Date getter 导致远程上传 100% 崩溃的 P0 漏洞；`transferManager2` 引入 `cancelUploadFile` + `file.cancelled` 全链路中止，消灭删任务/关标签页/Worker 异常后的僵尸上传与 `undefined` 哈希。
   - `KomorebiVisualEditor` 接入异步 `saveHandler`，必须收到后端 `appliedIds` 确认后才更新表单与关闭画布，写入失败或任务刚进入运行态被跳过时保留草稿并弹窗提示；全部编辑态（水印/裁剪/旋转/调色）统一读目标任务并在切任务时重置。
   - `KomorebiPreviewLab` 使用独立 `workingPreset` 试调副本（合并目标任务单文件裁切/打码、保持原目标体积/码率模式），关闭不污染主预设、点「应用试调并返回」才写回。
   - 提升 `Msgbox` `z-index` 至 `1500`（不再被更新/画布弹窗遮挡）；修复 `ServiceBridge` 并发重连失聪与旧 `ws.onclose` 清会话、`isHardwareProbeReady` 校验 `hardwareProbed`、AVI/AMV 回填恢复、`DragFilesOverlay` 远程 `fastStartMode` 抢跑、`addTasks` 跨服切换污染、远程下载 `#`/`?`/`%` 编码与浏览器 `sessionId`、Windows 带引号路径粘贴、监控规则切服竞态、以及放宽 11.2 小时遗留 `maxWorkingDuration` 限制。

---

## 2. 历代版本（`5.43.4`）安全与稳定性深度加固摘要（24 项）
1. **安装器、自动更新器与 Electron 主进程（`config/installer.nsh`、`src/main/updater.ts`、`src/main/index.ts`）**：
   - **安装器进程隔离**：移除 `customInit` 与全局 `taskkill /F /IM ffmpeg.exe / ncmdump.exe`，改在 `customCheckAppRunning` 与 `customUnInstall` 通过 `$INSTDIR` 路径前缀精确结束 Komorebi 自身目录内进程，彻底避免误杀 OBS / HandBrake / yt-dlp 等外部 FFmpeg 任务。
   - **更新器官方优先 + 校验和防伪造**：`checkForUpdates` 优先直连官方 `update.json` 与 GitHub API，防止镜像缓存旧版遮挡官方新版；仅当官方渠道均不可达时回退镜像发现版本，且绝不采信非官方镜像返回的 SHA-256（`.exe` 缺官方校验和时强制 fail-closed 拦截）；新增 `Content-Length` 截断包检测与 `onInstallerLaunchFailed` 启动失败回滚钩子（拉起安装器失败时恢复 `isQuitting`/`blockWindowClose` 并重启后端服务）。
   - **大文件分片上传修复**：`MAX_LOCAL_CHUNK_BYTES` 由 `16 MiB` 提升至 `32 MiB`，修复 ≥1 GB 文件使用 20 MB 分片远程上传必然被主进程截断失败的 P0 问题。
2. **FFmpeg 隐私打码与硬字幕核心（`src/common/komorebiPresets.ts`）**：
   - 修复边缘打码在动态 `crop` 裁小后 `boxblur` 静态半径超限报错（改为动态表达式 `min(radius,min(w,h)/2)`）与 `mosaic` `scale2ref` 错引底图导致拉伸偏移（改为拆分裁剪流自对齐 `scale2ref` + `nullsink`）。
   - 修复硬字幕烧录在 `playbackSpeed !== 1`（含 `trimStart > 0`）时时间轴不同步问题，烧录前后精确重映射 `PTS`。
3. **后端服务、NCM、队列、监控目录（`src/backend/FFBoxService.ts`、`src/backend/watchFolderManager.ts`）**：
   - **NCM 原子独占落盘**：引入 `claimUniqueOutputPath`（`fs.open(..., 'wx')` + 内存占位表）与 `commitStagedFileToClaimedTarget`（同卷临时文件原子 `rename`），彻底杜绝并发 NCM 任务同名互相覆盖成品后误删两份源文件。
   - **NCM 运行令牌与异步启动占位**：为 NCM 引入 `activeNcmRunTokens` 并在 `taskPause`/`taskResume` 正确挂起/唤醒子进程间隙状态；`taskStart` 在 `await readyPromise` 前同步占位 `startingTaskIds` 且 `queueAssign` 计入该占位，杜绝快速连点或启动窗口并发超发；`concatMediaFiles` 按目标容器（`.webm`/`.mp3`/`.flac`/`.wav`/`.ogg`/`.opus` 等）动态选择兼容音视频编码器；`mergeUploaded` 在存在其他 `initializing` 远程任务时保留共享去重分片。
   - **监控目录跨轮分页游标**：`WatchFolderManager` 为每条规则维护持久扫描游标（`dirQueue` + `currentDir.index` + `cycleSeenKeys`），超过 20,000 条目的超大目录在后续轮次接续扫描永不饿死尾部文件；`pending` 文件每轮复检并在整轮扫描完成后才清理；移除 `processedFingerprints` 误驱逐在盘存活文件的 FIFO 逻辑防止死循环重压，并新增 `rulesGeneration` 并发守卫。
4. **前端上传、多选画布保存与状态同步（`src/renderer/`）**：
   - **多文件远程上传确定性收尾**：移除易竞态的 `taskUpdateHandler`，改为基于 `mergeUploaded` Promise 与 `uploadFiles` 活跃兄弟计数决定性调用 `setUploadStatus(taskId, false)`；切片 `toExactArrayBuffer` 防止非 0 `byteOffset` 数据错位；补齐 `/api/v1/upload/check/` HTTP 状态校验与 `ts2` 无空闲 Worker 时不丢分片索引；`multiInput` 改为先 `await setParameters` 再启动 `addUploadTask` 并锁定捕获的 `server`。
   - **多选任务画布编辑精确保存**：新增 `appStore.applyKomorebiPerFileEditsToTask`，`KomorebiVisualEditor`、`runBlackBarCropDetect`、`clearCropRect` 与专业工作台移除裁切/打码节点均直接将修改精确写入正在预览的 `targetTaskId`，即使同时选中多个视频任务也绝不丢失新打码、绝不串片污染其他任务；同步修复 `KomorebiVisualEditor` 未改动裁剪时不再覆盖已有 `trim` 与 `removeMask`/清空/比例锁标记 `userModifiedOverlays`。
   - **交互与边界全面收口**：修复自动纠错后 `applyingAutoFix` 吞掉 120ms 实时同步、启动全局预设加载覆盖 AVI/AMV、切选任务残留旧 `cropRect`/`privacyBoxes`、快速切选任务丢弃先发 `metadataRefresh`、`handleQueueCompleted` 含手动暂停任务误触发关机、重连运行中服务未启总进度计时器、过滤态 Shift 连选越界、重试失败任务竞争、极简音频预设残留单声道、监控设置加载失败误放行、以及 `FFmpegLog` 支持 `remux` 切 MKV 修复且仅单选目标时回写全局表单。

---

## 2. 历代版本（`5.43.3`）核心修复摘要（41 项）
1. **FFmpeg 参数生成、滤镜与校验核心（`src/common/`）**：
   - `drawtext` 启用 `:expansion=none` 与双层转义（支持冒号、百分号、单引号与反斜杠）；`loudnorm` + `opus`/`ac3` 自动对齐合法采样率（消除 `libopus` 44.1kHz `-22` 报错）。
   - `hdrToSdr` 在 `zscale` 前自动补齐偶宽高缩放（修复奇数分辨率 `zscale code 1027`）；隐私打码与图片水印 `overlay` 补全 `:format=auto`（保护 10-bit/HDR 链路）及动态 `iw/ih` 边界裁剪。
   - 校验器保留 `audioStreamIndex: 'all'`，封堵 `extraFfmpegArgs` 带流限定符参数（`-c:v`/`-vf`/`-filter:v` 等）及多余位置参数；`proCodec.nativePreset`/`tune`/`profile` 按实际解析编码器白名单校验，防止 GPU→CPU 回退传入非法参数。
   - 修复 `trimStart > 0` 硬字幕时间戳对齐、GIF `playbackSpeed` 生效、AMV 禁 `setpts`、`scaleMode: 'stretch'` 原分辨拉伸、QSV/AMF 10-bit 与 CQP 参数、5 个缺失的 i18n 纠错文案、CLI 导入 `-ss/-t` 相对时长与 `-preset` 归位、以及 `getOutputDuration` / `replaceOutputParams` 单文件裁切/打码隔离。
2. **后端服务、NCM、队列、监控目录与安全边界（`src/backend/`）**：
   - **NCM 1:1 隔离落盘**：逐源 `.ncm` 在独立暂存子目录解包与后处理，彻底消除重名覆盖与误删风险；后处理仅用内部临时名，落盘时仅执行一次自定义命名模板并过滤 Windows 保留设备名；后处理阶段暂停改为挂起等待而非中止，完成后遵守 `deleteFinishedTasks`。
   - **媒体工具增强**：`detectCropBars` 改为归一化 `limit=0.094`（兼容 10-bit/HDR 黑边）；`concatMediaFiles` 重编码回退保留原视频比例/帧率与音轨（无音轨自动补静音）并原子落盘；`extractEmbeddedSubtitles` 兼容 PGS(`.sup`)/DVD/DVB(`.mks`)；`runPreviewEncode` 用真实可用编码器列表并校准 SSIM/PSNR/VMAF；`generateContactSheet` 针对长片启用关键帧抽帧与 HDR 映射。
   - **并发与状态机**：修复 `FFmpegInvoke`/`NcmDumpInvoke` 挂起竞态；`startingTaskIds` 覆盖全启动周期；`scheduleFallbackRetry` 保持占位防 `queueStart` 抢占；`ensureSafeDistinctLocalOutputs` 同步占位防并发覆盖；`setParameters` 跳过运行/暂停中任务；2-Pass 支持 CBR 并在删/重/改参数时清理；`getMediaFrameInfo` 补超时与删任务强杀；`uiBridge.isRemoteRequest` 严格基于 TCP 对端 IP（杜绝伪造 `Host: localhost` 绕过）；`WatchFolderManager` 按 `rule.id` 隔离指纹，允许同目录多规则独立触发。
3. **Electron 主进程、自动更新器与安装包（`src/main/`、`src/preload/`、`config/installer.nsh`）**：
   - 修复 `requestWithElectronNet` 首包/结束事件竞态（缓冲早期分片与状态锁存），补全响应后超时/中止透传与写流背压；修复 `verifyFileDigest` 对 Base64 SHA-512 误调用 `.toLowerCase()` 导致合法校验必败的 P0 漏洞。
   - `checkForUpdates` 支持镜像加速前缀并显式拒绝非法镜像地址；Windows 安装器改走 `shell.openPath`（支持 UAC 提权，避免 `spawn EACCES`）且确认启动成功后再退出应用；`config/installer.nsh` 安装/卸载前自动清理残留 `KomorebiService.exe`/`ffmpeg.exe`/`ncmdump.exe`。
   - 修复 Windows 睡眠动作（替换有缺陷的 `rundll32 SetSuspendState` 为 System32 PowerShell `Application.SetSuspendState`）；加强 `openFile`/`revealInFolder`/`getLocalFileChunk`/`localConfig` UNC 与设备路径拦截；修复 `preload` 静态冻结的 `zoomLevel` getter、`createService` 超时处理与 `downloadMap` 同 URL 队列冲突。
4. **前端状态、上传、弹窗与深色模式（`src/renderer/`）**：
   - 修复 `appStore.hydrateKomorebiProfiles()` 漏 `await` 导致自定义方案重启后始终无法加载的 P0 问题；批量/全量应用预设保留各目标任务各自的裁切/打码；拖入跨工作流文件不再污染原选中任务。
   - `serviceBridge` 为试压/拼接/字幕/雪碧图等长耗时接口配置专用超时；修复 `transferManager2.ts` `hasOtherUploadTask` 计入自身导致远程上传任务卡在初始化状态的 P0 缺陷。
   - 修复画布编辑器 `totalDur` 异步更新防 30s 截断、水印位置/字号 WYSIWYG 比例、A/B 试压 2×/4× 缩放分屏线对齐、`KomorebiNormalView` 切任务防覆盖 AVI/AMV 参数、`FFmpegLog` 按工作流分支修复、`UpdateDialog` `formatSize` 参数与 `Msgbox` 按钮类型、`LocalSettings` 监控规则保预设/加递归、以及全界面剩余深色模式对比度修复。

---

## 2. 历代基线（`5.43.2`）核心修复摘要
1. **画布 1:1 坐标对齐与旋转/竖屏视频修复**：
   - `getKomorebiMediaHints` 解析 `displaymatrix` 旋转角度并在 ±90°/±270° 时输出真实显示宽高（同时保留 `codedVideoWidth`/`codedVideoHeight`）。
   - `extractPreviewFrame` 与 `detectCropBars` 通过 FFmpeg `showinfo` 直接回传解码自动旋转后的真实帧宽高作为唯一真值。
   - `KomorebiVisualEditor.vue` 改用 `ResizeObserver` 精确拟合 `.ve-stage` 像素盒（`object-fit: fill`），彻底消除竖屏/4:3/21:9 内部留白导致的裁剪与打码偏移；打码/裁剪页保持源方向避免旋转错位；弹窗 `<Teleport to="body">` + `z-index: 1200` 消除左上角图标遮挡。
   - `detectCropBars` 改为 `cropdetect=limit=16:round=2:reset=0`，`parseCropDetectOutput` 改用去暗场异常值的保守包络边界盒算法。
2. **HDR 预览映射 + 5 秒试压实验室全面修复**：
   - `extractPreviewFrame` 与 `runPreviewEncode`（`before.jpg` 及保留 HDR 时的 `after.jpg`）自动应用 `getKomorebiHdrToSdrFilter`（`zscale+tonemap`）并在异常素材时优雅降级；画布头部新增 HDR 映射开关。
   - 修复内置 SVT-AV1 v4.1.0 在 VBR/CBR/目标体积模式同时传 `-b:v` 与 `-maxrate` 报 `-22 Invalid argument` 的问题（改为 `-b:v` + `-svtav1-params rc=1/2`，严禁与 `-maxrate` 同传）。
   - 修复 `KomorebiPreviewLab.vue` 向接收字节的 `formatSize()` 多除 `1024` 导致体积缩小 1024 倍的问题，并按实际截取时长推算全片体积；修复顶部标签/底部缩放条裁切、重复红框弹窗与左上角图标遮挡。
3. **GIF & AMV 隐私打码全支持**：
   - 抽出共享的源空间隐私打码构建器，GIF 导出（`palettegen`/`paletteuse` 前）与 AMV 导出均完整支持 `solid`/`blur`/`mosaic` 隐私遮挡（GIF 同步支持裁剪/旋转/调色/HDR 映射），彻底消除隐私泄露。
4. **深色模式主题变量重塑**：
   - 在 `theme.css` 为 `.themeLight` 与 `.themeDark` 补全 `--22`/`--44`/`--55`/`--bg88`/`--bg85`/`--bg80` 与高对比度语义变量（`--primaryText`、`--warn*`、`--ok*`、`--tip*`、`--danger*`、`--badgePurple*`），全面升级体检医生、画布编辑器、试压实验室、主面板与 X-Ray 药丸在深色模式下的可读性。
5. **后端数据安全、并发队列、远程上传、监控文件夹与自动更新**：
   - **NCM 安全**：仅按文件粒度删除已确认成功落盘（体积 > 0）的源 `.ncm`；部分失败保留失败源文件并标错；`moveFileSafe` 异常时置 `TaskStatus.error` 并释放队列。
   - **队列与并发**：`queueAssign` 异步 `taskResume` 同步占位防止 `maxThreads=1` 并发超额；`taskDelete` 后立即 `queueAssign()` + `storeUnfinishedTask()`；`taskStart` 在 `mkdir` / `ensureSafeDistinctLocalOutputs` 后二次校验状态防止孤儿 FFmpeg 进程；切服期间预设同步捕获 `targetServer` 防串改。
   - **远程队列与上传**：未完成任务持久化保留 `remoteTask` 标记并在重启时按缓存校验恢复；`mergeUploaded` 失败返回 HTTP 500 并将任务置 `error`，前端 `transferManager2.ts` `await` 合并结果后再标完成。
   - **监控文件夹**：遍历跳过已处理文件防止第 1001 个新文件被旧文件挤掉；`markExistingFilesAsSeen` 同步递归规则与深度；原样重保存规则不重建基线、不吞 `pending` 新文件；连续失败 3 次发送错误通知。
   - **自动更新**：优先读取零限流静态 `releases/latest/download/update.json`，兜底回退 GitHub REST API 并支持 ETag `304` 缓存；精确识别 HTTP 403 限流头 `X-RateLimit-Remaining: 0` / `X-RateLimit-Reset`，展示预计恢复时间、暂停自动重试并区分检查/下载错误来源。

---

## 2. 历代架构演进速览

- **`5.43.0` / `5.43.1`**：Komorebi Studio（体检医生、三段式学习桥梁、5 秒 A/B 对比实验室、真 2-Pass 与专业滤镜、监控文件夹与全能工具）、可视化画布编辑器、5 标签专业工作台、全链路实时生效统一、GPU 2 并发探针与并发硬编上限、关机倒计时撤销、NCM 未完成持久化。
- **`5.41.0`**：9 视频场景 + 4 音频场景体系、自定义方案管理（Profiles）、渐进式进阶自定义 + `komorebiValidator.ts` 前后端自动纠错、GitHub Releases 自动更新。
- **`5.40.3`**：Electron 主进程/Preload/CSP 安全加固、`uiBridge` 仅监听 `127.0.0.1` + `KOMOREBI_IPC_TOKEN` + `resolveSafeUploadPath`、Webhook SSRF 防护、GPU 实机探针与零拷贝多级回退链、独立体积预测模型 `komorebiEstimator.ts`、AVI/AMV 质量梯度与自适应音频码率。

---

## 3. 验证命令与协作规范

在项目根目录（Windows PowerShell 5.1，不使用 `&&`）：

```powershell
.\node_modules\.bin\tsc.cmd --noEmit
node scripts/test-komorebi-v5432-fixes.mjs
node scripts/build-frontend.mjs
node scripts/build-backend.mjs
.\node_modules\.bin\electron-builder.cmd
```

### 防踩坑提醒
1. **Shell 规范**：本机为 Windows PowerShell 5.1，使用 `;` 分隔命令并检查 `$LASTEXITCODE`；直接调用 `node` 与 `.\node_modules\.bin\*.cmd`。
2. **编辑粒度**：每轮仅编辑 1–2 个文件，保持小步提交工具调用。
3. **保留未跟踪的本地实验文件**：以下目录/文件切勿提交、删除或重构：
   - `android/`
   - `_codex_archive/`
   - `scripts/monitor-komorebi-android.ps1`
   - `start-adb-monitor.bat`
   - `release/Komorebi_Android_0.1.3-alpha_debug_arm64-v8a.apk`
4. **编码规范**：全部源码与文档使用 UTF-8（无 BOM），PowerShell 读取中文请加 `-Encoding UTF8`。
