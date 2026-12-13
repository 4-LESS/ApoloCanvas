export interface LocalLiveSyncConfig {
    hubUrl: string;
    token: string;
    deviceId: string;
    deviceName: string;
}

const STORAGE_KEY = 'apolo-canvas:live-sync-local-config:v1';

function randomDeviceId(): string {
    const bytes = new Uint8Array(6);
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
        globalThis.crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return 'dev_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function defaultDeviceName(): string {
    const ua = typeof globalThis.navigator !== 'undefined' ? globalThis.navigator.userAgent : '';
    if (/Android/i.test(ua)) return 'Android';
    if (/Windows/i.test(ua)) return 'Windows';
    if (/Mac/i.test(ua)) return 'macOS';
    if (/Linux/i.test(ua)) return 'Linux';
    return 'Device';
}

export function isValidHubUrl(url: string): boolean {
    const trimmed = url.trim();
    return /^wss?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed);
}

/**
 * Loads per-device Live Sync settings from `localStorage`.
 * Credentials and device identity intentionally stay out of `data.json` so Syncthing never syncs them.
 */
export function loadLocalLiveSyncConfig(): LocalLiveSyncConfig {
    const fallback: LocalLiveSyncConfig = {
        hubUrl: '',
        token: '',
        deviceId: randomDeviceId(),
        deviceName: defaultDeviceName(),
    };
    if (typeof globalThis.localStorage === 'undefined') return fallback;
    try {
        const raw = globalThis.localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback));
            return fallback;
        }
        const parsed = JSON.parse(raw) as Partial<LocalLiveSyncConfig>;
        const cfg: LocalLiveSyncConfig = {
            hubUrl: typeof parsed.hubUrl === 'string' ? parsed.hubUrl.trim() : '',
            token: typeof parsed.token === 'string' ? parsed.token.trim() : '',
            deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId.trim() ? parsed.deviceId.trim() : fallback.deviceId,
            deviceName: typeof parsed.deviceName === 'string' && parsed.deviceName.trim() ? parsed.deviceName.trim() : fallback.deviceName,
        };
        if (!parsed.deviceId) {
            globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
        }
        return cfg;
    } catch {
        return fallback;
    }
}

export function saveLocalLiveSyncConfig(patch: Partial<LocalLiveSyncConfig>): LocalLiveSyncConfig {
    const next: LocalLiveSyncConfig = {
        ...loadLocalLiveSyncConfig(),
        ...patch,
    };
    next.hubUrl = next.hubUrl.trim();
    next.token = next.token.trim();
    if (!next.deviceId.trim()) next.deviceId = randomDeviceId();
    if (!next.deviceName.trim()) next.deviceName = defaultDeviceName();
    if (typeof globalThis.localStorage !== 'undefined') {
        try {
            globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
            // Ignore storage quota errors
        }
    }
    return next;
}
