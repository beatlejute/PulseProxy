export const CHECK_WINDOW_GRACE_MS = 5000;

const windowHosts = new Set<string>();
const closeTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function openWindow(host: string): void {
    windowHosts.add(host);
    const existing = closeTimers.get(host);
    if (existing) {
        clearTimeout(existing);
        closeTimers.delete(host);
    }
}

export function closeWindow(host: string): void {
    const existing = closeTimers.get(host);
    if (existing) {
        clearTimeout(existing);
    }
    closeTimers.set(host, setTimeout(() => {
        windowHosts.delete(host);
        closeTimers.delete(host);
    }, CHECK_WINDOW_GRACE_MS));
}

export function isHostInWindow(host: string): boolean {
    return windowHosts.has(host);
}

export function isCheckUrl(url: string): boolean {
    return url.includes('_pulse_check=');
}

export function getWindowHosts(): string[] {
    return Array.from(windowHosts);
}
