import { contextBridge, ipcRenderer, webFrame } from 'electron';

const SEND_CHANNELS = new Set([
    'minimize',
    'windowmode',
    'exitConfirm',
    'close',
    'jumpToUrl',
    'openFile',
    'revealInFolder',
    'showSystemNotification',
    'flashFrame',
    'setProgressBar',
    'openDevTools',
    'downloadFile',
    'downloadFiles',
    'triggerSystemMenu',
    'triggerSnapLayout',
    'appReady',
    'rendererReady',
    'setApplicationMenu',
    'setBlurBehindWindow',
]);

const INVOKE_CHANNELS = new Set([
    'getPathsCategorized',
    'listItemsInDirectory',
    'getLocalFileStats',
    'getLocalFileChunk',
    'startService',
    'getLocalServiceToken',
    'showOpenDialog',
    'readLicense',
    'getMachineId',
    'localConfig',
    'updaterGetState',
    'updaterCheck',
    'updaterDownload',
    'updaterCancel',
    'updaterInstall',
    'performPowerAction',
]);

const RECEIVE_CHANNELS = new Set([
    'exitConfirm',
    'downloadStatusChange',
    'downloadProgress',
    'debugMessage',
    'menuItemClicked',
    'updaterStateChange',
]);

// Map<channel, Map<originalListener, Set<wrappedListener>>>
const listenerMap = new Map();

const trackListener = (channel, listener, wrapped) => {
    let channelMap = listenerMap.get(channel);
    if (!channelMap) {
        channelMap = new Map();
        listenerMap.set(channel, channelMap);
    }
    let wrappedSet = channelMap.get(listener);
    if (!wrappedSet) {
        wrappedSet = new Set();
        channelMap.set(listener, wrappedSet);
    }
    wrappedSet.add(wrapped);
};

const untrackListener = (channel, listener, wrapped) => {
    const channelMap = listenerMap.get(channel);
    const wrappedSet = channelMap?.get(listener);
    if (wrappedSet) {
        wrappedSet.delete(wrapped);
        if (wrappedSet.size === 0) {
            channelMap.delete(listener);
        }
        if (channelMap.size === 0) {
            listenerMap.delete(channel);
        }
    }
};

const jsb = {
    platform: process.platform,
    ipcRenderer: {
        send(channel, ...args) {
            if (!SEND_CHANNELS.has(channel)) {
                return;
            }
            ipcRenderer.send(channel, ...args);
        },
        invoke(channel, ...args) {
            if (!INVOKE_CHANNELS.has(channel)) {
                return Promise.reject(new Error(`Blocked IPC invoke channel: ${channel}`));
            }
            return ipcRenderer.invoke(channel, ...args);
        },
        on(channel, listener) {
            if (!RECEIVE_CHANNELS.has(channel) || typeof listener !== 'function') {
                return () => {};
            }
            const wrapped = (_event, ...args) => listener(undefined, ...args);
            trackListener(channel, listener, wrapped);
            ipcRenderer.on(channel, wrapped);
            return () => {
                ipcRenderer.removeListener(channel, wrapped);
                untrackListener(channel, listener, wrapped);
            };
        },
        once(channel, listener) {
            if (!RECEIVE_CHANNELS.has(channel) || typeof listener !== 'function') {
                return () => {};
            }
            const wrapped = (_event, ...args) => {
                untrackListener(channel, listener, wrapped);
                listener(undefined, ...args);
            };
            trackListener(channel, listener, wrapped);
            ipcRenderer.once(channel, wrapped);
            return () => {
                ipcRenderer.removeListener(channel, wrapped);
                untrackListener(channel, listener, wrapped);
            };
        },
        removeListener(channel, listener) {
            if (!RECEIVE_CHANNELS.has(channel)) {
                return this;
            }
            const channelMap = listenerMap.get(channel);
            const wrappedSet = channelMap?.get(listener);
            if (wrappedSet) {
                for (const wrapped of wrappedSet) {
                    ipcRenderer.removeListener(channel, wrapped);
                }
                channelMap.delete(listener);
                if (channelMap.size === 0) {
                    listenerMap.delete(channel);
                }
            }
            return this;
        },
        removeAllListeners(channel) {
            if (!RECEIVE_CHANNELS.has(channel)) {
                return this;
            }
            listenerMap.delete(channel);
            ipcRenderer.removeAllListeners(channel);
            return this;
        },
    },
    webFrame: {
        insertCSS(css) {
            return webFrame.insertCSS(css);
        },
        setZoomFactor(factor) {
            if (typeof factor === 'number' && Number.isFinite(factor) && factor > 0) {
                webFrame.setZoomFactor(factor);
            }
        },
        setZoomLevel(level) {
            if (typeof level === 'number' && Number.isFinite(level)) {
                webFrame.setZoomLevel(level);
            }
        },
        getZoomLevel() {
            return webFrame.getZoomLevel();
        },
        get zoomLevel() {
            return webFrame.getZoomLevel();
        },
    },
};

contextBridge.exposeInMainWorld('jsb', jsb);
ipcRenderer.send('rendererReady');

