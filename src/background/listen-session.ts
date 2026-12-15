import { ListenSession } from '../types';
import { ListenConfig } from '../shared/constants';
import { Storage } from '../shared/storage';
import { isCoveredBy, toListenEntry } from '../shared/listen-hosts';

export interface ListenRequestDetails {
    url: string;
    tabId: number;
    type: string;
}

export interface ListenStartParams {
    tabId: number;
    presetId: string | null;
    durationMin: number | null;
}

export type ListenStartResult =
    | { ok: true; presetId: string }
    | { ok: false; reason: 'ignoreList' | 'notHttp' | 'presetMissing' };

export type ListenStatusResponse =
    | { active: false }
    | {
        active: true;
        tabId: number;
        presetId: string;
        presetName: string;
        addedCount: number;
        endsAt: number | null;
    };

let session: ListenSession | null | undefined;
let pendingEntries: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let badgeHook: ((tabId: number) => void) | null = null;

// Пересчёт бейджа вкладки регистрирует background (updateTabBadge знает маршрут).
export function setListenBadgeHook(hook: (tabId: number) => void): void {
    badgeHook = hook;
}

function notifyBadge(tabId: number): void {
    if (!badgeHook) return;
    try {
        badgeHook(tabId);
    } catch {
        // Ошибка обновления бейджа не должна ломать сессию
    }
}

async function loadSession(): Promise<ListenSession | null> {
    if (session === undefined) {
        session = await Storage.getListenSession();
    }
    return session;
}

function scheduleFlush(): void {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushPending();
    }, ListenConfig.FLUSH_DELAY_MS);
}

async function flushPending(): Promise<void> {
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (pendingEntries.length === 0) return;

    const entries = pendingEntries;
    pendingEntries = [];

    const active = await loadSession();
    if (!active) return;

    const preset = await Storage.getPreset(active.presetId);
    if (!preset) {
        await clearSession(active);
        return;
    }

    const domains = [...preset.domains];
    const toAdd: string[] = [];
    for (const entry of entries) {
        if (isCoveredBy(entry, domains)) continue;
        domains.push(entry);
        toAdd.push(entry);
    }
    if (toAdd.length === 0) return;

    await Storage.updatePreset(active.presetId, { domains });

    if (session && session.presetId === active.presetId && session.tabId === active.tabId) {
        session = { ...session, addedCount: session.addedCount + toAdd.length };
        await Storage.setListenSession(session);
    }
}

async function clearSession(active: ListenSession): Promise<void> {
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    pendingEntries = [];
    session = null;
    await Storage.setListenSession(null);
    await chrome.alarms.clear(ListenConfig.ALARM_NAME).catch(() => {});
    notifyBadge(active.tabId);
}

export async function handleListenRequest(details: ListenRequestDetails): Promise<void> {
    const active = await loadSession();
    if (!active || details.tabId !== active.tabId) return;

    let url: URL;
    try {
        url = new URL(details.url);
    } catch {
        return;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:'
        && url.protocol !== 'ws:' && url.protocol !== 'wss:') {
        return;
    }

    const entry = toListenEntry(url.hostname, details.type === 'main_frame');
    if (!entry) return;

    pendingEntries.push(entry);
    scheduleFlush();
}

export async function startListening(params: ListenStartParams): Promise<ListenStartResult> {
    const { tabId, presetId, durationMin } = params;

    let url: URL;
    try {
        const tab = await chrome.tabs.get(tabId);
        url = new URL(tab.url ?? '');
    } catch {
        return { ok: false, reason: 'notHttp' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { ok: false, reason: 'notHttp' };
    }

    let targetPresetId: string;
    if (presetId === null) {
        const presets = await Storage.getPresets();
        const created = await Storage.addPreset({
            name: url.hostname,
            domains: [url.hostname],
            enabled: true,
            isDefault: false,
            order: presets.length,
            proxyId: null,
            publicPool: null,
        });
        targetPresetId = created.id;
    } else {
        const preset = await Storage.getPreset(presetId);
        if (!preset) return { ok: false, reason: 'presetMissing' };
        if (preset.isDefault) return { ok: false, reason: 'ignoreList' };
        targetPresetId = presetId;
    }

    // Одна сессия: новая заменяет текущую, накопленное старой записывается.
    await stopListening();

    const now = Date.now();
    const newSession: ListenSession = {
        tabId,
        presetId: targetPresetId,
        startedAt: now,
        endsAt: durationMin !== null ? now + durationMin * 60 * 1000 : null,
        addedCount: 0,
    };
    session = newSession;
    pendingEntries = [];
    await Storage.setListenSession(newSession);

    if (durationMin !== null) {
        await chrome.alarms.create(ListenConfig.ALARM_NAME, { delayInMinutes: durationMin });
    }

    notifyBadge(tabId);
    return { ok: true, presetId: targetPresetId };
}

export async function stopListening(): Promise<{ ok: true }> {
    const active = await loadSession();
    if (!active) {
        pendingEntries = [];
        if (flushTimer !== null) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }
        return { ok: true };
    }

    await flushPending();

    pendingEntries = [];
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    session = null;
    await Storage.setListenSession(null);
    await chrome.alarms.clear(ListenConfig.ALARM_NAME).catch(() => {});
    notifyBadge(active.tabId);
    return { ok: true };
}

export async function getListenStatus(): Promise<ListenStatusResponse> {
    const active = await loadSession();
    if (!active) return { active: false };

    const preset = await Storage.getPreset(active.presetId);
    return {
        active: true,
        tabId: active.tabId,
        presetId: active.presetId,
        presetName: preset?.name ?? '',
        addedCount: active.addedCount,
        endsAt: active.endsAt,
    };
}

// Загружает сессию из chrome.storage.session в память (вызывает init background)
export async function loadListenSession(): Promise<void> {
    await loadSession();
}

// Синхронная проверка по кэшу сессии — для путей пересчёта бейджа
export function getListeningTabId(): number | null {
    return session ? session.tabId : null;
}

export async function isListeningTab(tabId: number): Promise<boolean> {
    const active = await loadSession();
    return active !== null && active.tabId === tabId;
}

// Закрытие вкладки: сессия принадлежит только закрытой вкладке
export async function handleListenTabRemoved(tabId: number): Promise<void> {
    if (await isListeningTab(tabId)) {
        await stopListening();
    }
}

// Таймер остановки: возвращает true, если alarm относился к прослушиванию
export async function handleListenAlarm(alarmName: string): Promise<boolean> {
    if (alarmName !== ListenConfig.ALARM_NAME) return false;
    await stopListening();
    return true;
}
