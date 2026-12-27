import EventEmitter from 'events';
import { ChildProcess, SpawnOptions, spawn } from 'child_process';
import { TypedEventEmitter } from '@common/utils';
import { spawnInvoker, ErrorType } from '@common/spawnInvoker';

interface ProcessInstanceEvent {
	data: (arg: { content: string }) => void;
	stderr: (arg: { content: string }) => void;
	finished: () => void;	// 正常退出时触发
	escaped: (arg: { code: number }) => void;	// 非正常退出（返回值不为 0）时触发
	closed: (arg: { code: number }) => void;	// 任何情况进程结束都触发
}

type Options = SpawnOptions & Partial<{
	stdoutParser: 'line' | 'json';  // 分割 stdout 的方式，若不指定则原样输出到 data 事件
	stderrAsStdOut: boolean;  // 为真时将 stderr 当作 stdout 输出到 data 事件，否则触发 stderr 事件
}>;

class ProcessInstance extends (EventEmitter as new () => TypedEventEmitter<ProcessInstanceEvent>) {
	private process: ChildProcess | null;
	private stringBuffer: string;
	private options: Options;
	// private requireStop: boolean;
	private jsonStringStack: Array<string>;
	private jsonStringBuffer: string;

	constructor() {
		super();
		this.reset();
	}

	/**
	 * 启动进程
	 */
	public start(url: string, params?: Array<string>, options?: Options): Promise<void> {
		if (this.process) {
			return Promise.reject(new Error('进程已启动'));
		}
		this.options = options || {};
		this.process = null;
		return new Promise((resolve, reject) => {
			spawnInvoker(url, params, options).then((_process) => {
				this.process = _process;
				this.mountSpawnEvents();
				resolve();
			}).catch((reason: ErrorType) => {
				reject(typeof reason === 'string' ? new Error(`${url} ${reason}`) : `${url} ${reason}`);
			});
		});
	}

	/**
	 * 向管道发送字符串
	 */
	public sendKey(key: string) {
		if (!this.process) {
			return;
		}
		this.process.stdin!.write(key);
	}

	/**
	 * 发送信号
	 */
	public sendSig(str: number) {
		if (!this.process) {
			return;
		}
		this.process.kill(str);
	}

	public getPid(): number | undefined {
		return this.process?.pid;
	}

	public killTree(): Promise<void> {
		const currentProcess = this.process;
		if (!currentProcess) {
			return Promise.resolve();
		}
		const pid = currentProcess.pid;
		if (!pid) {
			try {
				currentProcess.kill('SIGKILL');
			} catch {}
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			let done = false;
			const finish = () => {
				if (done) {
					return;
				}
				done = true;
				resolve();
			};
			this.once('closed', finish);
			const timer = setTimeout(finish, 3000);
			timer.unref?.();
			if (process.platform === 'win32') {
				try {
					const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
						detached: false,
						shell: false,
						windowsHide: true,
					});
					killer.once('error', () => {
						try {
							currentProcess.kill('SIGKILL');
						} catch {}
						finish();
					});
					killer.once('close', finish);
				} catch {
					try {
						currentProcess.kill('SIGKILL');
					} catch {}
					finish();
				}
			} else {
				try {
					currentProcess.kill('SIGKILL');
				} catch {}
				finish();
			}
		});
	}

	/**
	 * 用于在发生解析错误时清除解析缓冲区
	 */
	public clearBuffer() {
		this.stringBuffer = '';
		this.jsonStringBuffer = '';
		this.jsonStringStack.splice(0, this.jsonStringStack.length);
	}

	/**
	 * 挂载 spawn 事件
	 */
	private mountSpawnEvents() {
		this.process!.stdout!.on('data', (data) => {
			if (this.options.stdoutParser) {
				this.stdoutProcessing(data);
			} else {
				this.emit('data', { content: data });
			}
		});
		this.process!.stderr!.on('data', (data) => {
			if (this.options.stderrAsStdOut) {
				if (this.options.stdoutParser) {
					this.stdoutProcessing(data);
				} else {
					this.emit('data', { content: data });
				}
			} else {
				this.emit('stderr', { content: data });
			}
		});
		this.process!.on('close', (code) => {
			if (this.options.stdoutParser === 'line' && this.stringBuffer.length) {
				this.emit('data', { content: this.stringBuffer.replace(/\r$/, '') });
				this.stringBuffer = '';
			}
			this.emit('closed', { code });
			if (code === 0) {
				this.emit('finished');
			} else if (code) {
				this.emit('escaped', { code });
			}
			this.reset();
		});
	}

	/**
	 * 将 stdout/stderr 推入缓存中作进一步处理
	 */
	private stdoutProcessing(data: string | Buffer) {
		this.stringBuffer += data.toString();
		this.dataProcessing();
	}

	/**
	 * 管道消息处理
	 * @emits data，见 ProcessInstanceEvent
	 */
	private dataProcessing() {
		if (this.options.stdoutParser === 'line') {
			let start = 0;
			while (start < this.stringBuffer.length) {
				const lfPos = this.stringBuffer.indexOf('\n', start);
				const crPos = this.stringBuffer.indexOf('\r', start);
				let newLinePos = -1;
				if (lfPos >= 0 && crPos >= 0) {
					newLinePos = Math.min(lfPos, crPos);
				} else {
					newLinePos = lfPos >= 0 ? lfPos : crPos;
				}
				if (newLinePos < 0) {
					break;
				}
				const thisLine = this.stringBuffer.slice(start, newLinePos);
				this.emit('data', { content: thisLine });
				start = (this.stringBuffer[newLinePos] === '\r' && this.stringBuffer[newLinePos + 1] === '\n')
					? newLinePos + 2
					: newLinePos + 1;
			}
			if (start > 0) {
				this.stringBuffer = this.stringBuffer.slice(start);
			}
		} else if (this.options.stdoutParser === 'json') {
			// 括号平衡 JSON 分割器（支持字符串转义，遇不完整片段即停止等待下次 chunk）
			while (this.stringBuffer.length) {
				const startIdx = this.stringBuffer.search(/[\[{]/);
				if (startIdx < 0) {
					this.stringBuffer = '';
					return;
				}
				if (startIdx > 0) {
					this.stringBuffer = this.stringBuffer.slice(startIdx);
				}
				const stack: string[] = [];
				let inString = false;
				let escaped = false;
				let completeEnd = -1;
				for (let i = 0; i < this.stringBuffer.length; i++) {
					const char = this.stringBuffer[i];
					if (inString) {
						if (escaped) {
							escaped = false;
						} else if (char === '\\') {
							escaped = true;
						} else if (char === '"') {
							inString = false;
						}
						continue;
					}
					if (char === '"') {
						inString = true;
					} else if (char === '{' || char === '[') {
						stack.push(char);
					} else if (char === '}' || char === ']') {
						stack.pop();
						if (stack.length === 0) {
							completeEnd = i + 1;
							break;
						}
					}
				}
				if (completeEnd < 0) {
					return;
				}
				const chunk = this.stringBuffer.slice(0, completeEnd);
				this.stringBuffer = this.stringBuffer.slice(completeEnd);
				this.emit('data', { content: chunk });
			}
		}
	}

	/**
	 * 重置 ProcessInstance 状态
	 */
	private reset() {
		this.process = null;
		this.stringBuffer = '';
		this.options = {};
		this.jsonStringBuffer = '';
		this.jsonStringStack = [];
		// this.requireStop = false;
	}
}

export default ProcessInstance;
