import { app, BrowserWindow, nativeTheme } from 'electron';
import osBridge from './osBridge';

app.commandLine.appendSwitch("enable-transparent-visuals");

const windowInstances = new WeakMap<BrowserWindow, BlurWindowManager>();

class BlurWindowManager {
    private window: BrowserWindow;
    private on = false;
    private marginTimer: NodeJS.Timeout | null = null;

    constructor(window: BrowserWindow) {
        this.window = window;
    }

    mountEvents() {
        let onWindowShow = () => {
            if (this.window.isDestroyed()) return;
            this.applyEffect();
            setTimeout(() => {
                if (this.window.isDestroyed()) return;
                this.window.hide();
                this.window.show();
            }, 60);
        }
        this.window.on('show', onWindowShow);
        this.window.on('close', () => this.disableEffect());
    }

    applyEffect() {
        if (this.window.isDestroyed()) return;
        osBridge.setBlurBehindWindow(this.window, this.on ? 1 : 0);
    }

    enableEffect() {
        if (this.on || this.window.isDestroyed()) {
            return;
        }
        this.on = true;
        osBridge.setBlurBehindWindow(this.window, 1);
        if (this.marginTimer) {
            clearInterval(this.marginTimer);
            this.marginTimer = null;
        }
        let retryCount = 0;
        this.marginTimer = setInterval(() => {
            if (this.window.isDestroyed()) {
                if (this.marginTimer) {
                    clearInterval(this.marginTimer);
                    this.marginTimer = null;
                }
                return;
            }
            try {
               osBridge.setBlurBehindWindow(this.window, 2);
               retryCount++;
               if (retryCount >= 10) {
                    clearInterval(this.marginTimer!);
                    this.marginTimer = null;
               }
            } catch (error) {
                if (this.marginTimer) {
                    clearInterval(this.marginTimer);
                    this.marginTimer = null;
                }
            }
        }, 120);
        setTimeout(() => {
            if (this.window.isDestroyed()) return;
            this.window.hide();
            this.window.show();
        }, 60);
    }

    disableEffect() {
        if (!this.on) {
            return;
        }
        this.on = false;
        if (this.marginTimer) {
            clearInterval(this.marginTimer);
            this.marginTimer = null;
        }
        if (this.window.isDestroyed()) {
            return;
        }
        osBridge.setBlurBehindWindow(this.window, 0);
        setTimeout(() => {
            if (this.window.isDestroyed()) return;
            this.window.hide();
            this.window.show();
        }, 60);
    }
}

export function setBlur(window: BrowserWindow, on: boolean) {
    if (!windowInstances.has(window)) {
        windowInstances.set(window, new BlurWindowManager(window));
    }
    if (on) {
        windowInstances.get(window).enableEffect();
    } else {
        windowInstances.get(window).disableEffect();
    }
}

export function destroy(window: BrowserWindow) {
    windowInstances.delete(window);
}
