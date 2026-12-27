import { spawn } from 'child_process';
import { log } from './utils';

const POWERSHELL_TIMEOUT_MS = 5000;

const runPowerShell = (script: string): Promise<void> => new Promise((resolve, reject) => {
	let settled = false;
	const finish = (error?: unknown) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		if (error !== undefined) {
			reject(error);
		} else {
			resolve();
		}
	};
	const child = spawn('powershell.exe', [
		'-NoProfile',
		'-ExecutionPolicy',
		'Bypass',
		'-Command',
		script,
	], {
		detached: false,
		shell: false,
		windowsHide: true,
	});
	const timer = setTimeout(() => {
		try {
			child.kill();
		} catch {}
		finish(new Error(`PowerShell process control timed out after ${POWERSHELL_TIMEOUT_MS}ms`));
	}, POWERSHELL_TIMEOUT_MS);
	child.on('error', (err) => finish(err));
	child.on('close', (code) => code === 0 ? finish() : finish(new Error(`PowerShell exited with code ${code}`)));
});

const suspendScript = (turnOn: boolean, pid: number) => `
$signature = @"
using System;
using System.Runtime.InteropServices;
public static class NativeProcess {
	[DllImport("ntdll.dll")]
	public static extern int NtSuspendProcess(IntPtr processHandle);
	[DllImport("ntdll.dll")]
	public static extern int NtResumeProcess(IntPtr processHandle);
	[DllImport("kernel32.dll", SetLastError = true)]
	public static extern IntPtr OpenProcess(UInt32 access, Boolean inheritHandle, UInt32 processId);
	[DllImport("kernel32.dll", SetLastError = true)]
	public static extern Boolean CloseHandle(IntPtr handle);
}
"@
Add-Type -TypeDefinition $signature -ErrorAction SilentlyContinue
$handle = [NativeProcess]::OpenProcess(0x0800 -bor 0x0400, $false, ${pid})
if ($handle -eq [IntPtr]::Zero) { exit 1 }
$rc = 0
try {
	$rc = ${turnOn ? '[NativeProcess]::NtSuspendProcess($handle)' : '[NativeProcess]::NtResumeProcess($handle)'}
} finally {
	[NativeProcess]::CloseHandle($handle) | Out-Null
}
if ($rc -ne 0) { exit 2 }
`;

const pidQueues = new Map<number, Promise<void>>();

export default {
	pauseNresumeProcess(turnON: boolean, pid: number): Promise<void> {
		if (process.platform !== 'win32') {
			return Promise.resolve();
		}
		if (!Number.isInteger(pid) || pid <= 0) {
			return Promise.reject(new Error(`Invalid process pid: ${pid}`));
		}
		const prev = pidQueues.get(pid) || Promise.resolve();
		const next = prev
			.catch(() => {})
			.then(() => runPowerShell(suspendScript(turnON, pid)))
			.catch((error) => {
				log.warn(`Windows process ${turnON ? 'pause' : 'resume'} failed for pid ${pid}: ${error}`);
				throw error;
			});
		const tracked = next.catch(() => {});
		pidQueues.set(pid, tracked);
		tracked.finally(() => {
			if (pidQueues.get(pid) === tracked) {
				pidQueues.delete(pid);
			}
		});
		return next;
	},
};
