import { getLanguage, type LanguageCode } from './i11n/i11n';

export interface KomorebiStudioI18n {
	doctor: {
		badge: string;
		whyButton: string;
		hideWhyButton: string;
		scanningCrop: string;
		cropFound: (w: number, h: number, pct: number) => string;
		cropNone: string;
		cropAppliedBadge: (w: number, h: number, x: number, y: number) => string;
		clearCrop: string;
		appliedToast: string;
		items: Record<string, string | ((p: Record<string, any>) => string)>;
		actions: Record<string, string>;
	};
	failureDoctor: {
		header: string;
		matchedLabel: string;
		fixing: string;
		fixedAndRetrying: string;
		subtitleConverted: (enc: string) => string;
		texts: Record<string, string>;
		actions: Record<string, string>;
	};
	previewLab: {
		openBtn: string;
		title: string;
		subtitle: string;
		startTime: string;
		clipLen: string;
		enableVmaf: string;
		runBtn: string;
		running: string;
		beforeLabel: string;
		afterLabel: string;
		zoomLabel: string;
		projectedSize: string;
		sourceSize: string;
		encodeSpeedMs: (ms: number) => string;
		verdictExcellent: string;
		verdictGood: string;
		verdictFair: string;
		verdictSoft: string;
		sharperBtn: string;
		smallerBtn: string;
		closeBtn: string;
		needVideoTask: string;
	};
	proFilters: {
		twoPass: string;
		deband: string;
		denoise: string;
		sharpen: string;
		strengthNone: string;
		strengthLight: string;
		strengthStrong: string;
		audioStreamAll: string;
		audioOffsetMs: string;
		audioDenoise: string;
		audioTrimSilence: string;
		audioFadeSec: string;
		watermarkMode: string;
		wmNone: string;
		wmText: string;
		wmImage: string;
		wmBlur: string;
		wmTextInput: string;
		wmImagePath: string;
		wmPosition: string;
		posTopLeft: string;
		posTopRight: string;
		posBottomLeft: string;
		posBottomRight: string;
		posCenter: string;
		wmBlurArea: string;
	};
	powerTools: {
		importCliBtn: string;
		importCliPrompt: string;
		importCliSuccess: (count: number) => string;
		importCliEmpty: string;
		concatBtn: (count: number) => string;
		concatSuccess: (mode: string, file: string) => string;
		extractSubsBtn: string;
		extractSubsSuccess: (count: number) => string;
		extractSubsNone: string;
		contactSheetBtn: string;
		contactSheetSuccess: (file: string) => string;
		busyWorking: string;
	};
	watchFolder: {
		title: string;
		desc: string;
		addRule: string;
		watchDir: string;
		outputDir: string;
		profile: string;
		defaultProfile: string;
		enabled: string;
		remove: string;
		choose: string;
		sameDirError: string;
		saved: string;
		empty: string;
	};
}

