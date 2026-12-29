import EventEmitter from 'events';
import { reactive } from 'vue';
import CryptoJS from 'crypto-js';
import { Server, UploadChunk, UploadFile } from '@renderer/types';
import nodeBridge from '@renderer/bridges/nodeBridge';
import HashWorker from './transferHashWorker2?worker';
import { useAppStore } from '../stores/appStore';

const globalTaskPool: { [key: string]: Set<SingleTaskScheduler> } = {};	// 当前所有正在运行的任务的实例（某一实例无论有多少个同时执行，实例都只出现一次。比如说有 3 个 readTask，这 3 个 readTask 各自的执行数加起来不超过总并发量）
const globalTaskWorkingCount: { [key: string]: number } = {};

export class SingleTaskScheduler extends EventEmitter {
	public concurrency: number;
	public taskName?: string;	// 指定 taskName 后，任务的 concurrency 计算将不仅限于单个 SingleTaskScheduler 实例，而是在全局共享同名的 concurrency
	public task: (singleTaskscheduler: this) => Promise<any>;
	public globalPool: Set<SingleTaskScheduler>;	// 外界可以通过此值查询是否有任务在运行
	private _workingCount: number;
	private _working: boolean;
	private _count: number;		// 运行计数，第一次从 0 开始

	constructor(params: { concurrency: number, taskName: string, task: (singleTaskscheduler: SingleTaskScheduler) => Promise<any> }) {
		super();
		Object.assign(this, params);
		this._workingCount = 0;
		this._working = false;
		this._count = 0;
		if (params.taskName) {
			// 指定了 taskName 的话统一在此处检查修复存在性，后面就不需要判断了
			if (!globalTaskPool[this.taskName]) globalTaskPool[this.taskName] = new Set();
			if (!globalTaskWorkingCount[this.taskName]) globalTaskWorkingCount[this.taskName] = 0;
			this.globalPool = globalTaskPool[this.taskName];
		}
	}

	get workingCount() { return this._workingCount }
	get working() { return this._working }
	get count() { return this._count }
	get globalWorkingCount() { return globalTaskWorkingCount[this.taskName] }

	public start() {
		this._working = true;
		if (this.taskName) this.globalPool.add(this);
		this.queueTask();
	}
	public stop() {
		this._working = false;
		if (this.taskName) this.globalPool.delete(this);
	}

	private queueTask() {
		// 每次单个任务完成后，调用此函数
		if (this.taskName) {
			/**
			 * 有任务名的情况下，工作数按全局算。
			 * 循环从池中随机选择一个任务执行 doTask，直到达到最大工作数
			 * 当任务需要停止时，会从池中删除。当池中没有任何实例时，这一系列的任务就全部停止了
			 */
			if (!this.globalPool.size) {
				return;
			}
			for (; this.globalWorkingCount < this.concurrency; globalTaskWorkingCount[this.taskName]++) {
				const list = [...this.globalPool];
				const randomIndex = Math.floor(Math.random() * list.length);
				const selectedInstance = list[randomIndex];
				selectedInstance.doTask();
			}
		} else {
			/**
			 * 无任务名的情况下，只按自己的工作数算
			 * 循环 doTask，直到达到最大工作数
			 * 当任务需要停止时，设置 this._working = false，这里就不会再分配任务
			 */
			if (!this.working) {
				return;
			}
			for (; this._workingCount < this.concurrency;) {
				this.doTask();
			}
		}
	}

	public async doTask() {
		this._workingCount++;	// 只需管理自己的 _workingCount 即可。全局的 workingCount 由 queueTask 管理
		setTimeout(() => {				
			this.task(this).then(async () => {
				this._workingCount--;
				// await new Promise((r) => setTimeout(r, 100));
				if (this.taskName) globalTaskWorkingCount[this.taskName]--;

				if (!this.working && !this.workingCount) {
					this.emit('allDone');	// 已停止工作，且没有其他任务，即为全部完成
				}
				this.queueTask();
			}).catch(() => {
				// 任务失败即不再继续后续任务，剩余所有任务均执行 workingCount-- 后，最后一个完成的检查到 workingCount === 0 即停止
				this._working = false;
				this._workingCount--;
				if (this.taskName) {
					globalTaskWorkingCount[this.taskName]--;
					this.globalPool.delete(this);
				}

				if (!this._workingCount) {
					this.emit('allDone');	// 已停止工作，且没有其他任务，即为全部完成
				}
				this.queueTask();
			});

			this._count++;	// 任务开始后计数 +1（一定会在 finally 前进行）
		}, 0);
	}
}

