import { getLanguage, type LanguageCode } from './i11n/i11n';
import {
	defaultKomorebiVideoPreset,
	getKomorebiVideoSceneDefinition,
	type KomorebiVideoPreset,
	type KomorebiVideoScene,
} from './komorebiPresets';

export type KomorebiExperienceMode = 'simple' | 'studio' | 'pro';

export interface KomorebiImpactScore {
	quality: number;       // 1-5
	smallSize: number;     // 1-5
	speed: number;         // 1-5
	compatibility: number; // 1-5
}

export interface KomorebiParamGuide {
	key: string;
	title: string;
	oneLiner: string;
	tuningTip: string;
	whenToUse: string;
	impact: KomorebiImpactScore;
}

export type KomorebiXRayCategory = 'input' | 'hw' | 'video' | 'filter' | 'audio' | 'mux' | 'extra';

export interface KomorebiXRayToken {
	id: string;
	category: KomorebiXRayCategory;
	raw: string;
	fieldKey?: string;
	label: string;
	explain: string;
}

export interface KomorebiPresetDiffItem {
	field: string;
	from: string;
	to: string;
}

interface GlossaryLocalePack {
	modes: {
		simple: string;
		studio: string;
		pro: string;
		simpleTip: string;
		studioTip: string;
		proTip: string;
	};
	coach: {
		quality: string;
		smallSize: string;
		speed: string;
		compatibility: string;
		tuningLabel: string;
		whenLabel: string;
		sceneWhyBtn: string;
		sceneWhyTitle: string;
		diffPrefix: (scene: string, count: number) => string;
		whyFixed: string;
		hideWhy: string;
	};
	xray: {
		title: string;
		subtitle: string;
		clickHint: string;
		categories: Record<KomorebiXRayCategory, string>;
		tokenDesc: Record<string, string>;
	};
	wizard: {
		headline: string;
		subline: string;
		toStudioBtn: string;
		goals: {
			id: string;
			icon: string;
			title: string;
			desc: string;
			tag: string;
		}[];
		platformPresetsTitle: string;
		platforms: {
			id: string;
			label: string;
			desc: string;
		}[];
		appliedNote: (name: string) => string;
	};
	params: Record<string, Omit<KomorebiParamGuide, 'key'>>;
	sceneWhy: Record<KomorebiVideoScene, { summary: string; techPoints: string[] }>;
	correctionWhy: Record<string, string>;
}