const zhCN: KomorebiStudioI18n = {
	doctor: {
		badge: '源文件智能体检',
		whyButton: '为什么？',
		hideWhyButton: '收起原理',
		scanningCrop: '正在抽样检测画面黑边…',
		cropFound: (w, h, pct) => `检测到黑边！已自动裁切为 ${w}×${h}（去除约 ${pct}% 冗余黑边）`,
		cropNone: '未检测到明显黑边，画面已是满屏。',
		cropAppliedBadge: (w, h, x, y) => `已裁切黑边：${w}×${h} (+${x},+${y})`,
		clearCrop: '恢复不裁切',
		appliedToast: '已一键应用体检建议',
		items: {
			hdrWashoutTitle: '检测到 HDR 高动态范围视频，直接压 8-bit 可能发灰泛白',
			hdrWashoutDetail: '当前目标会输出普通 SDR 8-bit 画面，若不经过色调映射，HDR 色彩在普通屏幕上会显得灰暗失真。',
			hdrWashoutLearn: 'HDR 视频采用 PQ(SMPTE2084) 或 HLG 亮度曲线与 BT.2020 广色域。普通 8-bit 播放器按 BT.709 解读时会丢失高光与饱和度，开启 HDR→SDR（Hable 色调映射）即可自然还原色彩；若设备支持 HDR，也可选 10-bit HEVC 原样保留。',
			interlacedTitle: '检测到隔行扫描视频，直接压制可能出现横纹拉丝',
			interlacedDetail: '源视频为电视/录像机常见的隔行场（TFF/BFF），建议开启去隔行（bwdif）消除运动锯齿。',
			interlacedLearn: '隔行视频每帧交替记录奇数行与偶数行，在现代逐行显示器上运动物体会出现梳状横纹。bwdif 运动自适应去隔行能平滑重建完整画面。',
			upscaleTitle: '注意：目标分辨率高于源视频，放大不会变清晰',
			upscaleDetail: (p) => `源视频高度仅 ${p.srcHeight}p，但目标选择了 ${p.targetHeight}p，强行放大只会浪费码率并显著增大体积。`,
			upscaleLearn: '普通缩放插值无法凭空创造高频细节，把 720p 压成 1080p 或 4K 通常会让文件暴涨 2–4 倍而清晰度毫无提升。建议锁定「保持源分辨率」。',
			remuxOpportunityTitle: '2 秒零损换壳机会：无需重新压制！',
			remuxOpportunityDetail: (p) => `源文件（${p.srcExt}）内的 ${p.vcodec} 编码已完全兼容 ${p.targetContainer}，直接用「转封装」只需几秒且 0 画质损失。`,
			remuxOpportunityLearn: '视频文件由「外壳容器（MP4/MKV/FLV）」和「内部压缩流（H.264/HEVC/AAC）」组成。只需换外壳时直接流复制（-c copy），速度是重压的 50–100 倍且 100% 无损。',
			legacyCodecTitle: '源视频采用老旧高体积编码，极适合 HEVC 瘦身',
			legacyCodecDetail: (p) => `检测到源视频编码为 ${p.codec}，改用 HEVC 均衡档通常可在肉眼无损前提下缩小 50%–80% 体积。`,
			legacyCodecLearn: '早期编码（MPEG-2/MJPEG/WMV/ProRes）压缩效率远低于现代 HEVC/AV1。升级为 HEVC 能大幅节省硬盘与上传带宽。',
			animeSceneTitle: '检测到 10-bit 24fps 动画特征，推荐「动画/二次元」场景',
			animeSceneDetail: '动画场景针对平面色块与细线条优化了心理视觉参数，可减少暗部色带与边缘振铃。',
			animeSceneLearn: '二次元画面含大量渐变色块与锐利黑线，默认实拍参数容易产生色带（banding）。开启 10-bit + 动画优化参数（aq-mode=3）可在更小体积下保持干净线条。',
			multiAudioTitle: '发现多条音轨',
			multiAudioDetail: (p) => `该文件包含 ${p.count} 条音轨，可在「进阶自定义 → 音轨选择」指定配音语言或保留全部音轨。`,
			multiAudioLearn: 'MKV/MP4 常封装国语/日语/英语等多条音轨，默认仅保留第一条主音轨。按需选择可避免压完变成外语配音。',
			blackBarTitle: '检测到电影宽屏比例，可一键扫描并裁除黑边',
			blackBarDetail: '若画面上下或左右存在黑边，裁除后不仅观感更好，还能避免黑边边缘浪费编码码率。',
			blackBarLearn: '黑边与画面的锋利交界会消耗编码器大量高频比特，且在 21:9/手机宽屏上会导致“四周黑框”。Komorebi 会抽样 5 个时间点安全定位黑边。',
			remuxIncompatibleTitle: '当前转封装目标容器与源编码不兼容，将自动回退重编码',
			remuxIncompatibleDetail: (p) => `源文件的 ${p.streamType} 流无法直接零损装入 ${p.container}；若想极速无损换壳，建议改为 MKV 容器。`,
			remuxIncompatibleLearn: '不同封装容器支持的编码标准不同，MKV 几乎兼容所有主流音视频与字幕流，是万能无损容器。',
		},
		actions: {
			enableHdrToSdr: '一键开启 HDR→SDR',
			keepHdrHevc10: '保留 HDR（10-bit HEVC）',
			enableDeinterlace: '一键开启去隔行',
			lockSourceResolution: '锁定源分辨率',
			switchToRemux: '改用极速转封装',
			useHevcBalanced: '一键改用 HEVC 均衡',
			switchToAnimeScene: '切换至动画场景',
			scanBlackBars: '扫描并裁除黑边',
			switchToMkvRemux: '改用 MKV 无损封装',
		},
	},
	failureDoctor: {
		header: '失败自动排障医生',
		matchedLabel: '关键报错：',
		fixing: '正在自动修复并重试…',
		fixedAndRetrying: '已自动应用修复方案并重新启动任务',
		subtitleConverted: (enc) => `已将外挂字幕从 ${enc.toUpperCase()} 自动转换为 UTF-8 并重试`,
		texts: {
			diskFullTitle: '目标磁盘剩余空间不足',
			diskFullCause: '输出所在盘符空间耗尽，FFmpeg 无法继续写入文件。',
			diskFullSuggestion: '请清理磁盘空间，或将输出目录更换至剩余空间充足的硬盘分区。',
			permissionDeniedTitle: '输出文件被占用或目录无写入权限',
			permissionDeniedCause: '目标文件可能正被播放器占用，或输出路径位于受系统保护的目录（如 C 盘根目录 / Program Files）。',
			permissionDeniedSuggestion: '关闭正在打开该文件的软件，或更换到桌面/其他数据盘目录重试。',
			subtitleEncodingTitle: '外挂字幕编码或格式解析失败',
			subtitleEncodingCause: '外挂字幕可能使用了 GBK / UTF-16 等非 UTF-8 编码，导致 libass 无法正确渲染烧录。',
			subtitleEncodingSuggestion: '点击下方按钮自动生成 UTF-8 副本并立即重试烧录。',
			hwFailedTitle: '显卡硬件编码器初始化或尺寸超限',
			hwFailedCause: '当前驱动、分辨率（如 H.264 硬件超过 4096px）或色深不被本机显卡编码器支持。',
			hwFailedSuggestion: '点击一键切换为 CPU 软件编码重试，画质通常更稳且不受硬件限制。',
			pixelDimTitle: '画面尺寸为奇数或像素格式不兼容',
			pixelDimCause: '目标编码器要求宽高为偶数且像素格式为标准 8-bit YUV420。',
			pixelDimSuggestion: '点击一键锁定安全 8-bit 像素格式与 CPU 编码重试。',
			containerMismatchTitle: '所选容器不支持当前音视频编码组合',
			containerMismatchCause: '容器规范限制了可写入的编码标签（如 MP4 不支持部分冷门编码）。',
			containerMismatchSuggestion: '点击一键切换至兼容性最强的 MKV 容器并重试。',
			corruptTimestampsTitle: '源文件时间戳错乱或部分数据损坏',
			corruptTimestampsCause: '录屏异常中断或下载不完整的视频常出现 DTS 乱序或坏帧。',
			corruptTimestampsSuggestion: '点击一键启用容错参数（忽略坏帧并扩大复用缓冲）重试。',
			inputMissingTitle: '找不到源文件',
			inputMissingCause: '源文件已被移动、重命名、删除，或所在移动硬盘/网络共享已断开。',
			inputMissingSuggestion: '请确认文件仍在原位置后重新拖入任务列表。',
			genericErrorTitle: '转码过程中发生异常',
			genericErrorCause: 'FFmpeg 返回了非零退出码，可展开下方完整日志查看细节。',
			genericErrorSuggestion: '可先尝试一键切换 CPU 兼容模式重试，或检查源文件是否完整。',
		},
		actions: {
			chooseAnotherDir: '更换输出目录',
			fixSubtitleUtf8AndRetry: '一键转 UTF-8 字幕并重试',
			switchCpuAndRetry: '切换 CPU 编码并重试',
			fixSafe8bitAndRetry: '切换安全 8-bit 并重试',
			switchMkvAndRetry: '切换 MKV 容器并重试',
			enableTolerantAndRetry: '开启容错修复并重试',
		},
	},
	previewLab: {
		openBtn: '🔬 试压 5 秒看画质',
		title: '5 秒极速试压 & A/B 画质对比实验室',
		subtitle: '只压 5 秒片段即可直观对比前后画质、客观评分（SSIM/PSNR）与实测推算全片体积',
		startTime: '取样起点 (秒)',
		clipLen: '试压时长',
		enableVmaf: '同时计算 VMAF 感知分（稍慢）',
		runBtn: '开始试压对比',
		running: '正在按当前参数试压并对比画质…',
		beforeLabel: '原片',
		afterLabel: '压制后',
		zoomLabel: '放大镜',
		projectedSize: '实测推算全片体积',
		sourceSize: '源文件体积',
		encodeSpeedMs: (ms) => `试压耗时 ${(ms / 1000).toFixed(1)}s`,
		verdictExcellent: '肉眼几乎无差异（极佳）',
		verdictGood: '细节保留良好（推荐）',
		verdictFair: '轻微压缩痕迹（省空间）',
		verdictSoft: '涂抹较明显（建议调低 CRF）',
		sharperBtn: '觉得偏糊？CRF -2 重试',
		smallerBtn: '体积偏大？CRF +2 重试',
		closeBtn: '满意，返回任务',
		needVideoTask: '请先在左侧选中一个本地视频任务',
	},
	proFilters: {
		twoPass: '2-Pass 两遍精准码控',
		deband: '去色带（Deband）',
		denoise: '画面降噪（hqdn3d）',
		sharpen: '自适应锐化（CAS）',
		strengthNone: '关闭',
		strengthLight: '轻度（推荐）',
		strengthStrong: '强力',
		audioStreamAll: '保留全部音轨（多语种）',
		audioOffsetMs: '音画同步偏移 (ms)',
		audioDenoise: '人声降噪（afftdn）',
		audioTrimSilence: '去除开头静音',
		audioFadeSec: '音频淡入 (秒)',
		watermarkMode: '水印 / 隐私打码',
		wmNone: '关闭',
		wmText: '文字水印',
		wmImage: 'PNG 图片 Logo',
		wmBlur: '指定区域隐私打码',
		wmTextInput: '水印文字内容',
		wmImagePath: '水印图片路径',
		wmPosition: '水印位置',
		posTopLeft: '左上角',
		posTopRight: '右上角',
		posBottomLeft: '左下角',
		posBottomRight: '右下角',
		posCenter: '居中',
		wmBlurArea: '打码区域 (宽:高:X:Y)',
	},
	powerTools: {
		importCliBtn: '📋 导入 FFmpeg 命令',
		importCliPrompt: '请粘贴 FFmpeg 命令行（如 ffmpeg -i in.mp4 -c:v libx265 -crf 20 out.mp4）：',
		importCliSuccess: (count) => `已解析并同步 ${count} 项参数到可视化界面！`,
		importCliEmpty: '未识别到可映射的 FFmpeg 参数',
		concatBtn: (count) => `🔗 无损拼接 (${count} 个选中文件)`,
		concatSuccess: (mode, file) => `拼接完成（${mode === 'copy' ? '极速零损流复制' : '智能统一重编码'}）：${file}`,
		extractSubsBtn: '📝 提取内嵌字幕',
		extractSubsSuccess: (count) => `已提取 ${count} 条内嵌字幕至源目录`,
		extractSubsNone: '当前视频不含可提取的内嵌字幕流',
		contactSheetBtn: '🖼️ 生成 4×4 雪碧预览图',
		contactSheetSuccess: (file) => `已生成视频雪碧预览图：${file}`,
		busyWorking: '处理中…',
	},
	watchFolder: {
		title: '监控文件夹自动转码（运行期间生效）',
		desc: '监控本地目录中的新增视频/音频，文件写入稳定 3 秒后自动按所选方案入队转码。输出目录不得与监控目录重合。',
		addRule: '+ 添加监控规则',
		watchDir: '监控源目录',
		outputDir: '输出目标目录（必填且不能与源目录重合）',
		profile: '套用方案',
		defaultProfile: '当前视频压缩默认参数',
		enabled: '启用',
		remove: '删除',
		choose: '选择',
		sameDirError: '安全拦截：输出目录不能与监控源目录相同或互为子目录（防死循环）',
		saved: '监控文件夹规则已保存并生效',
		empty: '尚未配置监控文件夹规则',
	},
};

