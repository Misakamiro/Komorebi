import { app, BrowserWindow } from 'electron';
import osBridge from './osBridge';

app.commandLine.appendSwitch("enable-transparent-visuals");

const windowInstances = new WeakMap<BrowserWindow, BlurWindowManager>();

class BlurWindowManager {
    private window: BrowserWindow;
    private on = false;

    constructor(window: BrowserWindow) {
        this.window = window;
    }

    enableEffect() {
        if (this.on || this.window.isDestroyed()) {
            return;
        }
        this.on = true;
        try {
            osBridge.setBlurBehindWindow(this.window, 1);
        } catch {}
    }

    disableEffect() {
        if (!this.on) {
            return;
        }
        this.on = false;
        if (this.window.isDestroyed()) {
            return;
        }
        try {
            osBridge.setBlurBehindWindow(this.window, 0);
        } catch {}
    }
}

export function setBlur(window: BrowserWindow, on: boolean) {
    if (!window || window.isDestroyed()) {
        return;
    }
    if (!windowInstances.has(window)) {
        windowInstances.set(window, new BlurWindowManager(window));
    }
    if (on) {
        windowInstances.get(window)?.enableEffect();
    } else {
        windowInstances.get(window)?.disableEffect();
    }
}

export function destroy(window: BrowserWindow) {
    const instance = windowInstances.get(window);
    if (instance) {
        instance.disableEffect();
        windowInstances.delete(window);
    }
}
