export const version = (() => {
    const info = typeof buildInfo !== 'undefined' ? buildInfo : undefined;
    let ret = info?.version || '5.43.6';
    if (!info) {
        ret += ' *';
    } else if (info.isDev && info.gitCommit) {
        ret += ` ${info.gitCommit}`;
    }
    return ret;
})();
export const buildNumber = 31;
//	1.0	1.1	2.0	2.1	2.2	2.3	2.4 2.5 2.6 3.0 4.0 4.1 4.2 4.3 4.4 4.5 5.0 5.1 5.2 5.3 5.40.2 5.40.3 5.41.0 5.42.0 5.43.0 5.43.1 5.43.2 5.43.3 5.43.4 5.43.5 5.43.6