const enUS: KomorebiStudioI18n = {
	doctor: {
		badge: 'Media Doctor',
		whyButton: 'Why?',
		hideWhyButton: 'Hide',
		scanningCrop: 'Scanning frames for black bars…',
		cropFound: (w, h, pct) => `Black bars detected! Cropped to ${w}×${h} (~${pct}% borders removed).`,
		cropNone: 'No significant black bars detected.',
		cropAppliedBadge: (w, h, x, y) => `Crop active: ${w}×${h} (+${x},+${y})`,
		clearCrop: 'Clear crop',
		appliedToast: 'Doctor recommendation applied',
		items: {
			hdrWashoutTitle: 'HDR video detected — encoding to 8-bit SDR may look washed out',
			hdrWashoutDetail: 'Your current target outputs standard 8-bit SDR. Without tone-mapping, HDR footage looks gray and desaturated.',
			hdrWashoutLearn: 'HDR footage uses PQ (SMPTE2084) or HLG transfer with BT.2020 wide color gamut. Enabling HDR→SDR (Hable tone-mapping) restores natural colors for SDR screens, or choose 10-bit HEVC to preserve HDR.',
			interlacedTitle: 'Interlaced video detected — may cause combing artifacts',
			interlacedDetail: 'The source uses interlaced fields (TFF/BFF). Enabling bwdif deinterlacing removes motion combing.',
			interlacedLearn: 'Interlaced broadcast/DVD video alternates odd and even scan lines per field. Motion-adaptive bwdif cleanly reconstructs progressive frames.',
			upscaleTitle: 'Target resolution is larger than the source',
			upscaleDetail: (p) => `Source height is ${p.srcHeight}p, while target is ${p.targetHeight}p. Upscaling inflates file size without adding detail.`,
			upscaleLearn: 'Standard scaling cannot invent missing detail; upscaling 720p to 1080p/4K wastes bitrate and multiplies file size. Keep Source resolution for best efficiency.',
			remuxOpportunityTitle: '2-second lossless remux opportunity!',
			remuxOpportunityDetail: (p) => `Your ${p.srcExt} file already uses ${p.vcodec}, which fits directly into ${p.targetContainer} without re-encoding.`,
			remuxOpportunityLearn: 'Remuxing copies compressed streams (-c copy) into a new container in seconds with zero quality loss.',
			legacyCodecTitle: 'Legacy high-bitrate codec detected — great candidate for HEVC',
			legacyCodecDetail: (p) => `Source uses ${p.codec}. Switching to balanced HEVC typically cuts file size by 50%–80%.`,
			legacyCodecLearn: 'Older codecs like MPEG-2, MJPEG, WMV, or ProRes require far more bitrate than modern HEVC/AV1.',
			animeSceneTitle: '10-bit 24fps anime profile detected',
			animeSceneDetail: 'The Anime preset optimizes psychovisual tuning for crisp lineart and banding-free gradients.',
			animeSceneLearn: '10-bit HEVC with aq-mode=3 preserves flat shading and dark gradients at lower bitrates.',
			multiAudioTitle: 'Multiple audio tracks found',
			multiAudioDetail: (p) => `This file contains ${p.count} audio tracks. Choose a specific track or keep all tracks in Advanced settings.`,
			multiAudioLearn: 'MKV/MP4 files often bundle multiple languages; selecting the right track avoids exporting the wrong dub.',
			blackBarTitle: 'Possible letterbox/pillarbox black bars',
			blackBarDetail: 'Scan 5 sample frames to detect and automatically crop away unused black bars.',
			blackBarLearn: 'Sharp black-bar borders waste encoder bits and cause letterboxing on ultrawide displays.',
			remuxIncompatibleTitle: 'Container incompatible with source stream — will auto-transcode',
			remuxIncompatibleDetail: (p) => `${p.streamType} cannot be stream-copied into ${p.container}. Switch to MKV for instant lossless remux.`,
			remuxIncompatibleLearn: 'MKV supports virtually all modern video, audio, and subtitle codecs losslessly.',
		},
		actions: {
			enableHdrToSdr: 'Enable HDR→SDR',
			keepHdrHevc10: 'Keep HDR (10-bit HEVC)',
			enableDeinterlace: 'Enable Deinterlace',
			lockSourceResolution: 'Keep Source Resolution',
			switchToRemux: 'Switch to Lossless Remux',
			useHevcBalanced: 'Use HEVC Balanced',
			switchToAnimeScene: 'Switch to Anime Scene',
			scanBlackBars: 'Scan & Crop Black Bars',
			switchToMkvRemux: 'Use MKV Container',
		},
	},
	failureDoctor: {
		header: 'Auto Failure Doctor',
		matchedLabel: 'Matched error:',
		fixing: 'Applying fix & retrying…',
		fixedAndRetrying: 'Fix applied and task restarted',
		subtitleConverted: (enc) => `Converted subtitle from ${enc.toUpperCase()} to UTF-8 and retrying`,
		texts: {
			diskFullTitle: 'Not enough disk space',
			diskFullCause: 'The destination drive ran out of free space while writing output.',
			diskFullSuggestion: 'Free up disk space or choose another output folder on a drive with space.',
			permissionDeniedTitle: 'File locked or permission denied',
			permissionDeniedCause: 'The target file may be open in a player or the folder is write-protected.',
			permissionDeniedSuggestion: 'Close apps using the file or pick a writable folder.',
			subtitleEncodingTitle: 'External subtitle encoding error',
			subtitleEncodingCause: 'The subtitle file may be encoded in GBK/UTF-16 instead of UTF-8 required by libass.',
			subtitleEncodingSuggestion: 'Click below to auto-convert a UTF-8 copy and retry immediately.',
			hwFailedTitle: 'Hardware encoder limit or init error',
			hwFailedCause: 'The GPU driver, resolution (>4096px for H.264 HW), or bit depth is unsupported.',
			hwFailedSuggestion: 'Switch to CPU software encoding and retry safely.',
			pixelDimTitle: 'Odd dimensions or unsupported pixel format',
			pixelDimCause: 'The target encoder requires even dimensions and standard 8-bit YUV420.',
			pixelDimSuggestion: 'Switch to safe 8-bit CPU mode and retry.',
			containerMismatchTitle: 'Container does not support this codec combination',
			containerMismatchCause: 'Container specification rejected one of the streams.',
			containerMismatchSuggestion: 'Switch to MKV container for maximum compatibility and retry.',
			corruptTimestampsTitle: 'Corrupt timestamps or damaged input packets',
			corruptTimestampsCause: 'Interrupted recordings often have non-monotonous DTS or corrupt frames.',
			corruptTimestampsSuggestion: 'Enable tolerant error-ignore flags & larger muxing queue and retry.',
			inputMissingTitle: 'Source file not found',
			inputMissingCause: 'The input file was moved, deleted, or its drive disconnected.',
			inputMissingSuggestion: 'Verify the file path and add it again.',
			genericErrorTitle: 'Encoding failed unexpectedly',
			genericErrorCause: 'FFmpeg exited with a non-zero error code. Inspect the log below for details.',
			genericErrorSuggestion: 'Try retrying with CPU compatibility mode.',
		},
		actions: {
			chooseAnotherDir: 'Change Output Folder',
			fixSubtitleUtf8AndRetry: 'Convert Subtitle to UTF-8 & Retry',
			switchCpuAndRetry: 'Switch to CPU & Retry',
			fixSafe8bitAndRetry: 'Use Safe 8-bit & Retry',
			switchMkvAndRetry: 'Switch to MKV & Retry',
			enableTolerantAndRetry: 'Enable Tolerant Mode & Retry',
		},
	},
	previewLab: {
		openBtn: '🔬 5s Quality Preview',
		title: '5-Second A/B Visual Quality Lab',
		subtitle: 'Encode a quick 5-second sample to inspect Before vs After pixels, SSIM/PSNR score & projected full size',
		startTime: 'Sample Start (s)',
		clipLen: 'Clip Length',
		enableVmaf: 'Compute VMAF score (slower)',
		runBtn: 'Run 5s Preview',
		running: 'Encoding sample & computing quality metrics…',
		beforeLabel: 'Source',
		afterLabel: 'Encoded',
		zoomLabel: 'Zoom',
		projectedSize: 'Projected Full Size',
		sourceSize: 'Source Size',
		encodeSpeedMs: (ms) => `Encoded in ${(ms / 1000).toFixed(1)}s`,
		verdictExcellent: 'Visually transparent (Excellent)',
		verdictGood: 'Crisp detail preserved (Balanced)',
		verdictFair: 'Noticeable compression (Compact)',
		verdictSoft: 'Soft / blocky (Try lower CRF)',
		sharperBtn: 'Too soft? CRF -2 & Retry',
		smallerBtn: 'Too big? CRF +2 & Retry',
		closeBtn: 'Looks good, Done',
		needVideoTask: 'Select a local video task first',
	},
	proFilters: {
		twoPass: 'True 2-Pass Encoding',
		deband: 'Deband',
		denoise: 'Video Denoise (hqdn3d)',
		sharpen: 'Adaptive Sharpen (CAS)',
		strengthNone: 'Off',
		strengthLight: 'Light (Recommended)',
		strengthStrong: 'Strong',
		audioStreamAll: 'Keep All Audio Tracks',
		audioOffsetMs: 'Audio Sync Offset (ms)',
		audioDenoise: 'Voice Denoise (afftdn)',
		audioTrimSilence: 'Trim Leading Silence',
		audioFadeSec: 'Audio Fade-In (s)',
		watermarkMode: 'Watermark / Privacy Blur',
		wmNone: 'Off',
		wmText: 'Text Watermark',
		wmImage: 'Image Logo Overlay',
		wmBlur: 'Privacy Blur Box',
		wmTextInput: 'Watermark Text',
		wmImagePath: 'Watermark Image Path',
		wmPosition: 'Position',
		posTopLeft: 'Top Left',
		posTopRight: 'Top Right',
		posBottomLeft: 'Bottom Left',
		posBottomRight: 'Bottom Right',
		posCenter: 'Center',
		wmBlurArea: 'Blur Rect (W:H:X:Y)',
	},
	powerTools: {
		importCliBtn: '📋 Import FFmpeg CLI',
		importCliPrompt: 'Paste an FFmpeg command (e.g. ffmpeg -i in.mp4 -c:v libx265 -crf 20 out.mp4):',
		importCliSuccess: (count) => `Mapped ${count} parameter(s) into Komorebi UI!`,
		importCliEmpty: 'No mappable FFmpeg parameters recognized',
		concatBtn: (count) => `🔗 Merge ${count} Selected`,
		concatSuccess: (mode, file) => `Merged (${mode === 'copy' ? 'Lossless Copy' : 'Unified Re-encode'}): ${file}`,
		extractSubsBtn: '📝 Extract Subtitles',
		extractSubsSuccess: (count) => `Extracted ${count} subtitle track(s) next to source`,
		extractSubsNone: 'No extractable embedded subtitle tracks found',
		contactSheetBtn: '🖼️ 4×4 Contact Sheet',
		contactSheetSuccess: (file) => `Generated contact sheet: ${file}`,
		busyWorking: 'Working…',
	},
	watchFolder: {
		title: 'Watch Folders (Active While Running)',
		desc: 'Auto-queues new media dropped into watched folders once file writes stabilize for 3s. Output folder must differ from watch folder.',
		addRule: '+ Add Watch Rule',
		watchDir: 'Watch Source Folder',
		outputDir: 'Output Folder (must differ from source)',
		profile: 'Profile',
		defaultProfile: 'Current Video Compress Defaults',
		enabled: 'Enabled',
		remove: 'Remove',
		choose: 'Browse',
		sameDirError: 'Blocked: Output folder cannot equal or nest inside Watch folder (loop prevention)',
		saved: 'Watch folder rules saved',
		empty: 'No watch folders configured yet',
	},
};