const zhCN: GlossaryLocalePack = {
	modes: {
		simple: '🌱 极简',
		studio: '🎛️ 进阶工坊',
		pro: '🔬 专业工作台',
		simpleTip: '快捷目标芯片 + 可视化拖拽工具，零参数门槛',
		studioTip: '完整直观面板 + 可视化画面编辑器 + 参数科普',
		proTip: '5 页签专业编码工作台（专业配方、实时调色预览、底层精调与命令 X 光）',
	},
	coach: {
		quality: '画质细腻',
		smallSize: '体积小巧',
		speed: '转换速度',
		compatibility: '设备兼容',
		tuningLabel: '调参口诀：',
		whenLabel: '适用场景：',
		sceneWhyBtn: '💡 为什么这样配？',
		sceneWhyTitle: '预设背后的编码逻辑',
		diffPrefix: (scene, count) => `相比「${scene}」默认预设已微调 ${count} 项：`,
		whyFixed: '为什么？',
		hideWhy: '收起',
	},
	xray: {
		title: 'FFmpeg 命令 X 光解剖器',
		subtitle: '点击或悬停任意参数胶囊，即刻查看人话解释并高亮对应设置项',
		clickHint: '点此定位左侧对应控件',
		categories: {
			input: '输入/裁剪',
			hw: '硬件加速',
			video: '视频编码',
			filter: '画面滤镜',
			audio: '音频处理',
			mux: '容器封装',
			extra: '附加参数',
		},
		tokenDesc: {
			hwaccel: '启用 GPU 硬件解码或零拷贝显存直通，显著减少 CPU 占用并加快转码。',
			trimStart: '定位输入时间起点（-ss 放在 -i 前可秒级快速定位关键帧）。',
			trimDur: '限定截取输出时长（-t），常用于片段剪辑或 5 秒试压。',
			input: '指定待处理的输入媒体文件或外部音轨。',
			vcodec: '指定视频编码器（如 libx265/hevc_nvenc/libsvtav1），决定压缩率与兼容性。',
			crf: '恒定质量因子（CRF/CQ）：数值越小画质越接近无损、体积越大；反之体积更小。',
			vbr: '目标平均/峰值视频码率（VBR），配合目标体积或平台限速使用。',
			preset: '编码器压缩投入档位：越慢搜索越充分，同画质下体积更小。',
			pixfmt: '像素色彩位深与采样（yuv420p 为通用 8-bit，yuv420p10le 为抗色带 10-bit）。',
			gop: '关键帧间隔（GOP / -g）：数值越大压缩率越高，越小则拖动进度条与剪辑越顺滑。',
			vf: '视频滤镜管线（按顺序执行去隔行、裁切、旋转、倍速、缩放、色调映射、增强与硬字幕）。',
			acodec: '指定音频编码器（copy 为零损直通，aac/opus/flac 对应兼容/高效/无损）。',
			abitrate: '音频目标码率（如 192k 接近 CD 听感，64k Opus 适合语音播客）。',
			af: '音频滤镜链（响度归一化 loudnorm、倍速 atempo、降噪 afftdn、音量增益）。',
			map: '显式选择输入文件中的视频/音轨/字幕流（0:V? 会自动排除专辑封面假视频流）。',
			subtitle: '软字幕流处理策略（copy 保留可切换字幕，-sn 去除软字幕避免与硬字幕重叠）。',
			faststart: '将 MP4 索引头（moov）移至文件最前，网页/微信/手机端可边下载边秒开播放。',
			metadata: '控制是否保留拍摄时间、标题、章节等文件元数据。',
			twoPass: '两遍编码（Pass 1 分析全片复杂度，Pass 2 精准分配比特率，实现严丝合缝的目标体积）。',
			output: '最终生成的输出文件路径。',
		},
	},
	wizard: {
		headline: '你想用这个文件做什么？',
		subline: '选一个目标，Komorebi 会自动为你匹配最科学的编码参数；随时可切到「进阶工坊」查看原理并精调。',
		toStudioBtn: '想看懂并微调这组参数？在进阶工坊中打开 →',
		goals: [
			{ id: 'shrink', icon: '📦', title: '极速瘦身省空间', desc: '画质肉眼几乎无损，体积缩小 50%–75%（HEVC + 硬件加速）', tag: '最常用' },
			{ id: 'social', icon: '💬', title: '发微信 / Discord / B站 / 抖音', desc: '高兼容 H.264 8-bit MP4 + 秒开优化，可选 25MB/50MB 目标体积', tag: '零发灰不黑屏' },
			{ id: 'edit', icon: '✂️', title: '剪辑 / 去黑边 / 加字幕 / 倍速', desc: '快速进入画面裁剪、旋转翻转、硬字幕烧录与 5 秒试压预览', tag: '可视化加工' },
			{ id: 'audio', icon: '🎵', title: '提取音频 / 降噪 / 转 MP3·FLAC', desc: '把视频变成纯音乐，或对播客/录音一键响度归一化与去底噪', tag: '音质无忧' },
			{ id: 'remux', icon: '⚡', title: '2 秒无损换壳（MKV/FLV→MP4）', desc: '不重编码、0 画质损失、速度提升 50 倍直接切换视频格式', tag: '瞬间完成' },
		],
		platformPresetsTitle: '一键套用热门平台规格：',
		platforms: [
			{ id: 'wechat25', label: '微信 / 邮件 ≤25MB', desc: '自动控体积至 25 MB + H.264 MP4' },
			{ id: 'discord10', label: 'Discord 免费 ≤10MB', desc: '自动控体积至 9.5 MB + 720p' },
			{ id: 'douyin', label: '抖音 / 小红书 9:16 竖屏', desc: '1080p 9:16 居中裁切 + 响度归一化' },
			{ id: 'bilibili', label: 'B站 1080p 高画质', desc: 'H.264 高码率 + 60fps + 192k AAC' },
		],
		appliedNote: (name) => `已套用「${name}」推荐参数，可直接点击开始，或切换「进阶工坊」精调`,
	},
	params: {
		scene: {
			title: '场景预设（Scene）',
			oneLiner: '针对不同片源特征（动画/实拍/录屏/网课等）定制的一整套心理视觉编码策略。',
			tuningTip: '先选最贴近片源的场景，再按需微调画质档位或进阶参数。',
			whenToUse: '任何视频压缩的第一步；选对场景能在同等体积下显著提升主观清晰度。',
			impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 4 },
		},
		codec: {
			title: '视频编码器（Codec）',
			oneLiner: '决定视频压缩算法的代际：H.264 最通用，HEVC 省一半空间，AV1 压缩极限更高。',
			tuningTip: '给别人/微信/老电视用选 H.264；自己存档或手机播放选 HEVC；追求极限小体积选 AV1。',
			whenToUse: '在“所有人都能播”与“文件尽量小”之间做权衡时调整。',
			impact: { quality: 5, smallSize: 5, speed: 3, compatibility: 4 },
		},
		hardwareEncoder: {
			title: '硬件编码（NVENC / QSV / AMF）',
			oneLiner: '调用独立显卡或核显专用芯片加速编码，速度比 CPU 快 4–10 倍。',
			tuningTip: '日常压缩强烈推荐「自动」；追求极致小体积发压/收藏选「仅 CPU 软件编码」。',
			whenToUse: '大批量压片、4K 加速时用 GPU；极限码率画质比拼时用 CPU。',
			impact: { quality: 4, smallSize: 3, speed: 5, compatibility: 5 },
		},
		quality: {
			title: '画质档位',
			oneLiner: '一键联动 CRF 质量值与音频码率，从肉眼无损到极限压缩分 4 档。',
			tuningTip: '90% 情况选「均衡推荐」即可；收藏珍贵影片选「高画质」，群聊转发选「小体积」。',
			whenToUse: '不想纠结具体 CRF 数值时的最佳控制项。',
			impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 5 },
		},
		rateControlMode: {
			title: '码率控制模式（CRF / VBR / 目标体积）',
			oneLiner: '决定编码器优先保画质（CRF）、控平均码率（VBR）还是严控文件大小（目标体积 MB）。',
			tuningTip: '日常选「智能/CRF」画质最稳；微信/Discord/网盘限大小时选「目标文件大小 MB」。',
			whenToUse: '有严格文件体积上限，或专业用户需精细控制码率曲线时。',
			impact: { quality: 5, smallSize: 5, speed: 4, compatibility: 5 },
		},
		customCrf: {
			title: '自定义 CRF 质量值',
			oneLiner: '数值越小画质越细腻、体积越大；每加减 6，文件体积大约变化一倍。',
			tuningTip: 'H.264/HEVC 推荐 18–26（18 肉眼无损，23 均衡，28 小体积）；AV1 刻度为 24–42。',
			whenToUse: '用 5 秒试压对比后，按 1–2 步进微调画质与体积平衡点。',
			impact: { quality: 5, smallSize: 5, speed: 4, compatibility: 5 },
		},
		targetSizeMB: {
			title: '目标文件大小（MB）',
			oneLiner: '输入期望体积，Komorebi 自动结合时长、倍速与音轨推算精准视频码率。',
			tuningTip: '开启专家模式「2-Pass 两遍编码」可让最终体积更精准且复杂场景不糊。',
			whenToUse: '微信（25MB）、Discord（10/25MB）、邮箱附件等有硬性上限的场景。',
			impact: { quality: 4, smallSize: 5, speed: 4, compatibility: 5 },
		},
		pixelFormat: {
			title: '色彩位深（8-bit / 10-bit）',
			oneLiner: '10-bit 记录 1024 级色阶（8-bit 为 256 级），能大幅消除暗部与渐变色带。',
			tuningTip: '动画与 HEVC/AV1 收藏推荐 10-bit；发微信/网页/老设备请锁定 8-bit 防绿屏黑屏。',
			whenToUse: '压制二次元动漫、HDR 电影或消除天空渐变断层时开启。',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 3 },
		},
		keyintMode: {
			title: '关键帧间隔（GOP）',
			oneLiner: '每隔多少帧插入一个完整关键帧（I 帧）。',
			tuningTip: '越长体积越小（适合网课/PPT）；越短拖动进度条与剪辑软件预览越跟手（适合剪辑母版）。',
			whenToUse: '导入 Premiere/剪映 卡顿时选「短间隔」；压缩静帧网课时选「长间隔」。',
			impact: { quality: 4, smallSize: 4, speed: 4, compatibility: 4 },
		},
		hdrToSdr: {
			title: 'HDR → SDR 色调映射',
			oneLiner: '把 iPhone/4K 蓝光的 HDR 广色域亮度曲线科学压缩映射为普通屏幕可正常显示的 SDR 色彩。',
			tuningTip: '源视频发灰泛白时立刻勾选它；源视频本身是普通 SDR 时切勿勾选。',
			whenToUse: '将 HDR10 / HLG 手机视频转成普通 MP4 分享给微信/网页/旧显示器。',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 },
		},
		deinterlace: {
			title: '去隔行扫描（bwdif）',
			oneLiner: '消除老电视录播、DVD、DV 摄像机视频中运动物体的水平锯齿横纹。',
			tuningTip: '体检医生检测到 TFF/BFF 隔行场时开启；普通手机/电脑录屏无需开启。',
			whenToUse: '画面中快速移动的人或字幕边缘出现细密横条纹时。',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 },
		},
		burnSubtitleMode: {
			title: '硬字幕烧录（Hardsub）',
			oneLiner: '将内嵌或外挂 .srt/.ass 字幕直接绘制进视频画面像素，任何播放器都必显字幕。',
			tuningTip: '烧录后会自动移除软字幕防重影；如果只需播放器自由开关字幕，请用上方「字幕流保留」。',
			whenToUse: '发社媒/手机端不支持外挂字幕、或压制特效 ASS 字幕时。',
			impact: { quality: 4, smallSize: 4, speed: 3, compatibility: 5 },
		},
		playbackSpeed: {
			title: '播放倍速变速',
			oneLiner: '以 0.25x–4x 同步加速或放慢画面与声音（自动变调保原声，不变“花栗鼠”）。',
			tuningTip: '超过 2x 或低于 0.5x 时 Komorebi 会自动级联多段 atempo 滤镜保证音质。',
			whenToUse: '制作延时摄影、加速教程演示或慢动作回放。',
			impact: { quality: 4, smallSize: 4, speed: 4, compatibility: 5 },
		},
		audioLoudnorm: {
			title: '响度归一化（EBU R128）',
			oneLiner: '将过轻或忽大忽小的声音自动拉平到 -16 LUFS 广播级舒适音量。',
			tuningTip: '播客、网课、麦克风录音强烈建议开启；原声无损音乐专辑建议关闭以保留原始动态。',
			whenToUse: '解决人声太小、不同片段音量忽高忽低的问题。',
			impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 5 },
		},
		twoPass: {
			title: '2-Pass 两遍精准编码',
			oneLiner: '第 1 遍扫描全片动态复杂度，第 2 遍按需把码率精准分配给大动态镜头。',
			tuningTip: '仅在 VBR / 目标文件大小模式下生效；耗时略增但同等大小下画质显著更稳。',
			whenToUse: '严格限制体积（如 25MB/50MB）又希望打斗/复杂镜头不糊时。',
			impact: { quality: 5, smallSize: 5, speed: 2, compatibility: 5 },
		},
		deband: {
			title: '去色带滤镜（Deband）',
			oneLiner: '平滑暗部天空、阴影或动漫色块中难看的阶梯状色带（Color Banding）。',
			tuningTip: '动漫选「轻度」最自然；低码率片源暗部结块严重时选「强力」，并建议配合 10-bit 编码。',
			whenToUse: '修复动漫渐变断层或高压缩片源的暗部色块。',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 },
		},
		denoise: {
			title: '画面降噪（hqdn3d）',
			oneLiner: '滤除夜景/高 ISO 实拍噪点，不仅画面更干净，还能大幅减少噪点浪费的码率。',
			tuningTip: '夜景实拍选「轻度」；监控/高噪点素材选「强力」，动画片源慎用以免丢失细纹理。',
			whenToUse: '手机暗光拍摄、行车记录仪或胶片颗粒过重导致压完体积偏大时。',
			impact: { quality: 4, smallSize: 5, speed: 3, compatibility: 5 },
		},
		sharpen: {
			title: '自适应锐化（AMD CAS）',
			oneLiner: '仅增强模糊细节边缘，不像传统锐化那样产生刺眼白边或放大噪点。',
			tuningTip: '缩小分辨率（如 4K→1080p）或轻微模糊录屏开「轻度」效果拔群。',
			whenToUse: '让降分辨率后的文字、游戏画面或偏软实拍镜头恢复通透锐利。',
			impact: { quality: 5, smallSize: 3, speed: 4, compatibility: 5 },
		},
	},
	sceneWhy: {
		general: {
			summary: '兼顾清晰度、体积与现代设备兼容性的全能起点。',
			techPoints: ['采用 HEVC + MP4 均衡压缩，比 H.264 节省约 35%–45% 体积', '默认开启 faststart（moov 前置），在线/移动端秒开', '自动沿用源帧率与源分辨率，不引入多余重采样损耗'],
		},
		anime: {
			summary: '专为二维平面色块、锐利黑线与暗部渐变调校。',
			techPoints: ['启用 10-bit 色深从根本上抑制渐变色带（banding）', 'x265 注入 aq-mode=3 + strong-intra-smoothing=0 保护暗部与细线条', '240 帧 GOP 与长参考帧充分复用静止背景帧'],
		},
		screen: {
			summary: '面向高帧率游戏实况与桌面文字录屏，拒绝文字发糊。',
			techPoints: ['CRF 偏移 -1，并降低去块滤镜强度以保持 UI 文字与锐利像素边缘', 'SVT-AV1 开启 scm=2（屏幕内容模式）大幅提升桌面静态区域压缩率', '保留 60fps 流畅帧率并适配 192k 清晰游戏音效'],
		},
		live: {
			summary: '保护实拍皮肤质感与自然胶片颗粒，避免“塑料磨皮感”。',
			techPoints: ['x264 启用 film tune，x265 关闭过度平滑（limit-sao=1）保留纹理', '自然平衡动态镜头码率分配，兼顾手持抖动场景', '适配主流相机/手机拍摄的 H.264/HEVC 素材'],
		},
		cinema: {
			summary: '影视剧集收藏向：大动态暗场与细腻胶片颗粒兼得。',
			techPoints: ['CRF 偏移 -2 搭配 10-bit 色彩，保护电影暗场层次与字幕边缘', 'SVT-AV1 启用 film-grain=8 颗粒建模，省码率又不丢电影质感', '默认采用 MKV 容器完整容纳多音轨与内嵌软字幕'],
		},
		social: {
			summary: '微信、QQ、网页与老手机 100% 稳定播放，告别黑屏与发灰。',
			techPoints: ['强制 H.264 High@4.1 + 8-bit yuv420p，兼容几乎所有软硬件播放器', '自动开启 faststart 边下边播 + 120 帧短 GOP 方便移动端拖动', '搭配 128k AAC 立体声与目标体积模式轻松跨过 25MB 门槛'],
		},
		lecture: {
			summary: '网课、PPT、会议录屏极限瘦身，体积常可缩小 80%–90%。',
			techPoints: ['超长 GOP（600 帧）+ 24fps，静止 PPT 页面几乎不占视频码率', 'x264 使用 stillimage 调优让幻灯片小字清清楚楚', '音频默认转 64k 单声道 + 响度归一化，人声清晰响亮'],
		},
		archive: {
			summary: '监控、行车记录与长期冷备，优先极致存储空间效率。',
			techPoints: ['8 帧 B 帧与长 GOP + 偏高 CRF 显著压低每小时存储占用', '64k 精简音频满足留证需求同时几乎不占体积', '适合批量无人值守归档压缩'],
		},
		mastering: {
			summary: '剪辑代理与高保真母版：时间轴丝滑拖动，多次渲染不劣化。',
			techPoints: ['极短 GOP（30 帧）让 Premiere / DaVinci / 剪映毫秒级响应拖动', 'CRF 偏移 -3 + 256k 高码率音频近乎视觉无损', '默认 MOV 封装贴合专业非编软件工作流'],
		},
	},
	correctionWhy: {
		CONTAINER_VIDEO_CODEC: '不同封装容器对视频编码有严格规范（例如 WebM 仅接受 VP8/VP9/AV1），自动切换可避免封装阶段直接报错。',
		PIXEL_FORMAT_10BIT_FALLBACK: 'H.264 硬件编码器普遍仅支持 8-bit 管线，强行送入 10-bit 会导致显卡驱动初始化失败。',
		AUDIO_COPY_WITH_FILTERS: '开启响度归一化、倍速、降噪或声道变换需要解码音频重新运算，因此无法使用“零损直通 copy”。',
		OPUS_SAMPLE_RATE_ALIGN: 'Opus 编码规范仅接受 8/12/16/24/48 kHz 五种采样率，其他采样率必须重采样对齐。',
		SUBTITLE_CONTAINER_UNSUPPORTED: 'WebM/FLV/AVI 等容器不支持封装常规软字幕流，若需显示字幕请使用“硬字幕烧录”。',
		HARDSUB_DISABLES_SOFTSUB: '既然已把字幕画进画面像素，再保留一份软字幕会导致播放器同时叠加两层重影字幕。',
		TARGET_SIZE_TOO_TIGHT: '按当前时长与目标 MB 计算，留给视频的码率已触及下限，下调音频码率可把宝贵空间优先留给画面。',
		TWO_PASS_UNSUPPORTED: '两遍编码仅适用于指定平均码率（VBR）或目标文件大小模式，CRF 质量模式单遍即可最优分配比特。',
		MULTI_AUDIO_CONTAINER_CAP: '目标容器规范仅支持单条主音轨，已自动回退为保留主音轨以防封装失败。',
		BASELINE_NO_BFRAMES: 'H.264 Baseline 规格不支持 B 帧，若同时设置 B 帧会导致 libx264 直接报错退出，已自动归零。',
		PRO_PIXFMT_CPU_FALLBACK: '4:2:2 / 4:4:4 无损色度采样超出常规消费级显卡硬件编码支持范围，已自动切换至 CPU 软件编码保真输出。',
		HDR_TO_SDR_COLOR_TAGS: '开启 HDR→SDR 色调映射后画面已是标准 SDR 色彩，自动同步输出标签为 BT.709 避免播放器错误按 HDR 解码。',
		CBR_DEFAULT_BITRATE: '恒定码率（CBR）必须指定目标码率，已自动填充默认码率 4000k。',
		INVALID_CODEC_PROFILE: '所选 Profile 与当前编码器不匹配（例如将 HEVC 的 main10 用于 H.264），已自动重置为 Auto 以防编码器初始化失败。',
		VBV_MAXRATE_ALIGNED: 'VBV 峰值码率上限不得低于目标平均码率，已自动对齐避免编码器 VBV 校验报错。',
	},
};

