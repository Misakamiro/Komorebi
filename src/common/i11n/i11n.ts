import zhCN from './zh-CN';
import enUS from './en-US';
import jaJP from './ja-JP';

export type LanguageCode = 'zh-CN' | 'en-US' | 'ja-JP';

export const languageOptions: { value: LanguageCode; caption: string }[] = [
	{ value: 'zh-CN', caption: '简体中文' },
	{ value: 'en-US', caption: 'English' },
	{ value: 'ja-JP', caption: '日本語' },
];

export interface I11n {
	service: {
		功能限制_暂停转码: (taskName: string, byFrontend: boolean, reason: 'media' | 'working') => string;
		功能限制_不能继续: (taskName: string, byFrontend: boolean, reason: 'media' | 'working', pid: number) => string;
		功能限制_任务数上限: (maxTaskCount: string | number, byFrontend: boolean) => string;
		功能限制_滤镜图节点数上限: (maxNodeCount: string | number) => string;
	},
	ffmpeg: {
		文件不存在: string;
		内存或显存不足: string;
		无硬件解码设备_nvenc: string;
		硬件解码错误回退软件_nvenc: string;
		硬件编码器不存在: string;
		硬件编码器初始化失败_amd: string;
		复用器不支持某编码: (codecName: string) => string;
		编码无法识别: string;
		移动文件信息到文件头: string;
		编码器输出参数设置有误: string;
		输入文件无法识别: string;
		权限不足: string;
		外存已满: string;
		无法原地编辑: string;
	},
	frontend: {
		settings: {
			title: string;
			language: string;
			dataRadix: string;
			colorTheme: string;
			animationSpeed: string;
			taskListPerformance: string;
			light: string;
			dark: string;
			system: string;
			animationDefault: string;
			animationFast: string;
			animationSlow: string;
			enableVirtualTaskList: string;
			fullRenderTaskList: string;
			useVirtualTaskListDesc: string;
			autoCheckUpdate: string;
			autoCheckUpdateOn: string;
			autoCheckUpdateOff: string;
			softwareUpdate: string;
			updateMirror: string;
			updateMirrorPlaceholder: string;
			updateMirrorHint: string;
			maxConcurrency: string;
			preserveUnfinished: string;
			preserveUnfinishedOn: string;
			preserveUnfinishedOff: string;
			postQueueAction: string;
			postQueueNone: string;
			postQueueNotify: string;
			postQueueOpenOutput: string;
			postQueueSleep: string;
			postQueueShutdown: string;
			gpuEncoders: string;
			reprobeGpu: string;
			reprobingGpu: string;
			noGpuDetected: string;
		},
		queueToolbar: {
			addFiles: string;
			startQueue: string;
			pauseQueue: string;
			filterAll: string;
			filterActive: string;
			filterFinished: string;
			filterError: string;
			retryFailed: string;
			clearFinished: string;
			concurrencyBadge: (n: number) => string;
			revealInFolder: string;
			savedPct: (pct: string) => string;
			grownPct: (pct: string) => string;
			queueDoneTitle: string;
			queueDoneBody: (finished: number, failed: number) => string;
			powerCountdownTitle: (action: string) => string;
			powerCountdownDesc: (action: string, seconds: number) => string;
			cancelPowerAction: string;
			sleepWord: string;
			shutdownWord: string;
		},
		updater: {
			checkNow: string;
			checking: string;
			upToDate: (version: string) => string;
			available: (version: string) => string;
			downloading: (percent: string) => string;
			downloaded: (version: string) => string;
			error: (msg: string) => string;
			downloadBtn: string;
			cancelBtn: string;
			installNow: string;
			openPortableFolder: string;
			openReleasePage: string;
			skipVersion: string;
			later: string;
			currentVersion: string;
			latestVersion: string;
			releaseNotesTitle: string;
			installModeInstaller: string;
			installModePortable: string;
			badgeAvailable: (version: string) => string;
			confirmBusyTasks: (count: number) => string;
		},
		about: {
			title: string;
			philosophyTitle: string;
			philosophyBody: string[];
			creditsTitle: string;
			credits: {
				name: string;
				url: string;
				description: string;
			}[];
		},
		menuCenter: {
			settings: string;
			about: string;
		},
		appMenu: {
			showEnvironmentInfo: string;
			sourceNotice: string;
			ffboxProject: string;
			ncmdumpProject: string;
			ffmpegProject: string;
			exit: string;
			tasks: string;
			addTasksFromFiles: string;
			addTasksFromFilesTip: string;
			addTasksFromText: string;
			addTasksFromTextTip: string;
			allTaskActions: string;
			stop: string;
			deleteFinished: string;
			deleteIdle: string;
			resetErrors: string;
			selectedTaskActions: string;
			startNow: string;
			queueStartSelected: string;
			stopOrReset: string;
			delete: string;
			startQueue: string;
			pauseQueue: string;
			view: string;
			zoomIn: string;
			zoomOut: string;
			resetZoom: string;
			infoCenter: string;
			transferCenter: string;
			menuCenter: string;
			stoppedTasks: (count: number) => string;
			deletedTasks: (count: number) => string;
			resetTasks: (count: number) => string;
		},
		dialogs: {
			exitTitle: string;
			exitContent: (count: number) => string;
			exitConfirm: string;
			exitCancel: string;
			welcome: (version: string) => string;
		},
		ffmpegGuide: {
			checkingTitle: string;
			checkingText: string;
			missingTitle: string;
			missingTip: string;
			stepDownload: string;
			stepWindowsPath: string;
			stepUnixPath: string;
			stepSameDir: string;
			stepMacDir: (path: string) => string;
			restart: (target: string) => string;
			currentOs: string;
		},
		dragDrop: {
			ncmInputs: (prefix: string, count: number) => string;
			inputs: (prefix: string, count: number, mode: 'multiInput' | 'multiTask') => string;
			textPaths: string;
			createTask: string;
			batchTaskMode: string;
			multiInputMode: string;
			fastStart: string;
			status: (enabled: boolean) => string;
			autoSwitched: (workflow: string) => string;
			noSupportedInputs: string;
			noCommonWorkflow: string;
		},
		komorebi: {
			workflows: {
				videoCompress: string;
				audioConvert: string;
				remux: string;
				ncm: string;
			};
			workflowGuard: {
				blocked: (workflow: string, reason: string) => string;
				ncmOnly: string;
				ffmpegOnly: string;
				audioCannotVideo: string;
				ncmCannotFfmpeg: string;
				unsupportedExtension: (extension: string) => string;
			};
			hints: {
				noInput: string;
				hasVideoAudio: string;
				hasVideo: string;
				hasAudio: string;
				unknown: string;
			};
			fields: {
				scene: string;
				encoder: string;
				hardwareEncoder: string;
				quality: string;
				container: string;
				aspectRatio: string;
				resolution: string;
				frameRate: string;
				gifFps: string;
				encodeSpeed: string;
				audioTrack: string;
				externalAudio: string;
				externalAudioFile: string;
				outputDir: string;
				outputName: string;
				targetFormat: string;
				targetContainer: string;
				qualityPreset: string;
				convertFormat: string;
			};
			options: {
				sceneAnime: string;
				sceneScreen: string;
				sceneLive: string;
				qualityHigh: string;
				qualityBalanced: string;
				qualitySmall: string;
				qualityTiny: string;
				aspectSource: string;
				aspectStandard: string;
				resolutionSource: string;
				resolutionAboveSource: (resolution: string) => string;
				resolutionReadingSource: string;
				frameRateSource: string;
				frameRateAuto: string;
				frameRateLimited: (fps: number) => string;
				frameRateAboveSource: (fps: string) => string;
				gifFpsAuto: string;
				gifFpsLimited: (fps: number) => string;
				encodeSpeedFast: string;
				encodeSpeedBalanced: string;
				encodeSpeedLow: string;
				hardwareEncoderAuto: string;
				hardwareEncoderNvidia: string;
				hardwareEncoderIntel: string;
				hardwareEncoderAmd: string;
				hardwareEncoderCpu: string;
				hardwareEncoderUnavailable: string;
				hardwareEncoderDetected: string;
				keepSourceAudio: string;
				muteVideo: string;
				useExternalAudio: string;
				noExternalAudio: string;
				addExternalAudio: string;
				audioLossless320: string;
				audio192: string;
				audio128: string;
				audio64: string;
				ncmAuto: string;
				ncmCopy: string;
				ncmStandard: string;
				ncmSmall: string;
				recursive: string;
				deleteSource: string;
			};
			placeholders: {
				externalAudio: string;
				outputToSourceDir: string;
				outputToSourceRoot: string;
				videoOutputName: string;
				audioOutputName: string;
				remuxOutputName: string;
				ncmOutputName: string;
			};
			estimate: {
				waiting: string;
				unknown: string;
				summary: (output: string, source: string, ratioText: string) => string;
				actualSummary: (output: string, source: string, ratioText: string) => string;
				shrink: (rate: string) => string;
				grow: (rate: string) => string;
				flat: string;
				actualShrink: (rate: string) => string;
				actualGrow: (rate: string) => string;
				actualFlat: string;
			};
			notes: {
				cpuFallback: string;
				sizeGrowWarning: string;
				remux: string;
				ncm: string;
			};
			actions: {
				choose: string;
				setGlobal: string;
				applySelected: string;
			};
			scenes: {
				general: string;
				anime: string;
				screen: string;
				live: string;
				cinema: string;
				social: string;
				lecture: string;
				archive: string;
				mastering: string;
			};
			sceneHints: {
				general: string;
				anime: string;
				screen: string;
				live: string;
				cinema: string;
				social: string;
				lecture: string;
				archive: string;
				mastering: string;
			};
			audioScenes: {
				music: string;
				lossless: string;
				voice: string;
				compact: string;
			};
			profiles: {
				label: string;
				defaultPreset: string;
				customGroup: string;
				saveAs: string;
				update: string;
				rename: string;
				remove: string;
				resetDefault: string;
				exportAll: string;
				importJson: string;
				namePlaceholder: string;
				descPlaceholder: string;
				saveDialogTitle: string;
				renameDialogTitle: string;
				importDialogTitle: string;
				importPlaceholder: string;
				confirmSave: string;
				confirmCancel: string;
				savedMsg: (name: string) => string;
				updatedMsg: (name: string) => string;
				deletedMsg: (name: string) => string;
				importedMsg: (count: number) => string;
				importFailedMsg: string;
				exportedMsg: string;
			};
			advanced: {
				toggleShow: string;
				toggleHide: string;
				modifiedCount: (count: number) => string;
				reset: string;
				rateControl: string;
				rateControlAuto: string;
				rateControlCrf: string;
				rateControlVbr: string;
				rateControlTargetSize: string;
				targetSizeMB: string;
				customCrf: string;
				targetBitrate: string;
				pixelFormat: string;
				pixelFormatAuto: string;
				pixelFormat8bit: string;
				pixelFormat10bit: string;
				rotate: string;
				rotateNone: string;
				rotate90: string;
				rotate180: string;
				rotate270: string;
				flip: string;
				flipNone: string;
				flipH: string;
				flipV: string;
				playbackSpeed: string;
				audioStream: string;
				audioStreamAuto: string;
				burnSubtitle: string;
				burnSubtitleNone: string;
				burnSubtitleEmbedded: string;
				burnSubtitleExternal: string;
				embeddedSubtitleIdx: string;
				externalSubtitlePath: string;
				previewCmdShow: string;
				previewCmdHide: string;
				copyCmd: string;
				copiedCmd: string;
				scaleMode: string;
				scaleModePad: string;
				scaleModeCrop: string;
				scaleModeStretch: string;
				customWidth: string;
				customHeight: string;
				customResolution: string;
				hdrToSdr: string;
				deinterlace: string;
				keyintMode: string;
				keyintAuto: string;
				keyintShort: string;
				keyintStandard: string;
				keyintLong: string;
				audioCodec: string;
				audioCodecAuto: string;
				audioCodecCopy: string;
				audioBitrate: string;
				audioBitrateAuto: string;
				audioChannels: string;
				audioChannelsSource: string;
				audioChannelsMono: string;
				audioChannelsStereo: string;
				audioChannels51: string;
				audioSampleRate: string;
				audioSampleRateSource: string;
				audioLoudnorm: string;
				volumeDb: string;
				subtitleMode: string;
				subtitleAuto: string;
				subtitleCopy: string;
				subtitleNone: string;
				keepMetadata: string;
				faststart: string;
				trimStart: string;
				trimEnd: string;
				trimPlaceholder: string;
				extraFfmpegArgs: string;
				extraArgsPlaceholder: string;
				audioScene: string;
			};
			corrections: {
				title: (count: number) => string;
				containerVideoCodec: (p: Record<string, any>) => string;
				amvRequiresAudio: () => string;
				gifNoAudio: () => string;
				pixelFormat10BitFallback: (p: Record<string, any>) => string;
				crfClamped: (p: Record<string, any>) => string;
				videoBitrateClamped: (p: Record<string, any>) => string;
				customDimensionAdjusted: (p: Record<string, any>) => string;
				h264HwResolutionExceeded: () => string;
				containerAudioCodec: (p: Record<string, any>) => string;
				audioCopyWithFilters: (p: Record<string, any>) => string;
				opusSampleRateAligned: (p: Record<string, any>) => string;
				audioBitrateClamped: (p: Record<string, any>) => string;
				audioSampleRateClamped: (p: Record<string, any>) => string;
				audioChannelsClamped: (p: Record<string, any>) => string;
				subtitleContainerUnsupported: (p: Record<string, any>) => string;
				trimStartInvalid: (p: Record<string, any>) => string;
				trimEndInvalid: (p: Record<string, any>) => string;
				trimStartExceedsDuration: (p: Record<string, any>) => string;
				trimEndClamped: (p: Record<string, any>) => string;
				trimEndBeforeStart: () => string;
				extraArgsSanitized: (p: Record<string, any>) => string;
				volumeDbClamped: (p: Record<string, any>) => string;
				playbackSpeedClamped: (p: Record<string, any>) => string;
				targetSizeClamped: (p: Record<string, any>) => string;
				targetSizeLowBitrate: (p: Record<string, any>) => string;
				hardsubUnsupported: (p: Record<string, any>) => string;
				externalSubtitleInvalidExt: (p: Record<string, any>) => string;
				hardsubDisablesSoftsub: () => string;
				twoPassDisabled: () => string;
				baselineNoBframes: () => string;
				proPixFmtCpuFallback: (p: Record<string, any>) => string;
				hdrToSdrColorTags: () => string;
				multiAudioContainerCap: (p: Record<string, any>) => string;
			};
		},
		applicationMenu: {
			编辑: string;
			撤销: string;
			重做: string;
			剪切: string;
			复制: string;
			粘贴: string;
			删除: string;
			全选: string;
		},
	},
}

let currentLanguage: LanguageCode = 'zh-CN';
const languageMap = {
	'zh-CN': zhCN,
	'en-US': enUS,
	'ja-JP': jaJP,
} as Record<LanguageCode, I11n>;

export function setLanguage(language: string | undefined): LanguageCode {
	if (language && language in languageMap) {
		currentLanguage = language as LanguageCode;
	}
	return currentLanguage;
}

export function getLanguage(): LanguageCode {
	return currentLanguage;
}

export default new Proxy({} as I11n, {
	get(_, key) {
		return (languageMap[currentLanguage] as any)[key];
	}
});
