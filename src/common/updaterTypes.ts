export type UpdaterInstallMode = 'installer' | 'portable';

export type UpdaterStatus =
	| 'idle'
	| 'checking'
	| 'available'
	| 'up-to-date'
	| 'downloading'
	| 'downloaded'
	| 'error';

export interface UpdaterState {
	status: UpdaterStatus;
	currentVersion: string;
	latestVersion: string;
	releaseName: string;
	releaseNotes: string;
	releaseUrl: string;
	publishedAt: string;
	installMode: UpdaterInstallMode;
	assetName: string;
	assetSize: number;
	downloadedBytes: number;
	totalBytes: number;
	downloadPercent: number;
	bytesPerSecond: number;
	downloadedFilePath: string;
	errorMessage: string;
	checkedAt: number;
}