const enUS: GlossaryLocalePack = {
	modes: {
		simple: '🌱 Simple',
		studio: '🎛️ Studio',
		pro: '🔬 Pro Workbench',
		simpleTip: 'Quick goal chips + visual canvas tools with zero jargon',
		studioTip: 'Clean controls + Visual Canvas Editor + inline param coaches',
		proTip: '5-tab Pro Encoding Workbench (recipes, live color preview, codec internals & Command X-Ray)',
	},
	coach: {
		quality: 'Quality',
		smallSize: 'Small Size',
		speed: 'Speed',
		compatibility: 'Compat',
		tuningLabel: 'Rule of thumb:',
		whenLabel: 'Best for:',
		sceneWhyBtn: '💡 Why this preset?',
		sceneWhyTitle: 'Engineering behind this preset',
		diffPrefix: (scene, count) => `${count} tweak(s) from "${scene}" defaults:`,
		whyFixed: 'Why?',
		hideWhy: 'Hide',
	},
	xray: {
		title: 'FFmpeg Command X-Ray',
		subtitle: 'Hover or click any flag pill to understand what it does and highlight its control',
		clickHint: 'Click to highlight the UI control',
		categories: {
			input: 'Input / Trim',
			hw: 'Hardware',
			video: 'Video Codec',
			filter: 'Video Filters',
			audio: 'Audio',
			mux: 'Container',
			extra: 'Extra',
		},
		tokenDesc: {
			hwaccel: 'Enables GPU hardware decoding / zero-copy pipeline to slash CPU load.',
			trimStart: 'Fast keyframe seek to clip start time (-ss before -i).',
			trimDur: 'Limits output clip duration (-t) for trimming or 5s previews.',
			input: 'Source media file or external audio input.',
			vcodec: 'Video encoder (libx265, hevc_nvenc, libsvtav1, etc.) controlling compression and compatibility.',
			crf: 'Constant quality factor (CRF/CQ): lower = higher quality & larger size.',
			vbr: 'Target average/peak video bitrate (VBR) for strict file size or platform limits.',
			preset: 'Encoder effort preset: slower searches harder for smaller files at equal quality.',
			pixfmt: 'Pixel color depth (yuv420p = universal 8-bit, yuv420p10le = banding-resistant 10-bit).',
			gop: 'Keyframe interval (-g): larger saves space; smaller improves scrubbing & editing.',
			vf: 'Video filter chain executed in order (deinterlace, crop, rotate, speed, scale, tone-map, enhance, hardsub).',
			acodec: 'Audio codec (copy = lossless passthrough; aac/opus/flac for compat/efficiency/lossless).',
			abitrate: 'Audio target bitrate (192k ≈ transparent music; 64k Opus ≈ crisp speech).',
			af: 'Audio filter chain (loudnorm, atempo speed, afftdn denoise, fade/volume).',
			map: 'Explicit stream mapping (0:V? skips attached cover-art pseudo-video streams).',
			subtitle: 'Soft subtitle muxing policy (copy keeps switchable subs; -sn avoids double subs with hardsub).',
			faststart: 'Moves MP4 moov atom to file start for instant web/mobile streaming playback.',
			metadata: 'Controls preservation of original timestamps, title, and chapters.',
			twoPass: 'Two-pass rate control (Pass 1 analyzes scene complexity, Pass 2 allocates bits precisely).',
			output: 'Destination output file path.',
		},
	},
	wizard: {
		headline: 'What do you want to do with this file?',
		subline: 'Pick a goal for instant smart defaults — switch to Studio anytime to inspect and fine-tune.',
		toStudioBtn: 'Want to inspect & fine-tune these settings? Open in Studio →',
		goals: [
			{ id: 'shrink', icon: '📦', title: 'Shrink File Size Fast', desc: 'Cut size by 50%–75% with near-lossless visuals (HEVC + GPU)', tag: 'Popular' },
			{ id: 'social', icon: '💬', title: 'Share on WeChat / Discord / Social', desc: 'Universal 8-bit H.264 MP4 + faststart + optional 10/25MB cap', tag: '100% Compat' },
			{ id: 'edit', icon: '✂️', title: 'Trim / Crop / Hardsub / Speed', desc: 'Jump straight to cropping black bars, rotating, burning subtitles & 5s preview', tag: 'Visual Edit' },
			{ id: 'audio', icon: '🎵', title: 'Extract Audio / Denoise / MP3·FLAC', desc: 'Convert video to clean audio, normalize speech, or decrypt NCM', tag: 'Audio Studio' },
			{ id: 'remux', icon: '⚡', title: '2-Second Lossless Remux', desc: 'Change container (MKV/FLV → MP4) with zero re-encoding or quality loss', tag: 'Instant' },
		],
		platformPresetsTitle: 'Quick platform targets:',
		platforms: [
			{ id: 'wechat25', label: 'WeChat / Email ≤25MB', desc: 'Target 25 MB + H.264 MP4' },
			{ id: 'discord10', label: 'Discord Free ≤10MB', desc: 'Target 9.5 MB + 720p' },
			{ id: 'douyin', label: 'Vertical 9:16 Short', desc: '1080p 9:16 center crop + loudnorm' },
			{ id: 'bilibili', label: 'YouTube / Bilibili 1080p', desc: 'High-quality H.264 + 60fps + 192k AAC' },
		],
		appliedNote: (name) => `Applied "${name}" preset — click Start or open Studio to fine-tune`,
	},
	params: {
		scene: {
			title: 'Scene Preset',
			oneLiner: 'Curated psychovisual encoder tuning tailored to your footage type.',
			tuningTip: 'Pick the closest footage type first, then adjust quality if needed.',
			whenToUse: 'First step for every video encode.',
			impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 4 },
		},
		codec: {
			title: 'Video Codec',
			oneLiner: 'H.264 plays everywhere; HEVC saves ~40% space; AV1 compresses furthest.',
			tuningTip: 'Use H.264 for max compatibility, HEVC for daily use, AV1 for smallest archives.',
			whenToUse: 'When balancing universal playback vs smallest file size.',
			impact: { quality: 5, smallSize: 5, speed: 3, compatibility: 4 },
		},
		hardwareEncoder: {
			title: 'Hardware Encoder (GPU)',
			oneLiner: 'Uses dedicated GPU silicon for 4–10× faster encoding.',
			tuningTip: 'Keep Auto for fast daily encodes; choose CPU-only for maximum archival efficiency.',
			whenToUse: 'Batch jobs or 4K speedups (GPU) vs peak quality per MB (CPU).',
			impact: { quality: 4, smallSize: 3, speed: 5, compatibility: 5 },
		},
		quality: {
			title: 'Quality Tier',
			oneLiner: 'One-click balance of CRF quality and audio bitrate across 4 tiers.',
			tuningTip: 'Balanced fits 90% of videos; High for keepers; Small for quick sharing.',
			whenToUse: 'Whenever you prefer simple tiers over raw CRF numbers.',
			impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 5 },
		},
		rateControlMode: {
			title: 'Rate Control Mode',
			oneLiner: 'Choose consistent quality (CRF), average bitrate (VBR), or exact file size (Target MB).',
			tuningTip: 'Auto/CRF is best for general quality; Target Size MB hits strict upload caps.',
			whenToUse: 'When hitting Discord/WeChat size caps or platform bitrate specs.',
			impact: { quality: 5, smallSize: 5, speed: 4, compatibility: 5 },
		},
		customCrf: {
			title: 'Custom CRF Value',
			oneLiner: 'Lower = sharper & bigger; every ±6 roughly halves or doubles bitrate.',
			tuningTip: '18–26 for H.264/HEVC (18 ≈ visually lossless, 23 balanced); 24–42 for AV1.',
			whenToUse: 'Fine-tuning after checking a 5-second Preview Lab clip.',
			impact: { quality: 5, smallSize: 5, speed: 4, compatibility: 5 },
		},
		targetSizeMB: {
			title: 'Target File Size (MB)',
			oneLiner: 'Auto-calculates exact video bitrate from duration, speed, and audio budget.',
			tuningTip: 'Pair with Pro 2-Pass encoding for rock-solid file size accuracy.',
			whenToUse: 'Upload limits like 10MB, 25MB, 50MB, or 100MB.',
			impact: { quality: 4, smallSize: 5, speed: 4, compatibility: 5 },
		},
		pixelFormat: {
			title: 'Color Depth (8-bit / 10-bit)',
			oneLiner: '10-bit offers 4× more tonal steps per channel, preventing gradient banding.',
			tuningTip: 'Great for anime & HEVC/AV1 archives; lock 8-bit for older devices & social apps.',
			whenToUse: 'Fixing dark gradient banding or preserving 10-bit sources.',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 3 },
		},
		keyintMode: {
			title: 'Keyframe Interval (GOP)',
			oneLiner: 'Distance between full intra-coded reference frames.',
			tuningTip: 'Longer = smaller static videos (lectures); shorter = snappier timeline scrubbing.',
			whenToUse: 'Short for video editors (Premiere/Resolve); Long for slides/lectures.',
			impact: { quality: 4, smallSize: 4, speed: 4, compatibility: 4 },
		},
		hdrToSdr: {
			title: 'HDR → SDR Tone Mapping',
			oneLiner: 'Maps HDR10/HLG wide-gamut footage cleanly into standard SDR colors.',
			tuningTip: 'Enable when HDR sources look gray/washed out; keep off for regular SDR clips.',
			whenToUse: 'Sharing phone HDR or 4K Blu-ray clips on standard screens.',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 },
		},
		deinterlace: {
			title: 'Deinterlace (bwdif)',
			oneLiner: 'Removes horizontal combing lines from interlaced TV/DVD/camcorder footage.',
			tuningTip: 'Enable when Media Doctor detects TFF/BFF fields; leave off for progressive video.',
			whenToUse: 'Fixing motion combing artifacts on broadcast/DVD captures.',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 },
		},
		burnSubtitleMode: {
			title: 'Hardsub Burn-in',
			oneLiner: 'Renders subtitles permanently into video pixels so every player displays them.',
			tuningTip: 'Automatically disables soft subtitles to avoid doubled overlapping captions.',
			whenToUse: 'Social sharing or complex ASS styled subtitles.',
			impact: { quality: 4, smallSize: 4, speed: 3, compatibility: 5 },
		},
		playbackSpeed: {
			title: 'Playback Speed',
			oneLiner: 'Speeds up or slows down video and audio together (0.25x–4x) while preserving pitch.',
			tuningTip: 'Automatically chains multiple atempo filters cleanly for extreme speeds.',
			whenToUse: 'Timelapses, fast walkthroughs, or slow-motion highlights.',
			impact: { quality: 4, smallSize: 4, speed: 4, compatibility: 5 },
		},
		audioLoudnorm: {
			title: 'Loudness Normalization (EBU R128)',
			oneLiner: 'Evens out quiet or uneven audio to a consistent -16 LUFS broadcast level.',
			tuningTip: 'Ideal for podcasts & lectures; turn off for mastered lossless music.',
			whenToUse: 'Fixing quiet microphone recordings or uneven clip volumes.',
			impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 5 },
		},
		twoPass: {
			title: 'True 2-Pass Encoding',
			oneLiner: 'Pass 1 maps motion complexity; Pass 2 allocates bits precisely for optimal quality.',
			tuningTip: 'Applies to VBR & Target Size modes; NVENC maps automatically to hardware multipass.',
			whenToUse: 'Strict file size targets where complex scenes must stay crisp.',
			impact: { quality: 5, smallSize: 5, speed: 2, compatibility: 5 },
		},
		deband: {
			title: 'Deband Filter',
			oneLiner: 'Smooths blocky gradient steps in dark shadows and anime skies.',
			tuningTip: 'Use Light for anime, Strong for heavily compressed dark scenes (best with 10-bit).',
			whenToUse: 'Cleaning up color banding artifacts.',
			impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 },
		},
		denoise: {
			title: 'Video Denoise (hqdn3d)',
			oneLiner: 'Reduces sensor grain/noise so encoders stop wasting bitrate on random static.',
			tuningTip: 'Light for low-light camera footage; Strong for noisy dashcams/CCTV.',
			whenToUse: 'Shrinking grainy night footage cleanly.',
			impact: { quality: 4, smallSize: 5, speed: 3, compatibility: 5 },
		},
		sharpen: {
			title: 'Adaptive Sharpen (AMD CAS)',
			oneLiner: 'Crispens soft edges without ugly white halos or noise amplification.',
			tuningTip: 'Light works great after downscaling 4K → 1080p or softening screen text.',
			whenToUse: 'Restoring clarity after downscaling or soft capture.',
			impact: { quality: 5, smallSize: 3, speed: 4, compatibility: 5 },
		},
	},
	sceneWhy: {
		general: { summary: 'Balanced starting point for daily compression.', techPoints: ['HEVC + MP4 cuts size ~40% vs H.264', 'Enables faststart for instant playback', 'Preserves source FPS & resolution'] },
		anime: { summary: 'Tuned for sharp lineart and banding-free flat gradients.', techPoints: ['10-bit depth prevents gradient banding', 'x265 aq-mode=3 protects dark scenes & thin lines', '240-frame GOP exploits static animation frames'] },
		screen: { summary: 'Keeps UI text & HUD crisp at high frame rates.', techPoints: ['CRF -1 preserves sharp text edges', 'AV1 scm=2 screen-content mode boosts desktop efficiency', 'Retains 60fps fluidity with 192k audio'] },
		live: { summary: 'Preserves natural skin texture & film grain.', techPoints: ['x264 film tune / x265 limit-sao=1 avoids waxy smoothing', 'Balanced motion bit allocation', 'Great for phone & camera clips'] },
		cinema: { summary: 'Archival movie quality with rich dark detail.', techPoints: ['CRF -2 + 10-bit protects shadow gradations', 'AV1 film-grain=8 models grain efficiently', 'MKV retains multiple audio & subtitle tracks'] },
		social: { summary: 'Maximum playback compatibility on social apps & phones.', techPoints: ['H.264 High@4.1 + 8-bit yuv420p plays everywhere', 'faststart + 120-frame GOP for snappy mobile seeking', '128k stereo AAC'] },
		lecture: { summary: 'Massive 80%–90% savings on slides & screen meetings.', techPoints: ['600-frame GOP + 24fps minimizes static slide cost', 'x264 stillimage keeps small text sharp', '64k mono normalized voice audio'] },
		archive: { summary: 'Long-term storage efficiency for CCTV & dashcams.', techPoints: ['Long GOP + 8 B-frames minimize hourly storage', 'Compact 64k audio track', 'Built for unattended batch archiving'] },
		mastering: { summary: 'Edit-ready proxy/master with instant timeline scrubbing.', techPoints: ['Short 30-frame GOP for butter-smooth NLE seeking', 'CRF -3 + 256k audio for near-lossless generations', 'MOV container tailored for editing suites'] },
	},
	correctionWhy: {
		CONTAINER_VIDEO_CODEC: 'Containers restrict supported codecs (e.g. WebM only allows VP8/VP9/AV1). Auto-switching prevents muxer errors.',
		PIXEL_FORMAT_10BIT_FALLBACK: 'Most H.264 GPU encoders only support 8-bit pipelines; sending 10-bit fails driver initialization.',
		AUDIO_COPY_WITH_FILTERS: 'Audio filters (loudnorm, speed, denoise) require decoding audio, which cannot run with lossless copy.',
		OPUS_SAMPLE_RATE_ALIGN: 'Opus strictly supports 8/12/16/24/48 kHz sample rates.',
		SUBTITLE_CONTAINER_UNSUPPORTED: 'Containers like WebM/FLV/AVI do not mux soft subtitle tracks; use Hardsub burn-in instead.',
		HARDSUB_DISABLES_SOFTSUB: 'Keeping soft subtitles alongside burned-in hardsubs causes doubled overlapping text.',
		TARGET_SIZE_TOO_TIGHT: 'Lowering audio bitrate frees crucial video bitrate budget for your target MB cap.',
		TWO_PASS_UNSUPPORTED: '2-Pass applies only to VBR / Target Size; CRF already distributes bits optimally in one pass.',
		MULTI_AUDIO_CONTAINER_CAP: 'This container supports only one primary audio stream; keeping primary audio prevents mux failure.',
		BASELINE_NO_BFRAMES: 'H.264 Baseline profile forbids B-frames; B-frames were reset to 0 to prevent encoder failure.',
		PRO_PIXFMT_CPU_FALLBACK: '4:2:2 / 4:4:4 chroma sampling exceeds consumer GPU encoder capabilities; switched to CPU software encoding.',
		HDR_TO_SDR_COLOR_TAGS: 'HDR→SDR tone-mapping produces SDR video; color tags synced to BT.709 to prevent double tone-mapping.',
		CBR_DEFAULT_BITRATE: 'CBR requires a target bitrate; populated safe 4000k default.',
		INVALID_CODEC_PROFILE: 'The selected Profile is not valid for this video codec (e.g. HEVC main10 on H.264); reset to Auto.',
		VBV_MAXRATE_ALIGNED: 'VBV maxrate cannot be lower than target average bitrate; aligned automatically.',
	},
};

