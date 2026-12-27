import fs from 'fs';
import os from 'os';
import path from 'path';
import Conf from 'conf';

const resolveAppDataPath = (): string => {
    const home = os.homedir() || os.tmpdir();
    switch (process.platform) {
        case 'win32':
            return process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
        case 'darwin':
            return path.join(process.env.HOME || home, 'Library', 'Application Support');
        default:
            return process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || home, '.config');
    }
};

const createSafeConf = (cwd: string): Conf | null => {
    try {
        return new Conf({ cwd });
    } catch (error) {
        try {
            const corruptPath = path.join(cwd, 'config.json');
            if (fs.existsSync(corruptPath)) {
                fs.renameSync(corruptPath, `${corruptPath}.corrupt.${Date.now()}`);
            }
            return new Conf({ cwd });
        } catch {
            console.warn(`Failed to initialize Conf at ${cwd}:`, error);
            return null;
        }
    }
};

const appDataPath = resolveAppDataPath();
const komorebiConf = createSafeConf(path.join(appDataPath, 'Komorebi'));
const legacyConf = createSafeConf(path.join(appDataPath, 'FFBox'));

const localConfig = {
    get: async (key: string) => {
        if (!komorebiConf) {
            return legacyConf?.get(key);
        }
        const value = komorebiConf.get(key);
        return value === undefined ? legacyConf?.get(key) : value;
    },
    set: async (key: string, value: any) => {
        if (!komorebiConf) {
            return undefined;
        }
        return komorebiConf.set(key, value);
    },
    delete: async (key: string) => {
        if (!komorebiConf) {
            return undefined;
        }
        return komorebiConf.delete(key);
    },
};

export default localConfig;
