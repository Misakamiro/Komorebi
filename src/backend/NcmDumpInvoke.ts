import { spawn, ChildProcess } from 'child_process';
import EventEmitter from 'events';
import { StringDecoder } from 'string_decoder';
import { spawnInvoker } from '@common/spawnInvoker';
import { TypedEventEmitter } from '@common/utils';
import { log } from './utils';
import osBridge from './osBridge';

interface NcmDumpMessage {
	message: string;
	type: 'normal' | 'error';
}

interface NcmDumpEvent {
	data: (arg: { content: string }) => void;
	closed: (errorCode: number, runningResult: 'success' | 'failed' | undefined) => void;
}

const MAX_NCMDUMP_MESSAGES = 500;

export class NcmDump extends (EventEmitter as new () => TypedEventEmitter<NcmDumpEvent>) {
	public process: ChildProcess | null = null;
	public messages: NcmDumpMessage[] = [];
	private runningResult: 'success' | 'failed' | undefined;
	private paused = false;
	private requireStop = false;
	private isClosed = false;
	private stopRequested: 'none' | 'soft' | 'force' = 'none';
	private pauseRequested = false;
	private stdoutDecoder = new StringDecoder('utf8');
	private stderrDecoder = new StringDecoder('utf8');

	constructor(path = 'ncmdump', params: Array<string> = []) {
		super();
		log.dev('启动 ncmdump', params.join(', '));
		spawnInvoker(path, params, {
			detached: false,
			shell: false,
			windowsHide: true,
		})
			.then((_process) => {
				log.dev(`ncmdump 进程启动，pid: ${_process.pid}`);
				this.process = _process;
				this.mountSpawnEvents();
				if (this.stopRequested === 'force') {
					this.forceKill(() => {});
				} else if (this.stopRequested === 'soft') {
					this.exit(() => {});
				} else if (this.pauseRequested) {
					void this.pause().catch(() => {});
				}
			})
			.catch((reason) => {
				this.isClosed = true;
				const message = `ncmdump 启动失败：${reason}`;
				this.pushMessage(message, 'error');
				this.emit('data', { content: message });
				this.emit('closed', 1, 'failed');
			});
	}

	private pushMessage(message: string, type: 'normal' | 'error'): void {
		if (this.messages.length >= MAX_NCMDUMP_MESSAGES) {
			const idx = this.messages.findIndex((m) => m.type !== 'error');
			if (idx >= 0) {
				this.messages.splice(idx, 1);
			} else {
				this.messages.shift();
			}
		}
		this.messages.push({ message, type });
	}

	private mountSpawnEvents(): void {
		this.process!.stdout!.on('data', (data: Buffer | string) => {
			const content = typeof data === 'string' ? data : this.stdoutDecoder.write(data);
			this.handleData(content, false);
		});
		this.process!.stderr!.on('data', (data: Buffer | string) => {
			const content = typeof data === 'string' ? data : this.stderrDecoder.write(data);
			this.handleData(content, true);
		});
		this.process!.on('close', (code, signal) => {
			const tailOut = this.stdoutDecoder.end();
			if (tailOut) this.handleData(tailOut, false);
			const tailErr = this.stderrDecoder.end();
			if (tailErr) this.handleData(tailErr, true);
			this.isClosed = true;
			const exitCode = code !== null ? code : (signal ? 1 : 0);
			if (!this.requireStop) {
				this.runningResult = exitCode === 0 ? 'success' : 'failed';
			}
			this.emit('closed', exitCode, this.runningResult);
		});
	}

	private handleData(content: string, isError = false): void {
		if (!content) {
			return;
		}
		this.pushMessage(content, isError ? 'error' : 'normal');
		this.emit('data', { content });
	}