const jaJP: GlossaryLocalePack = {
	modes: {
		simple: '🌱 かんたん',
		studio: '🎛️ スタジオ',
		pro: '🔬 プロ作業台',
		simpleTip: '目的チップ＋ビジュアル編集で専門知識不要',
		studioTip: '分かりやすい標準操作＋ビジュアル編集キャンバス＋解説',
		proTip: '5タブのプロエンコード作業台（プロレシピ・色調プレビュー・詳細制御）',
	},
	coach: {
		quality: '画質',
		smallSize: '軽量さ',
		speed: '速度',
		compatibility: '互換性',
		tuningLabel: '調整のコツ：',
		whenLabel: 'おすすめ場面：',
		sceneWhyBtn: '💡 なぜこの設定？',
		sceneWhyTitle: 'プリセットの設計理由',
		diffPrefix: (scene, count) => `「${scene}」標準から ${count} 項目を調整中：`,
		whyFixed: 'なぜ？',
		hideWhy: '閉じる',
	},
	xray: {
		title: 'FFmpeg コマンド X 線アナライザ',
		subtitle: '各チップにカーソルを合わせるかクリックすると、意味の解説と対応 UI の強調表示を行います',
		clickHint: 'クリックして対応する設定項目を強調',
		categories: {
			input: '入力/カット',
			hw: 'GPU 加速',
			video: '映像コーデック',
			filter: '映像フィルタ',
			audio: '音声処理',
			mux: 'コンテナ',
			extra: '追加引数',
		},
		tokenDesc: {
			hwaccel: 'GPU ハードウェアデコード／ゼロコピー処理で CPU 負荷を大幅に下げます。',
			trimStart: '開始時刻への高速シーク（-i より前に -ss を配置）。',
			trimDur: '出力長さ（-t）を制限します。トリミングや 5 秒プレビューに使用。',
			input: '入力メディアファイルまたは外部音声トラック。',
			vcodec: '映像エンコーダ。圧縮効率と再生互換性を決定します。',
			crf: '一定品質値（CRF/CQ）：小さいほど高画質・大容量、大きいほど軽量になります。',
			vbr: '平均/最大ビットレート（VBR）。容量指定や配信規約に合わせて調整します。',
			preset: 'エンコード速度プリセット。遅いほど同画質でファイルサイズが小さくなります。',
			pixfmt: '色深度（yuv420p=汎用 8-bit、yuv420p10le=バンディング低減 10-bit）。',
			gop: 'キーフレーム間隔（-g）。長いほど高圧縮、短いほどシーク・編集が軽快になります。',
			vf: '映像フィルタチェーン（インターレース解除・クロップ・回転・倍速・縮小・補正・字幕焼込）。',
			acodec: '音声コーデック（copy は無劣化コピー、aac/opus/flac は用途別に最適化）。',
			abitrate: '音声ビットレート（192k は高音質、64k Opus は音声・講義に最適）。',
			af: '音声フィルタ（ラウドネス正規化・倍速 atempo・ノイズ除去・フェード）。',
			map: '対象ストリームを明示選択（0:V? でカバー画像ストリームを除外）。',
			subtitle: 'ソフト字幕の扱い（ハード字幕焼込時は重複防止のため自動除外）。',
			faststart: 'MP4 の moov ヘッダを先頭へ配置し、Web/スマホで即座に再生開始できます。',
			metadata: '撮影日時やチャプターなどのメタデータ保持設定。',
			twoPass: '2 パスエンコード（1 回目で動き解析、2 回目で目標サイズへ精密配分）。',
			output: '出力ファイルの保存先パス。',
		},
	},
	wizard: {
		headline: 'このファイルで何をしたいですか？',
		subline: '目的を選ぶだけで最適な設定を自動構成。いつでも「スタジオ」で中身を確認・調整できます。',
		toStudioBtn: 'この設定の中身をスタジオで確認・微調整する →',
		goals: [
			{ id: 'shrink', icon: '📦', title: '画質を保って高速軽量化', desc: '見た目そのまま容量を 50%〜75% 削減（HEVC + GPU）', tag: '定番' },
			{ id: 'social', icon: '💬', title: 'SNS / Discord / スマホ共有', desc: '高互換 8-bit H.264 MP4 + faststart + 容量上限対応', tag: '互換性重視' },
			{ id: 'edit', icon: '✂️', title: 'カット / 黒帯除去 / 字幕焼込 / 倍速', desc: 'クロップ・回転・ハード字幕・5 秒画質プレビューへ直行', tag: '映像加工' },
			{ id: 'audio', icon: '🎵', title: '音声抽出 / ノイズ除去 / MP3・FLAC', desc: '動画から高音質抽出、ポッドキャスト補正、NCM 変換', tag: '音声向け' },
			{ id: 'remux', icon: '⚡', title: '2 秒無劣化コンテナ変換', desc: '再エンコードなし・画質劣化ゼロで MKV/FLV → MP4 変換', tag: '超高速' },
		],
		platformPresetsTitle: 'プラットフォーム別ワンクリック設定：',
		platforms: [
			{ id: 'wechat25', label: 'メール / SNS ≤25MB', desc: '目標 25 MB + H.264 MP4' },
			{ id: 'discord10', label: 'Discord 無料 ≤10MB', desc: '目標 9.5 MB + 720p' },
			{ id: 'douyin', label: '縦動画 9:16 ショート', desc: '1080p 9:16 中央クロップ + 音量均一化' },
			{ id: 'bilibili', label: 'YouTube / 高画質 1080p', desc: '高画質 H.264 + 60fps + 192k AAC' },
		],
		appliedNote: (name) => `「${name}」のおすすめ設定を適用しました。そのまま開始するかスタジオで調整できます`,
	},
	params: {
		scene: { title: 'シーンプリセット', oneLiner: 'アニメ・実写・画面録画など映像特性に合わせた心理視覚最適化セット。', tuningTip: 'まず映像内容に最も近いシーンを選び、必要に応じて画質を調整します。', whenToUse: '動画圧縮の最初のステップ。', impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 4 } },
		codec: { title: '映像コーデック', oneLiner: 'H.264 は互換性最強、HEVC は容量約 40% 削減、AV1 は極限まで軽量化。', tuningTip: '共有・古い端末は H.264、普段使いは HEVC、長期保存は AV1 がおすすめです。', whenToUse: '再生互換性とファイル容量のバランスを決める時。', impact: { quality: 5, smallSize: 5, speed: 3, compatibility: 4 } },
		hardwareEncoder: { title: 'GPU ハードウェアエンコード', oneLiner: 'グラフィックボード専用回路で CPU の 4〜10 倍高速に処理します。', tuningTip: '通常は「自動」、極限の圧縮効率を追求する場合は「CPU のみ」を選択。', whenToUse: '大量バッチ処理や 4K 変換の高速化に。', impact: { quality: 4, smallSize: 3, speed: 5, compatibility: 5 } },
		quality: { title: '画質プリセット', oneLiner: 'CRF 値と音声ビットレートを 4 段階で連動調整します。', tuningTip: '9 割の用途は「バランス」で最適。保存版は「高画質」、共有は「軽量」。', whenToUse: '数値に迷わず直感的に選びたい時。', impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 5 } },
		rateControlMode: { title: 'レート制御モード', oneLiner: '品質一定 (CRF)、平均ビットレート (VBR)、目標サイズ指定 (MB) を選択。', tuningTip: '通常は自動/CRF、送信容量上限がある時は「目標ファイルサイズ MB」。', whenToUse: 'Discord/メール等のサイズ制限に合わせる時。', impact: { quality: 5, smallSize: 5, speed: 4, compatibility: 5 } },
		customCrf: { title: 'カスタム CRF 値', oneLiner: '小さいほど高画質・大容量。±6 変えると容量がおよそ半分〜2 倍になります。', tuningTip: 'H.264/HEVC は 18〜26（23 が基準）、AV1 は 24〜42 が目安。', whenToUse: '5 秒画質テスト後に細かく追い込む時。', impact: { quality: 5, smallSize: 5, speed: 4, compatibility: 5 } },
		targetSizeMB: { title: '目標ファイルサイズ (MB)', oneLiner: '動画長・倍速・音声予算から最適な映像ビットレートを自動逆算します。', tuningTip: 'プロ設定の 2-Pass と組み合わせると容量精度と画質がさらに安定します。', whenToUse: '10MB/25MB/50MB/100MB の上限に収めたい時。', impact: { quality: 4, smallSize: 5, speed: 4, compatibility: 5 } },
		pixelFormat: { title: '色深度 (8-bit / 10-bit)', oneLiner: '10-bit は 8-bit の 4 倍の階調を持ち、暗部や空の縞（バンディング）を防ぎます。', tuningTip: 'アニメ・HEVC/AV1 保存は 10-bit、SNS・古い端末向けは 8-bit 固定が安全。', whenToUse: 'グラデーションの段差を抑えたい時。', impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 3 } },
		keyintMode: { title: 'キーフレーム間隔 (GOP)', oneLiner: '完全フレーム（I フレーム）を挿入する間隔です。', tuningTip: '長いほど講義動画が軽量化、短いほど編集ソフトやシークが軽快になります。', whenToUse: '編集用マスターは「短」、スライド録画は「長」。', impact: { quality: 4, smallSize: 4, speed: 4, compatibility: 4 } },
		hdrToSdr: { title: 'HDR → SDR トーンマッピング', oneLiner: 'HDR10/HLG 映像を通常の SDR 画面でも白飛び・くすみなく自然な色へ変換します。', tuningTip: 'HDR ソースが白っぽくなる時に有効化。通常の SDR 動画ではオフのまま。', whenToUse: 'スマホ HDR や 4K UHD 動画を一般環境へ共有する時。', impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 } },
		deinterlace: { title: 'インターレース解除 (bwdif)', oneLiner: 'テレビ録画・DVD の動きに出る横縞（コーミング）を滑らかに除去します。', tuningTip: 'ソース診断ドクターが TFF/BFF を検出した時にオンにします。', whenToUse: '放送録画・旧カメラ映像の縞模様対策に。', impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 } },
		burnSubtitleMode: { title: 'ハード字幕焼き込み', oneLiner: '内蔵または外部 .srt/.ass 字幕を映像ピクセルへ直接描画し確実に表示させます。', tuningTip: '焼き込み時は二重表示を防ぐためソフト字幕が自動で無効化されます。', whenToUse: 'SNS 投稿や特殊スタイル ASS 字幕の固定化に。', impact: { quality: 4, smallSize: 4, speed: 3, compatibility: 5 } },
		playbackSpeed: { title: '再生倍速変更', oneLiner: '音程を自然に保ったまま映像と音声を 0.25x〜4x で伸縮します。', tuningTip: '極端な倍速時は複数の atempo フィルタを自動で直列接続します。', whenToUse: 'タイムラプス・早送り解説・スロー再生作成に。', impact: { quality: 4, smallSize: 4, speed: 4, compatibility: 5 } },
		audioLoudnorm: { title: 'ラウドネス正規化 (EBU R128)', oneLiner: '小さすぎる・ばらつきのある音量を -16 LUFS の聴きやすい水準へ整えます。', tuningTip: 'ポッドキャスト・講義に最適。原盤音楽のダイナミクス維持時はオフ。', whenToUse: 'マイク録音の音量不足やばらつき修正に。', impact: { quality: 5, smallSize: 4, speed: 4, compatibility: 5 } },
		twoPass: { title: '2-Pass 高精度エンコード', oneLiner: '1 パス目で全編の複雑さを解析し、2 パス目で動きの激しい箇所へ精密に配分します。', tuningTip: 'VBR / 目標サイズモード限定。NVENC は自動でマルチパスへマップされます。', whenToUse: '厳密なサイズ制限内で最高画質を引き出したい時。', impact: { quality: 5, smallSize: 5, speed: 2, compatibility: 5 } },
		deband: { title: 'バンディング除去 (Deband)', oneLiner: '暗部やアニメ背景の段階的な色ムラ（カラーバンディング）を滑らかに補正します。', tuningTip: 'アニメは「弱」、劣化の激しい暗部は「強」＋10-bit 併用がおすすめ。', whenToUse: 'グラデーションのブロックノイズ除去に。', impact: { quality: 5, smallSize: 4, speed: 3, compatibility: 5 } },
		denoise: { title: '映像ノイズ除去 (hqdn3d)', oneLiner: '暗所撮影のザラつきノイズを減らし、無駄なビットレート消費も抑えます。', tuningTip: '夜景実写は「弱」、ドラレコ・監視映像は「強」。アニメは輪郭保護のため控えめに。', whenToUse: '高 ISO ノイズで容量が膨らむ動画のクリーンアップに。', impact: { quality: 4, smallSize: 5, speed: 3, compatibility: 5 } },
		sharpen: { title: '適応シャープ (AMD CAS)', oneLiner: '白縁やノイズ増幅を抑えながらボケた輪郭だけを自然にクッキリさせます。', tuningTip: '4K→1080p 縮小後や文字録画には「弱」が非常に効果的です。', whenToUse: 'リサイズ後の解像感回復に。', impact: { quality: 5, smallSize: 3, speed: 4, compatibility: 5 } },
	},
	sceneWhy: {
		general: { summary: '画質・容量・互換性のバランスが取れた標準設定。', techPoints: ['HEVC + MP4 で H.264 比約 40% 軽量化', 'faststart 有効で即再生に対応', '元の解像度とフレームレートを維持'] },
		anime: { summary: '線画のシャープさと暗部グラデーションを重視。', techPoints: ['10-bit でカラーバンディングを防止', 'x265 aq-mode=3 で暗部と細い輪郭を保護', 'GOP 240 で静止シーンを高効率圧縮'] },
		screen: { summary: 'ゲーム録画や文字くっきり画面収録向け。', techPoints: ['CRF -1 で UI 文字のにじみを抑制', 'AV1 scm=2 画面モードでデスクトップを高圧縮', '60fps と 192k 音声を維持'] },
		live: { summary: '実写の肌質感と自然なフィルムグレインを保持。', techPoints: ['film tune / limit-sao=1 で過度な平滑化を防止', '手ブレや動きの多いカットでも破綻しにくい配分', 'スマホ・カメラ映像に最適'] },
		cinema: { summary: '映画・ドラマ保存用の高階調プリセット。', techPoints: ['CRF -2 + 10-bit で暗部階調を維持', 'AV1 film-grain=8 で粒子感を省容量再現', 'MKV で複数音声・字幕を保持'] },
		social: { summary: 'あらゆるスマホ・Web・アプリで確実に再生可能。', techPoints: ['H.264 High@4.1 + 8-bit yuv420p で高互換', 'faststart + GOP 120 でモバイルシーク快適', '128k ステレオ AAC'] },
		lecture: { summary: 'スライド・講義・会議録画を最大 80%〜90% 削減。', techPoints: ['GOP 600 + 24fps で静止画面の消費を最小化', 'stillimage 最適化で細かい文字が鮮明', '64k モノラル音声 + ラウドネス正規化'] },
		archive: { summary: '監視カメラ・ドラレコ等の長期保存向け。', techPoints: ['長 GOP と 8 B-frames で時間あたり容量を最小化', '軽量 64k 音声', '大量バッチ処理に最適'] },
		mastering: { summary: '動画編集ソフトでサクサク動く編集用マスター。', techPoints: ['短 GOP 30 でタイムラインシークが高速', 'CRF -3 + 256k 音声で再編集耐性が高い', 'MOV コンテナ採用'] },
	},
	correctionWhy: {
		CONTAINER_VIDEO_CODEC: 'コンテナごとに格納できるコーデック規格が定められているため（例：WebM は VP8/VP9/AV1 のみ）、失敗防止のため自動で適合コーデックへ切り替えました。',
		PIXEL_FORMAT_10BIT_FALLBACK: 'H.264 ハードウェアエンコーダの多くは 8-bit 専用のため、10-bit 入力による初期化エラーを回避しました。',
		AUDIO_COPY_WITH_FILTERS: '音量均一化・倍速・ノイズ除去などの音声フィルタは再エンコードが必要なため copy から自動切替しました。',
		OPUS_SAMPLE_RATE_ALIGN: 'Opus 規格は 8/12/16/24/48 kHz のみ対応するため、最も近い対応周波数へ自動調整しました。',
		SUBTITLE_CONTAINER_UNSUPPORTED: 'WebM/FLV/AVI はソフト字幕格納に非対応です。字幕を表示したい場合はハード字幕焼き込みをご利用ください。',
		HARDSUB_DISABLES_SOFTSUB: 'ハード字幕を映像に焼き込む際にソフト字幕を残すと二重表示になるため自動でオフにしました。',
		TARGET_SIZE_TOO_TIGHT: '目標 MB に対して映像ビットレートが下限に近いため、音声ビットレートを抑えて映像画質を優先確保しました。',
		TWO_PASS_UNSUPPORTED: '2-Pass は VBR / 目標サイズ指定専用です。CRF モードは 1 パスで最適な品質配分を行います。',
		MULTI_AUDIO_CONTAINER_CAP: '選択コンテナは単一音声トラックのみ対応するため、主音声保持へ自動調整しました。',
		BASELINE_NO_BFRAMES: 'H.264 Baseline プロファイルは B フレーム非対応のため 0 に自動修正しました。',
		PRO_PIXFMT_CPU_FALLBACK: '4:2:2 / 4:4:4 サンプリングは一般 GPU エンコーダ非対応のため CPU エンコードへ切り替えました。',
		HDR_TO_SDR_COLOR_TAGS: 'HDR→SDR 変換後の色空間タグを標準 BT.709 へ自動同期しました。',
		CBR_DEFAULT_BITRATE: 'CBR にはビットレート指定が必須のため 4000k を自動補完しました。',
		INVALID_CODEC_PROFILE: '選択中のプロファイルがコーデックと非互換のため Auto にリセットしました。',
		VBV_MAXRATE_ALIGNED: 'VBV 最大レートは平均ビットレート以上が必要なため自動調整しました。',
	},
};