const jaJP: KomorebiStudioI18n = {
	doctor: {
		badge: 'ソース診断ドクター',
		whyButton: 'なぜ？',
		hideWhyButton: '閉じる',
		scanningCrop: '黒帯をサンプリング検出中…',
		cropFound: (w, h, pct) => `黒帯を検出しました！${w}×${h} に自動クロップ（約 ${pct}% 削減）`,
		cropNone: '目立つ黒帯は検出されませんでした。',
		cropAppliedBadge: (w, h, x, y) => `黒帯クロップ中：${w}×${h} (+${x},+${y})`,
		clearCrop: 'クロップ解除',
		appliedToast: '診断のおすすめ設定を適用しました',
		items: {
			hdrWashoutTitle: 'HDR 映像を検出 — 8-bit 出力だと色が白っぽくなる可能性があります',
			hdrWashoutDetail: '現在の出力は標準 SDR 8-bit です。トーンマッピング無しだと HDR 映像がくすんで見えます。',
			hdrWashoutLearn: 'HDR は PQ/HLG と BT.2020 色域を使用します。HDR→SDR（Hable）を有効にするか、10-bit HEVC で HDR を保持してください。',
			interlacedTitle: 'インターレース映像を検出 — 縞模様（コーミング）が出る恐れがあります',
			interlacedDetail: 'ソースがインターレース（TFF/BFF）です。bwdif インターレース解除を有効にすると滑らかになります。',
			interlacedLearn: '動き適応型 bwdif フィルタで奇数・偶数フィールドを自然にプログレッシブ化します。',
			upscaleTitle: '出力解像度がソースより高く設定されています',
			upscaleDetail: (p) => `ソースは ${p.srcHeight}p ですが出力が ${p.targetHeight}p です。拡大しても鮮明にならず容量が増えます。`,
			upscaleLearn: '通常の拡大では精細感は増えずビットレートを浪費します。「元の解像度を維持」がおすすめです。',
			remuxOpportunityTitle: '2秒で無劣化リマックス可能です！',
			remuxOpportunityDetail: (p) => `元の ${p.srcExt}（${p.vcodec}）は ${p.targetContainer} にそのまま収納でき、再エンコード不要です。`,
			remuxOpportunityLearn: 'ストリームコピー（-c copy）なら画質劣化ゼロ・数十倍の速度でコンテナ変換できます。',
			legacyCodecTitle: '旧世代の高容量コーデックを検出 — HEVC 圧縮が効果的です',
			legacyCodecDetail: (p) => `ソースは ${p.codec} です。HEVC 標準設定で容量を 50%〜80% 削減できます。`,
			legacyCodecLearn: 'MPEG-2 や ProRes 等に比べ HEVC は遥かに高い圧縮効率を持ちます。',
			animeSceneTitle: '10-bit 24fps アニメ特徴を検出',
			animeSceneDetail: '「アニメ/二次元」シーンに切り替えると線画とグラデーションが綺麗に保たれます。',
			animeSceneLearn: '10-bit HEVC と aq-mode=3 により暗部のカラーバンディングを抑えられます。',
			multiAudioTitle: '複数の音声トラックを検出',
			multiAudioDetail: (p) => `${p.count} 本の音声トラックがあります。詳細設定でトラック選択または全保持が可能です。`,
			multiAudioLearn: '吹替・原語など複数音声を含む MKV/MP4 で意図しない音声になるのを防ぎます。',
			blackBarTitle: '上下/左右の黒帯を自動検出してクロップできます',
			blackBarDetail: '5 地点のフレームを高速スキャンし、不要な黒帯を安全に除去します。',
			blackBarLearn: '黒帯の境界はビットレートを消費し、ワイド画面で額縁表示になる原因になります。',
			remuxIncompatibleTitle: 'コンテナ非互換のため自動で再エンコードに切り替わります',
			remuxIncompatibleDetail: (p) => `${p.streamType} は ${p.container} に直接コピーできません。無劣化維持なら MKV をお試しください。`,
			remuxIncompatibleLearn: 'MKV はほぼ全ての映像・音声・字幕コーデックを無劣化で格納できます。',
		},
		actions: {
			enableHdrToSdr: 'HDR→SDR を有効化',
			keepHdrHevc10: 'HDR を保持 (10-bit HEVC)',
			enableDeinterlace: 'インターレース解除',
			lockSourceResolution: '元の解像度を維持',
			switchToRemux: '無劣化リマックスへ切替',
			useHevcBalanced: 'HEVC 標準へ切替',
			switchToAnimeScene: 'アニメシーンへ切替',
			scanBlackBars: '黒帯をスキャン＆除去',
			switchToMkvRemux: 'MKV コンテナへ切替',
		},
	},
	failureDoctor: {
		header: 'エラー自動診断ドクター',
		matchedLabel: '検出エラー：',
		fixing: '自動修復して再試行中…',
		fixedAndRetrying: '修復を適用してタスクを再開しました',
		subtitleConverted: (enc) => `字幕を ${enc.toUpperCase()} から UTF-8 へ変換して再試行します`,
		texts: {
			diskFullTitle: 'ディスクの空き容量が不足しています',
			diskFullCause: '出力先ドライブの空き容量が足りず書き込みに失敗しました。',
			diskFullSuggestion: '空き容量を確保するか、別の出力フォルダを指定してください。',
			permissionDeniedTitle: 'ファイルが使用中または書き込み権限がありません',
			permissionDeniedCause: '別アプリで開かれているか、保護されたフォルダに出力しようとしています。',
			permissionDeniedSuggestion: '関連アプリを閉じるか、別の出力先フォルダへ変更してください。',
			subtitleEncodingTitle: '外部字幕の文字コード解析に失敗しました',
			subtitleEncodingCause: 'Shift_JIS / GBK / UTF-16 など UTF-8 以外の文字コードの可能性があります。',
			subtitleEncodingSuggestion: '下のボタンで UTF-8 へ自動変換し、そのまま再試行できます。',
			hwFailedTitle: 'GPU エンコーダの初期化または解像度上限エラー',
			hwFailedCause: 'ドライバや解像度上限（H.264 GPU は 4096px 迄）によりハードウェア処理できませんでした。',
			hwFailedSuggestion: 'CPU ソフトウェアエンコードへ切り替えて安全に再試行できます。',
			pixelDimTitle: '奇数解像度または非対応ピクセル形式',
			pixelDimCause: 'エンコーダが偶数サイズと標準 8-bit YUV420 を要求しています。',
			pixelDimSuggestion: '安全な 8-bit CPU モードに切り替えて再試行できます。',
			containerMismatchTitle: 'コンテナとコーデックの組み合わせが非対応',
			containerMismatchCause: '選択中のコンテナ仕様では該当ストリームを格納できません。',
			containerMismatchSuggestion: '汎用性の高い MKV コンテナに切り替えて再試行できます。',
			corruptTimestampsTitle: 'タイムスタンプ異常またはソース破損',
			corruptTimestampsCause: '録画中断ファイル等で DTS 不整合や破損パケットが検出されました。',
			corruptTimestampsSuggestion: 'エラー無視フラグと大きめのバッファを有効にして再試行できます。',
			inputMissingTitle: 'ソースファイルが見つかりません',
			inputMissingCause: 'ファイルが移動・削除されたか、外付けドライブが切断されています。',
			inputMissingSuggestion: 'ファイルの場所を確認して再度追加してください。',
			genericErrorTitle: 'エンコード中にエラーが発生しました',
			genericErrorCause: 'FFmpeg が異常終了しました。下のログ詳細をご確認ください。',
			genericErrorSuggestion: 'まずは CPU 互換モードでの再試行をお試しください。',
		},
		actions: {
			chooseAnotherDir: '出力フォルダを変更',
			fixSubtitleUtf8AndRetry: '字幕を UTF-8 変換して再試行',
			switchCpuAndRetry: 'CPU エンコードで再試行',
			fixSafe8bitAndRetry: '安全 8-bit モードで再試行',
			switchMkvAndRetry: 'MKV コンテナで再試行',
			enableTolerantAndRetry: '修復モードで再試行',
		},
	},
	previewLab: {
		openBtn: '🔬 5秒画質テスト',
		title: '5秒高速テスト & A/B 画質比較ラボ',
		subtitle: '5秒だけ先にエンコードし、前後スライダー比較・SSIM/PSNR スコア・実測予測サイズを確認できます',
		startTime: '開始位置 (秒)',
		clipLen: 'テスト長',
		enableVmaf: 'VMAF スコアも計算（やや低速）',
		runBtn: '5秒テスト実行',
		running: 'サンプルをエンコードして画質評価中…',
		beforeLabel: '元映像',
		afterLabel: '変換後',
		zoomLabel: '拡大率',
		projectedSize: '実測予測サイズ',
		sourceSize: '元ファイルサイズ',
		encodeSpeedMs: (ms) => `所要時間 ${(ms / 1000).toFixed(1)}秒`,
		verdictExcellent: '肉眼ほぼ無劣化（最高）',
		verdictGood: '高精細を維持（バランス良）',
		verdictFair: '軽微な圧縮感（軽量重視）',
		verdictSoft: 'ぼやけが目立つ（CRF を下げ推奨）',
		sharperBtn: 'ぼやける？CRF -2 で再テスト',
		smallerBtn: 'まだ重い？CRF +2 で再テスト',
		closeBtn: '満足・戻る',
		needVideoTask: '先にローカル動画タスクを選択してください',
	},
	proFilters: {
		twoPass: '2-Pass 高精度エンコード',
		deband: 'バンディング除去 (Deband)',
		denoise: '映像ノイズ除去 (hqdn3d)',
		sharpen: '適応シャープ (CAS)',
		strengthNone: 'オフ',
		strengthLight: '弱（推奨）',
		strengthStrong: '強',
		audioStreamAll: 'すべての音声トラックを保持',
		audioOffsetMs: '音ズレ補正 (ms)',
		audioDenoise: '音声ノイズ除去 (afftdn)',
		audioTrimSilence: '冒頭の無音をカット',
		audioFadeSec: '音声フェードイン (秒)',
		watermarkMode: '透かし / プライバシーぼかし',
		wmNone: 'オフ',
		wmText: 'テキスト透かし',
		wmImage: '画像ロゴ透かし',
		wmBlur: '指定領域ぼかし',
		wmTextInput: '透かしテキスト',
		wmImagePath: 'ロゴ画像パス',
		wmPosition: '配置位置',
		posTopLeft: '左上',
		posTopRight: '右上',
		posBottomLeft: '左下',
		posBottomRight: '右下',
		posCenter: '中央',
		wmBlurArea: 'ぼかし範囲 (W:H:X:Y)',
	},
	powerTools: {
		importCliBtn: '📋 FFmpeg コマンド取込',
		importCliPrompt: 'FFmpeg コマンドラインを貼り付けてください（例: ffmpeg -i in.mp4 -c:v libx265 -crf 20 out.mp4）：',
		importCliSuccess: (count) => `${count} 項目を UI 設定へ反映しました！`,
		importCliEmpty: '認識できる FFmpeg パラメータが見つかりませんでした',
		concatBtn: (count) => `🔗 選択 ${count} 件を無劣化結合`,
		concatSuccess: (mode, file) => `結合完了（${mode === 'copy' ? '無劣化コピー' : '自動再エンコード'}）：${file}`,
		extractSubsBtn: '📝 内蔵字幕を抽出',
		extractSubsSuccess: (count) => `${count} 本の字幕を元フォルダへ抽出しました`,
		extractSubsNone: '抽出可能な内蔵字幕トラックが見つかりません',
		contactSheetBtn: '🖼️ 4×4 サムネ一覧生成',
		contactSheetSuccess: (file) => `コンタクトシートを生成しました：${file}`,
		busyWorking: '処理中…',
	},
	watchFolder: {
		title: '監視フォルダ自動変換（アプリ起動中のみ有効）',
		desc: '指定フォルダの新規ファイルを書き込み完了 3 秒後に自動でキューへ追加します。無限ループ防止のため出力先は別フォルダを指定してください。',
		addRule: '+ 監視ルール追加',
		watchDir: '監視元フォルダ',
		outputDir: '出力先フォルダ（監視元と別パス必須）',
		profile: '適用プロファイル',
		defaultProfile: '現在の動画圧縮設定',
		enabled: '有効',
		remove: '削除',
		choose: '選択',
		sameDirError: '安全ブロック：出力フォルダは監視フォルダと同一または親子関係にできません',
		saved: '監視ルールを保存しました',
		empty: '監視フォルダはまだ設定されていません',
	},
};

const studioI18nMap: Record<LanguageCode, KomorebiStudioI18n> = {
	'zh-CN': zhCN,
	'en-US': enUS,
	'ja-JP': jaJP,
};

export function getKomorebiStudioText(lang?: string): KomorebiStudioI18n {
	const code = (lang && lang in studioI18nMap ? lang : getLanguage()) as LanguageCode;
	return studioI18nMap[code] || zhCN;
}

export function resolveStudioText(
	entry: string | ((p: Record<string, any>) => string) | undefined,
	params?: Record<string, any>,
): string {
	if (!entry) return '';
	return typeof entry === 'function' ? entry(params || {}) : entry;
}
