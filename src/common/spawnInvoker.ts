import { ChildProcess, spawn as spawnNode, SpawnOptions } from 'child_process';
import { getEnv } from './utils';

export enum ErrorType {
	DEAD = '启动异常', // 进程意外退出（启动异常）
	NON_EXISTENT = '文件不存在',  // 文件不存在
	NON_EXECUTABLE = '不是可执行文件',  // 不是可执行文件
	NO_PERMISSION = '无执行权限',  // 无执行权限
}
    
let spawnElectron: (...args: any) => ChildProcess;

if (getEnv() === 'electron-renderer') {
	spawnElectron = window.require('child_process').spawn;
}

export function spawnInvoker(command: string, args: ReadonlyArray<string> | undefined, options: SpawnOptions): Promise<ChildProcess> {
	if (getEnv() === 'browser') {
		return Promise.reject('非 electron 环境');
	}
	const spawn = (getEnv() === 'electron-renderer') ? spawnElectron : spawnNode;
	return new Promise((resolve, reject) => {
		let process: ChildProcess;

		let settled = false;
		const finishResolve = (child: ChildProcess) => {
			if (settled) return;
			settled = true;
			resolve(child);
		};
		const finishReject = (reason: any) => {
			if (settled) return;
			settled = true;
			reject(reason);
		};

		function trySpawn(times: number): void {
			try {
				process = spawn(command, args || [], options);
				process.once('spawn', () => {
					if (process.killed) {
						finishReject(ErrorType.DEAD);
					} else {
						finishResolve(process);
					}
				});
				process.once('error', (e) => {
					const err = e as any;
					if (err.code === 'EPERM' && times > 0) {
						setTimeout(() => {
							trySpawn(times - 1);
						}, 0);
						return;
					}
					if (err.code === 'ENOENT') {
						finishReject(ErrorType.NON_EXISTENT);
					} else if (err.code === 'EACCES' || err.code === 'EISDIR' || err.code === 'ENOEXEC') {
						finishReject(ErrorType.NON_EXECUTABLE);
					} else if (err.code === 'EPERM') {
						finishReject(ErrorType.NO_PERMISSION);
					} else {
						finishReject(ErrorType.DEAD);
					}
				});
			} catch (e: any) {
				if (e.code === 'EACCES' || e.code === 'EISDIR' || e.code === 'ENOEXEC') {
					finishReject(ErrorType.NON_EXECUTABLE);
				} else if (e.code === 'EPERM') {
					if (times === 0) {
						finishReject(ErrorType.NO_PERMISSION);
					} else {
						setTimeout(() => {
							trySpawn(times - 1);
						}, 0);
					}
				} else {
					finishReject(ErrorType.DEAD);
				}
			}
		}
		// Windows 中启动程序时可能遇到 EPERM 错误，重试有可能解决问题
		trySpawn(3);
	});
}