const packMap: Record<LanguageCode, GlossaryLocalePack> = {
	'zh-CN': zhCN,
	'en-US': enUS,
	'ja-JP': jaJP,
};

export function getKomorebiGlossaryPack(lang?: string): GlossaryLocalePack {
	const code = (lang && lang in packMap ? lang : getLanguage()) as LanguageCode;
	return packMap[code] || zhCN;
}

export function getKomorebiParamGuide(key: string, lang?: string): KomorebiParamGuide | null {
	const pack = getKomorebiGlossaryPack(lang);
	const found = pack.params[key];
	if (!found) return null;
	return { key, ...found };
}

/**
 * Parse a built FFmpeg argv array into grouped, human-readable interactive X-Ray tokens
 * with reverse fieldKey mapping so clicking a pill highlights the exact UI control.
 */
export function parseCommandXRayTokens(args: string[], lang?: string): KomorebiXRayToken[] {
	const pack = getKomorebiGlossaryPack(lang);
	const desc = pack.xray.tokenDesc;
	const tokens: KomorebiXRayToken[] = [];
	const seenInput = { count: 0 };

	const push = (category: KomorebiXRayCategory, raw: string, descKey: string, fieldKey?: string, label?: string) => {
		tokens.push({
			id: `tok-${tokens.length}`,
			category,
			raw,
			fieldKey,
			label: label || raw,
			explain: desc[descKey] || raw,
		});
	};

	const quoteIfSpaces = (v: string) => (/\s/.test(v) ? `"${v}"` : v);

	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		const next = args[i + 1];
		if (!a) continue;

		if (a === '-y' || a === '-hide_banner') continue;

		if (a === '-hwaccel' && next) {
			let raw = `-hwaccel ${next}`;
			if (args[i + 2] === '-hwaccel_output_format' && args[i + 3]) {
				raw += ` -hwaccel_output_format ${args[i + 3]}`;
				i += 3;
			} else {
				i += 1;
			}
			push('hw', raw, 'hwaccel', 'hardwareEncoder');
		} else if (a === '-ss' && next) {
			push('input', `-ss ${next}`, 'trimStart', 'trimStart');
			i += 1;
		} else if (a === '-t' && next) {
			push('input', `-t ${next}`, 'trimDur', 'trimEnd');
			i += 1;
		} else if (a === '-i' && next) {
			seenInput.count += 1;
			const shortName = next.split(/[\\/]/).pop() || next;
			push('input', `-i ${quoteIfSpaces(shortName)}`, 'input', seenInput.count > 1 ? 'externalAudio' : undefined);
			i += 1;
		} else if ((a === '-c:v' || a === '-vcodec') && next) {
			push('video', `-c:v ${next}`, 'vcodec', 'codec');
			i += 1;
		} else if ((a === '-crf' || a === '-cq' || a === '-global_quality' || a === '-qvbr_quality_level' || a === '-q:v') && next) {
			push('video', `${a} ${next}`, 'crf', 'customCrf');
			i += 1;
		} else if ((a === '-b:v' || a === '-maxrate' || a === '-bufsize') && next) {
			push('video', `${a} ${next}`, 'vbr', 'rateControlMode');
			i += 1;
		} else if ((a === '-preset' || a === '-quality' || a === '-cpu-used') && next) {
			push('video', `${a} ${next}`, 'preset', 'encodeSpeed');
			i += 1;
		} else if (a === '-pix_fmt' && next) {
			push('video', `-pix_fmt ${next}`, 'pixfmt', 'pixelFormat');
			i += 1;
		} else if (a === '-g' && next) {
			push('video', `-g ${next}`, 'gop', 'keyintMode');
			i += 1;
		} else if ((a === '-pass' || a === '-multipass') && next) {
			push('video', `${a} ${next}`, 'twoPass', 'twoPass');
			i += 1;
		} else if ((a === '-vf' || a === '-filter_complex') && next) {
			const fieldGuess = next.includes('subtitles=')
				? 'burnSubtitleMode'
				: next.includes('setpts=')
					? 'playbackSpeed'
					: next.includes('transpose=') || next.includes('flip')
						? 'rotate'
						: next.includes('tonemap=')
							? 'hdrToSdr'
							: next.includes('bwdif') || next.includes('yadif')
								? 'deinterlace'
								: next.includes('deband')
									? 'deband'
									: next.includes('hqdn3d')
										? 'denoise'
										: next.includes('cas=')
											? 'sharpen'
											: 'resolution';
			push('filter', `${a} ${quoteIfSpaces(next.length > 72 ? `${next.slice(0, 69)}...` : next)}`, 'vf', fieldGuess);
			i += 1;
		} else if ((a === '-c:a' || a === '-acodec') && next) {
			push('audio', `-c:a ${next}`, 'acodec', 'audioCodec');
			i += 1;
		} else if (a === '-an') {
			push('audio', '-an', 'acodec', 'audioSource');
		} else if (a === '-b:a' && next) {
			push('audio', `-b:a ${next}`, 'abitrate', 'audioBitrateKbps');
			i += 1;
		} else if ((a === '-af' || a === '-ar' || a === '-ac') && next) {
			const fKey = a === '-af' ? (next.includes('atempo=') ? 'playbackSpeed' : 'audioLoudnorm') : a === '-ar' ? 'audioSampleRate' : 'audioChannels';
			push('audio', `${a} ${quoteIfSpaces(next)}`, 'af', fKey);
			i += 1;
		} else if (a === '-map' && next) {
			push('mux', `-map ${next}`, 'map', next.includes(':a:') ? 'audioStreamIndex' : undefined);
			i += 1;
		} else if (a === '-c:s' && next) {
			push('mux', `-c:s ${next}`, 'subtitle', 'subtitleMode');
			i += 1;
		} else if (a === '-sn') {
			push('mux', '-sn', 'subtitle', 'subtitleMode');
		} else if (a === '-movflags' && next) {
			push('mux', `-movflags ${next}`, 'faststart', 'faststart');
			i += 1;
		} else if ((a === '-map_metadata' || a === '-map_chapters') && next) {
			push('mux', `${a} ${next}`, 'metadata', 'keepMetadata');
			i += 1;
		} else if (i === args.length - 1 && !a.startsWith('-')) {
			const outName = a.split(/[\\/]/).pop() || a;
			push('mux', quoteIfSpaces(outName), 'output', 'outputNameTemplate');
		} else if (a.startsWith('-') && next && !next.startsWith('-')) {
			push('extra', `${a} ${quoteIfSpaces(next)}`, 'vcodec');
			i += 1;
		} else {
			push('extra', a, 'vcodec');
		}
	}
	return tokens;
}