const hashWorkers: Worker[] = [];	// 所有任务共用
const hashWorkerRunningList: boolean[] = [];
const memLimit = 100 * 1000 * 1000;	// 已读取未哈希的数据量达到此值时转锁等待哈希；大小小于该值的文件读取完毕后无需清除

const toExactArrayBuffer = (chunk: Uint8Array): ArrayBuffer => {
	if (chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength && chunk.buffer instanceof ArrayBuffer) {
		return chunk.buffer;
	}
	return chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer;
};

/**
 * 添加一个上传任务。文件大小读出后将立刻返回
 * 完成上传后此函数将自动调用 mergeUploaded，需要传入在上传前生成的占位符 inputName
 */
export async function addUploadTask(server: Server, input: string | File, taskId: number, fileBaseName: string, inputName: string) {
	let fileSize = 0;
	let accessTime = 0, createTime = 0, modifyTime = 0;
	if (typeof input === 'string') {
		const stats: any = await nodeBridge.getLocalFileStats(input);
		if (stats) {
			fileSize = Number(stats.size) || 0;
			accessTime = Number(stats.atimeMs ?? stats.atime?.getTime?.() ?? 0) || 0;
			createTime = Number(stats.birthtimeMs ?? stats.birthtime?.getTime?.() ?? 0) || 0;
			modifyTime = Number(stats.mtimeMs ?? stats.mtime?.getTime?.() ?? 0) || 0;
		}
	} else {
		fileSize = input.size;
		modifyTime = input.lastModified;
	}
	if (fileSize === 0) {
		throw new Error('无法获取文件大小，上传失败');
	}
	const file: UploadFile = reactive({
		taskId,
		fileBaseName,
		chunks: [],
		url: typeof input === 'string' ? input : undefined,
		blob: typeof input === 'string' ? undefined : input,
		size: fileSize,
		status: 'waiting',
	});

	const segment = fileSize < 1 * 1000 * 1000 * 1000 ? 4 * 1000 * 1000 : 20 * 1000 * 1000;	// 小文件使用小分段，便于控制续传；大文件使用大分段，提高性能。但不能用太大的分段，否则在校验阶段会 OOM
	const expectedChunkCount = Math.ceil(fileSize / segment);
	// 基础信息收集完成，返回 file，剩余校验和上传工作在 timeout 后进行
	setTimeout(async () => {
		const releaseIdleWorkers = (activeCount: number) => {
			if (!activeCount && hashWorkers.length && (globalTaskPool['hashFile']?.size ?? 0) === 0) {
				hashWorkers.forEach((worker) => worker.terminate());
				hashWorkers.splice(0, hashWorkers.length);
				hashWorkerRunningList.splice(0, hashWorkerRunningList.length);
			}
		};
		if (file.cancelled) {
			return;
		}
		try {
		const appStore = useAppStore();
		const finalizeUploadFile = (nextStatus: UploadFile['status']) => {
			file.status = nextStatus;
			file.readTask = undefined;
			file.hashTask = undefined;
			file.uploadTask = undefined;
			if (file.cancelled) {
				return;
			}
			const siblings = server.data.uploadFiles.filter((uploadItem) => uploadItem.taskId === file.taskId);
			const hasActiveSibling = siblings.some((uploadItem) => (
				uploadItem !== file
				&& !uploadItem.cancelled
				&& ['waiting', 'reading', 'hashing', 'uploading', 'paused'].includes(uploadItem.status)
			));
			if (nextStatus !== 'paused' && !hasActiveSibling) {
				server.entity.setUploadStatus(file.taskId, false);
				if (appStore.currentServer === server && appStore.selectedTask.has(file.taskId)) {
					appStore.applySelectedTask();
				}
			}
		};
		server.entity.setUploadStatus(taskId, true);

		// 对每个分片进行文件读取，若读取错误则直接退出
		file.status = 'reading';
		const readDoneChunkIndexes: number[] = [];	// 供下一轮 hash 进行消费
		let readDone = 'false';
		let memUsed = 0;	// 也可通过遍历列表获得。但存起来就减少开销
		const ts1 = new SingleTaskScheduler({
			concurrency: 1,
			taskName: 'readFile',
			task: async (sts) => {
				if (file.cancelled) {
					throw '读取任务已取消';
				}
				const taskIndex = sts.count;
				const offset = taskIndex * segment;
				const chunkSize = Math.min(segment, fileSize - offset);
				if (chunkSize <= 0) {
					throw '读取任务即将结束';
				}
				if (memUsed >= memLimit) {
					await new Promise((resolve) => setTimeout(resolve, 150));	// 等待哈希转锁
				}
				if (file.cancelled) {
					throw '读取任务已取消';
				}
				let buffer: ArrayBuffer;
				const chunk: UploadChunk = {
					file,
					abortController: new AbortController(),
					buffer: undefined,
					status: 'reading',
					tryCount: 0,
					transferred: 0,
					size: chunkSize,
					hash: undefined,
				};
				file.chunks[taskIndex] = chunk;
				if (typeof input === 'string') {
					const localChunk = await nodeBridge.getLocalFileChunk(input, offset, chunkSize);
					if (!localChunk) {
						throw new Error(`无法读取本地文件分片: ${input}`);
					}
					buffer = toExactArrayBuffer(localChunk);
				} else {
					const blob = input.slice(offset, offset + chunkSize);
					buffer = (await blob.arrayBuffer()) as any;
				}
				chunk.buffer = buffer;
				chunk.status = 'hashing';	// 其实是等待 hashing
				readDoneChunkIndexes.push(taskIndex);
				memUsed += chunk.size;
				// await new Promise(r => setTimeout(r, 1000));
			},
		});
		file.readTask = ts1;
		ts1.on('allDone', () => {
			if (file.chunks.length === Math.ceil(fileSize / segment) && file.chunks.every((chunk) => chunk.status === 'hashing')) {
				readDone = 'done';
				console.log(`【${file.fileBaseName}】读取全部完成`)
			} else {
				readDone = 'cancelled';
				console.log(`【${file.fileBaseName}】读取中止或失败`);
			}
		});
		ts1.start();

		// 根据 CPU 数量划分成若干个 worker 任务
		file.status = 'hashing';
		const cpuCount = navigator.hardwareConcurrency - 1 || 4;
		if (!hashWorkers.length) {
			for (let i = 0; i < cpuCount; i++) {
				hashWorkers.push(new HashWorker());
				hashWorkerRunningList.push(false);
			}
		}

		// 通过 task 为 worker 分配任务
		const hashDoneChunkIndexes: number[] = [];	// 供下一轮 upload 进行消费
		// let hashDone = false;
		const ts2 = new SingleTaskScheduler({
			// concurrency: 1,
			concurrency: cpuCount,
			taskName: 'hashFile',
			task: async (sts) => {
				if (file.cancelled || readDone === 'cancelled') {
					throw '哈希计算即将中止'
				}
				if (!readDoneChunkIndexes.length) {
					if (readDone === 'done') {
						throw '哈希计算即将结束'
					} else {
						await new Promise((resolve) => setTimeout(resolve, 150));	// read 步骤还没读完，转锁
						return;
					}
				}
				// 检查哪个 worker 空闲，再取出待 hash 分片索引，避免无空闲 worker 时丢失分片索引
				const idleWorkerIndex = hashWorkerRunningList.findIndex((isRunning) => !isRunning);
				if (idleWorkerIndex >= 0) {
					const notHashedIndex = readDoneChunkIndexes.shift();
					if (notHashedIndex !== undefined && notHashedIndex >= 0) {
						const worker = hashWorkers[idleWorkerIndex];
						hashWorkerRunningList[idleWorkerIndex] = true;
						await new Promise((resolve, reject) => {
							worker.onmessage = (event) => {
								file.chunks[notHashedIndex].hash = event.data.hash;
								if (file.size <= memLimit) {
									// 在 memLimit 之内的文件不需要清除缓存重新读取
									file.chunks[notHashedIndex].buffer = event.data.buffer;	// buffer 还回来
								} else {
									// 否则不要缓存，等下面上传前再读取
									memUsed -= file.chunks[notHashedIndex].size;
								}
								hashWorkerRunningList[idleWorkerIndex] = false;
								hashDoneChunkIndexes.push(notHashedIndex);
								resolve(0);
							};
							worker.onerror = () => {
								hashWorkerRunningList[idleWorkerIndex] = false;
								readDone = 'cancelled';
								ts1.stop();
								reject(`【${notHashedIndex}】哈希计算错误`);
							};
							try {
								worker.postMessage(
									{ index: notHashedIndex, buffer: file.chunks[notHashedIndex].buffer },
									[file.chunks[notHashedIndex].buffer as ArrayBuffer],
								);
							} catch (postErr) {
								hashWorkerRunningList[idleWorkerIndex] = false;
								readDone = 'cancelled';
								ts1.stop();
								reject(postErr);
							}
						});
					}
				} else {
					await new Promise((resolve) => setTimeout(resolve, 150));	// worker 均忙碌，稍后重试
				}
			}
		})
		file.hashTask = ts2;
		ts2.start();
		// 等待所有 hash 完成
		await new Promise((resolve, reject) => {
			ts2.on('allDone', () => {
				const allHashed = !file.cancelled
					&& readDone === 'done'
					&& file.chunks.length === expectedChunkCount
					&& file.chunks.every((chunk) => Boolean(chunk?.hash));
				if (allHashed) {
					console.log(`【${file.fileBaseName}】哈希全部完成`);
					releaseIdleWorkers(ts2.globalPool.size);
					resolve(0);
				} else {
					console.log(`【${file.fileBaseName}】上传中止`);
					ts1.stop();
					file.status = 'error';
					releaseIdleWorkers(ts2.globalPool.size);
					reject(new Error('upload_cancelled'));
				}
			});
		});

		if (file.cancelled) {
			throw new Error('upload_cancelled');
		}

		// 获取到所有分片后，拼接 hash 并检查
		const concatedHash = CryptoJS.enc.Utf8.parse(file.chunks.map(c => c.hash).join(''));
		const fileHash = CryptoJS.SHA1(concatedHash).toString();
		const response = await fetch(`http://${server.entity.ip}:${server.entity.port}/api/v1/upload/check/`, {
			method: 'post',
			body: JSON.stringify({
				hashs: [`${fileBaseName}⬝${fileHash}`],	// 与服务器 mergeUploaded 的文件名逻辑保持相同
			}),
			headers: new Headers({
				'Content-Type': 'application/json',
				'Authorization': `Bearer ${server.entity.sessionId}`,
			}),
		});
		const responseText = await response.text();
		if (file.cancelled) {
			throw new Error('upload_cancelled');
		}
		if (!response.ok) {
			throw new Error(`检查整文件缓存失败 (HTTP ${response.status})`);
		}
		let content = JSON.parse(responseText) as number[];
		if (content[0]) {
			console.log(fileBaseName, '已缓存');
			try {
				if (file.cancelled) throw new Error('upload_cancelled');
				await server.entity.mergeUploaded(taskId, file.chunks.map((chunk) => chunk.hash), fileBaseName, inputName, { accessTime, createTime, modifyTime });
				for (const chunk of file.chunks) {
					chunk.buffer = undefined;		// 释放内存
					chunk.transferred = chunk.size;	// 显示上呈现完成状态
				}
				finalizeUploadFile('finished');
			} catch (mergeErr) {
				console.warn(`【${fileBaseName}】服务端合并缓存文件失败`, mergeErr);
				finalizeUploadFile('error');
			}
		} else {
			console.log(fileBaseName, '未缓存');
			// 若未缓存则检查分片缓存状态对各个分片进行上传。若出错则重试
			const response = await fetch(`http://${server.entity.ip}:${server.entity.port}/api/v1/upload/check/`, {
				method: 'post',
				body: JSON.stringify({
					hashs: file.chunks.map((chunk) => chunk.hash),
				}),
				headers: new Headers({
					'Content-Type': 'application/json',
					'Authorization': `Bearer ${server.entity.sessionId}`,
				}),
			});
			const responseText = await response.text();
			if (file.cancelled) {
				throw new Error('upload_cancelled');
			}
			if (!response.ok) {
				throw new Error(`检查分片缓存失败 (HTTP ${response.status})`);
			}
			const isCachedList = JSON.parse(responseText) as number[];
			file.status = 'uploading';
	
			const ts3 = new SingleTaskScheduler({
				concurrency: 2,
				taskName: 'uploadFile',
				task: async (sts) => {
					if (file.cancelled) {
						throw '上传任务已取消';
					}
					const chunkIndex = sts.count;
					if (chunkIndex >= file.chunks.length) {
						throw '上传任务即将结束';
					}
					const chunk = file.chunks[chunkIndex];
					if (isCachedList[chunkIndex]) {
						// 分片已缓存，直接标记为已完成，跳过上传
						chunk.status = 'finished';
						chunk.transferred = chunk.size;
						chunk.buffer = undefined;
						return;
					}

					const offset = chunkIndex * segment;
					const chunkSize = Math.min(segment, fileSize - offset);
					if (file.size > memLimit) {
						// chunk.buffer 已在前一步骤被清除，需要重新读取文件
						if (typeof input === 'string') {
							const localChunk = await nodeBridge.getLocalFileChunk(input, offset, chunkSize);
							if (!localChunk) {
								throw new Error(`无法读取本地文件分片: ${input}`);
							}
							chunk.buffer = toExactArrayBuffer(localChunk);
						} else {
							const blob = input.slice(offset, offset + chunkSize);
							chunk.buffer = (await blob.arrayBuffer()) as any;
						}
					}

					let tryCount = 0;
					let lastError: Error | undefined;
					while (tryCount++ < 3) {
						chunk.status = 'uploading';
						chunk.transferred = 0;
						try {
							await new Promise((resolve, reject) => {
								const form = new FormData();
								form.append('name', chunk.hash);
								const file_blob = new Blob([chunk.buffer]);
								form.append('file', file_blob, chunk.hash);
								const xhr = new XMLHttpRequest();
								xhr.timeout = 60000;
								const abortFunc = () => xhr.abort();
								const cleanup = () => {
									chunk.abortController.signal.removeEventListener('abort', abortFunc);
								};
								chunk.abortController.signal.addEventListener('abort', abortFunc);
								xhr.upload.addEventListener('progress', (event) => {
									chunk.transferred = event.loaded;
								}, false);
								xhr.onload = () => {
									cleanup();
									if (xhr.status >= 200 && xhr.status < 300) {
										console.log(`【${chunk.file.fileBaseName}】【${chunkIndex}】【${chunk.hash}】发送完成`);
										chunk.buffer = undefined; // 释放内存
										resolve(0);
									} else if (xhr.status >= 400 && xhr.status < 500) {
										reject(new Error(`网络请求故障 (${xhr.status})`));
									} else {
										reject(new Error(`服务器故障 (${xhr.status})`));
									}
								};
								xhr.onerror = () => {
									cleanup();
									reject(new Error('网络连接中断'));
								};
								xhr.ontimeout = () => {
									cleanup();
									reject(new Error('分片上传超时'));
								};
								xhr.onabort = () => {
									cleanup();
									reject(new Error('paused'));
								};
								xhr.open('post', `http://${server.entity.ip}:${server.entity.port}/api/v1/upload/file/`, true);
								xhr.setRequestHeader('Authorization', `Bearer ${server.entity.sessionId}`);
								xhr.send(form);
							});
							chunk.status = 'finished';
							chunk.transferred = chunk.size;
							lastError = undefined;
							break;
						} catch (err) {
							lastError = err instanceof Error ? err : new Error(String(err));
							if (lastError.message === 'paused') {
								chunk.status = 'paused';
								file.status = 'paused';
								chunk.buffer = undefined;
								throw lastError;
							}
							console.warn(`【${chunk.file.fileBaseName}】【${chunkIndex}】第 ${tryCount} 次上传失败：${lastError.message}`);
						}
					}
					if (chunk.status !== 'finished') {
						chunk.status = 'error';
						chunk.buffer = undefined;
						file.status = 'error';
						throw lastError || new Error(`【${chunk.file.fileBaseName}】【${chunkIndex}】分片上传失败`);
					}
				}
			});
			file.uploadTask = ts3;
			ts3.on('allDone', async () => {
				if (file.cancelled) {
					finalizeUploadFile('error');
					return;
				}
				if (file.chunks.every((chunk) => chunk.status === 'finished')) {
					// 全部上传完成，等待服务端真正合并成功后再标记完成；不依赖易竞态的 taskUpdate 事件计数
					console.log(`【${file.fileBaseName}】文件分片上传完成，等待服务端合并`);
					try {
						if (file.cancelled) throw new Error('upload_cancelled');
						await server.entity.mergeUploaded(file.taskId, file.chunks.map((chunk) => chunk.hash), file.fileBaseName, inputName, { accessTime, createTime, modifyTime });
						finalizeUploadFile('finished');
					} catch (mergeErr) {
						console.warn(`【${file.fileBaseName}】服务端合并分片失败`, mergeErr);
						finalizeUploadFile('error');
					}
				} else {
					console.log(`【${file.fileBaseName}】文件上传中止或失败`);
					finalizeUploadFile(file.status === 'paused' ? 'paused' : 'error');
				}
			});
			ts3.start();
		}
		} catch (err) {
			console.warn(`【${file.fileBaseName}】上传流程中止或出错`, err);
			for (const chunk of file.chunks) {
				if (chunk) chunk.buffer = undefined;
			}
			releaseIdleWorkers(0);
			const finalStatus: UploadFile['status'] = file.status === 'paused'
				? 'paused'
				: file.status === 'finished'
					? 'finished'
					: 'error';
			file.status = finalStatus;
			file.readTask = undefined;
			file.hashTask = undefined;
			file.uploadTask = undefined;
			if (!file.cancelled) {
				const hasActiveSibling = server.data.uploadFiles.some((uploadItem) => (
					uploadItem !== file
					&& !uploadItem.cancelled
					&& uploadItem.taskId === file.taskId
					&& ['waiting', 'reading', 'hashing', 'uploading', 'paused'].includes(uploadItem.status)
				));
				if (finalStatus !== 'paused' && !hasActiveSibling) {
					try {
						server.entity.setUploadStatus(taskId, false);
					} catch {}
				}
			}
		}
	}, 0);
	return file;
}

export function cancelUploadFile(file: {
	cancelled?: boolean;
	status: UploadFile['status'];
	chunks?: Array<{ abortController?: { abort: () => void }; buffer?: ArrayBuffer } | undefined>;
	readTask?: { stop: () => void };
	hashTask?: { stop: () => void };
	uploadTask?: { stop: () => void };
}): void {
	file.cancelled = true;
	file.status = 'error';
	file.readTask?.stop();
	file.hashTask?.stop();
	file.uploadTask?.stop();
	for (const chunk of file.chunks || []) {
		if (chunk) {
			try { chunk.abortController?.abort(); } catch {}
			chunk.buffer = undefined;
		}
	}
	file.readTask = undefined;
	file.hashTask = undefined;
	file.uploadTask = undefined;
}

export function pauseUploadTask(file: UploadFile) {

}