	forceKill(callback: () => void): void {
		let done = false;
		let safetyTimer: ReturnType<typeof setTimeout> | null = null;
		const finish = () => {
			if (done) return;
			done = true;
			if (safetyTimer) {
				clearTimeout(safetyTimer);
				safetyTimer = null;
			}
			this.removeListener('closed', finish);
			callback();
		};
		this.requireStop = true;
		this.stopRequested = 'force';
		if (this.isClosed) {
			finish();
			return;
		}
		const currentProcess = this.process;
		if (!currentProcess) {
			this.once('closed', finish);
			safetyTimer = setTimeout(finish, 3000);
			return;
		}
		this.once('closed', finish);
		safetyTimer = setTimeout(() => {
			try {
				currentProcess.kill('SIGKILL');
			} catch {}
			finish();
		}, 3000);
		const pid = currentProcess.pid;
		if (!pid) {
			finish();
			return;
		}
		switch (process.platform) {
			case 'win32': {
				try {
					const killer = spawn('taskkill', ['/F', '/PID', String(pid)], {
						detached: false,
						shell: false,
						windowsHide: true,
					});
					killer.on('error', (error) => {
						log.warn(`ncmdump taskkill error: ${error}`);
						try { currentProcess.kill('SIGKILL'); } catch {}
						finish();
					});
				} catch (error) {
					log.warn(`ncmdump force kill failed: ${error}`);
					try { currentProcess.kill('SIGKILL'); } catch {}
					finish();
				}
				break;
			}
			default:
				try {
					currentProcess.kill('SIGKILL');
				} catch (error) {
					log.warn(`ncmdump force kill failed: ${error}`);
					finish();
				}
		}
	}

	exit(callback: () => void): void {
		let done = false;
		let escalateTimer: ReturnType<typeof setTimeout> | null = null;
		const finish = () => {
			if (done) return;
			done = true;
			if (escalateTimer) {
				clearTimeout(escalateTimer);
				escalateTimer = null;
			}
			this.removeListener('closed', finish);
			callback();
		};
		this.requireStop = true;
		if (this.stopRequested !== 'force') {
			this.stopRequested = 'soft';
		}
		if (this.isClosed) {
			finish();
			return;
		}
		const currentProcess = this.process;
		if (!currentProcess) {
			this.once('closed', finish);
			escalateTimer = setTimeout(() => this.forceKill(finish), 5000);
			return;
		}
		this.once('closed', finish);
		escalateTimer = setTimeout(() => {
			if (!done) {
				this.forceKill(finish);
			}
		}, 5000);
		const killSoft = () => {
			try {
				currentProcess.kill();
			} catch (error) {
				log.warn(`ncmdump soft exit failed: ${error}`);
				finish();
			}
		};
		if (this.paused || this.pauseRequested) {
			void this.resume()
				.catch((error) => {
					log.warn(`ncmdump resume before exit failed: ${error}`);
				})
				.finally(killSoft);
			return;
		}
		killSoft();
	}

	private pauseInFlight: Promise<void> | null = null;

	async pause(): Promise<void> {
		if (this.isClosed || this.paused) {
			return;
		}
		if (this.pauseInFlight) {
			this.pauseRequested = true;
			return this.pauseInFlight;
		}
		this.pauseRequested = true;
		if (!this.process) {
			return;
		}
		const pid = this.process.pid;
		if (!pid) {
			throw new Error('ncmdump process pid missing');
		}
		const doSuspend = async () => {
			switch (process.platform) {
				case 'win32':
					await osBridge.pauseNresumeProcess(true, pid);
					break;
				case 'linux':
				case 'darwin':
					await new Promise<void>((resolve, reject) => {
						const proc = spawn('kill', ['-STOP', String(pid)], {
							detached: false,
							shell: false,
						});
						proc.on('error', reject);
						proc.on('close', (code) => code === 0 ? resolve() : reject(new Error(`kill -STOP exited ${code}`)));
					});
					break;
			}
		};
		const op = doSuspend();
		this.pauseInFlight = op;
		try {
			await op;
		} finally {
			if (this.pauseInFlight === op) this.pauseInFlight = null;
		}
		if (!this.pauseRequested || this.isClosed) {
			this.paused = true;
			await this.resume().catch(() => {});
			return;
		}
		this.paused = true;
	}

	async resume(): Promise<void> {
		this.pauseRequested = false;
		if (this.pauseInFlight) {
			await this.pauseInFlight.catch(() => {});
		}
		if (this.isClosed || !this.paused || !this.process) {
			this.paused = false;
			return;
		}
		const pid = this.process.pid;
		if (!pid) {
			throw new Error('ncmdump process pid missing');
		}
		switch (process.platform) {
			case 'win32':
				await osBridge.pauseNresumeProcess(false, pid);
				break;
			case 'linux':
			case 'darwin':
				await new Promise<void>((resolve, reject) => {
					const proc = spawn('kill', ['-CONT', String(pid)], {
						detached: false,
						shell: false,
					});
					proc.on('error', reject);
					proc.on('close', (code) => code === 0 ? resolve() : reject(new Error(`kill -CONT exited ${code}`)));
				});
				break;
		}
		this.paused = false;
	}
}