/**
 * Compute concise visual diff between the current video preset and its built-in scene defaults.
 */
export function computeVideoPresetDiff(current: KomorebiVideoPreset): KomorebiPresetDiffItem[] {
	const sceneDef = getKomorebiVideoSceneDefinition(current.scene);
	const baseline: KomorebiVideoPreset = {
		...defaultKomorebiVideoPreset,
		...sceneDef.recommended,
		scene: current.scene,
	};
	const diffs: KomorebiPresetDiffItem[] = [];
	const keys: Array<keyof KomorebiVideoPreset> = [
		'codec',
		'container',
		'quality',
		'resolution',
		'frameRate',
		'rateControlMode',
		'customCrf',
		'targetSizeMB',
		'pixelFormat',
		'keyintMode',
		'rotate',
		'flip',
		'playbackSpeed',
		'hdrToSdr',
		'deinterlace',
		'burnSubtitleMode',
		'audioCodec',
		'audioLoudnorm',
	];

	for (const k of keys) {
		const baseVal = baseline[k];
		const curVal = current[k];
		if (curVal === baseVal) continue;
		if ((curVal === undefined || curVal === '' || curVal === 'none' || curVal === 'auto' || curVal === false)
			&& (baseVal === undefined || baseVal === '' || baseVal === 'none' || baseVal === 'auto' || baseVal === false)) {
			continue;
		}
		if (k === 'playbackSpeed' && (curVal === 1 || curVal === undefined) && (baseVal === 1 || baseVal === undefined)) {
			continue;
		}
		diffs.push({
			field: String(k),
			from: String(baseVal ?? 'auto'),
			to: String(curVal ?? 'auto'),
		});
	}
	if (current.cropRect) {
		diffs.push({
			field: 'cropRect',
			from: 'none',
			to: `${current.cropRect.width}×${current.cropRect.height}`,
		});
	}
	return diffs;
}
