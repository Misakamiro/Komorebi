import { execFile } from 'child_process';
import { MenuItem } from 'electron';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

export function getOs() {
	let platform : NodeJS.Platform = process.platform;
	switch (platform) {
		case 'win32':
			return 'Windows';
		case 'linux':
			return 'Linux';
		case 'darwin':
			return 'MacOS';
		default:
			return 'unknown';
	}
};

export function convertFFBoxMenuToElectronMenuTemplate(menuStr: string, webContents: Electron.WebContents): Partial<MenuItem>[] {
	let inputObj: any[];
	try {
		const parsed = JSON.parse(menuStr);
		if (!Array.isArray(parsed)) {
			return [];
		}
		inputObj = parsed;
	} catch {
		return [];
	}
	function dfs(input: any[]): Partial<MenuItem>[] {
		const output: Partial<MenuItem>[] = [];
		for (const inputMenuItem of input) {
			if (!inputMenuItem || typeof inputMenuItem !== 'object') {
				continue;
			}
			const value = inputMenuItem.value ?? inputMenuItem.label;
			const label = inputMenuItem.label ?? inputMenuItem.value;
			const outputMenuItem: Partial<Electron.MenuItem> = {
				checked: inputMenuItem.checked ?? false,
				enabled: inputMenuItem.disabled === true ? false : true,
				id: value,
				label,
				type: inputMenuItem.type,
				toolTip: inputMenuItem.toolTip,
				click: () => {
					if (!webContents.isDestroyed()) {
						webContents.send('menuItemClicked', value);
					}
				},
				submenu: Array.isArray(inputMenuItem.subMenu) ? dfs(inputMenuItem.subMenu) as any : undefined,
			};
			output.push(outputMenuItem);
		}
		return output;
	}
	return dfs(inputObj);
}

const runExecFile = (file: string, args: string[], timeout = 3000): Promise<string> =>
	new Promise((resolve, reject) => {
		execFile(file, args, { windowsHide: true, timeout }, (error, stdout) => {
			if (error) {
				reject(error);
				return;
			}
			resolve(String(stdout || ''));
		});
	});

export async function getMachineId(): Promise<string | undefined> {
	try {
		switch (process.platform) {
			case 'win32': {
				const regExe = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'REG.exe');
				const result = await runExecFile(regExe, ['QUERY', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']);
				return result.split('REG_SZ')[1]?.replace(/\r+|\n+|\s+/g, '').toLowerCase() || undefined;
			}
			case 'darwin': {
				const result = await runExecFile('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
				return result.split('IOPlatformUUID')[1]?.split('\n')[0]?.replace(/=|\s+|"/g, '').toLowerCase() || undefined;
			}
			case 'linux': {
				for (const candidate of ['/var/lib/dbus/machine-id', '/etc/machine-id']) {
					try {
						const content = (await fs.readFile(candidate, 'utf8')).trim();
						if (content) return content.toLowerCase();
					} catch {}
				}
				return os.hostname().toLowerCase() || undefined;
			}
			case 'freebsd': {
				const result = await runExecFile('kenv', ['-q', 'smbios.system.uuid']).catch(() => runExecFile('sysctl', ['-n', 'kern.hostuuid']));
				return result.replace(/\r+|\n+|\s+/g, '').toLowerCase() || undefined;
			}
			default:
				return undefined;
		}
	} catch {
		return undefined;
	}
}
