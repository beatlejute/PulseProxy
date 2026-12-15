import { ProxyManager } from './proxy-manager';
import { IconManager } from './icon-manager';
import { getMark } from './geo-block-marks';
import { handleGeoBlockResponse, handleGeoBlockRedirect } from './geo-block-handler';
import { PublicPoolScheduler } from './public-pool-scheduler';
import {
    handleListenRequest,
    startListening,
    stopListening,
    getListenStatus,
    getListeningTabId,
    loadListenSession,
    handleListenTabRemoved,
    handleListenAlarm,
    setListenBadgeHook,
} from './listen-session';
import { Storage } from '../shared/storage';
import { I18n } from '../shared/i18n';
import { SyncService } from '../storage/sync-service';
import { StorageKeys, SYNC_STORAGE_KEYS, ProxyState, PublicPoolCheckConfig, CheckSiteConfig, ListenConfig } from '../shared/constants';
import { ExtensionMessage, StorageChanges, CheckProxyResult, CheckProxyBatchItemResult, CheckProxyBatchResponse, CheckProxyBatchStep2Evidence, ProxyServer } from '../types';
import { trackEvent, sendGA4Event } from '../shared/analytics';
import { isHostInWindow, isCheckUrl, openWindow, closeWindow } from './check-window';
import { resolveCheckSite } from '../shared/check-site';

const HEARTBEAT_ALARM = 'ga4_heartbeat';
const HEARTBEAT_INTERVAL_MIN = 10080;

export const publicPoolScheduler = new PublicPoolScheduler({
    runBatch: (proxies, checkSite, skipStep1) => checkProxyBatch(proxies, checkSite, skipStep1),
    refreshProxy: () => ProxyManager.refreshIfConnected(),
});

console.log('Background: Starting...');

// Push локальных изменений sync-ключей в облако — только из background:
// debounce-таймер в попапе умирает при его закрытии, и запись терялась
// (состояние откатывалось при следующем открытии попапа).
// Регистрация на верхнем уровне — синхронно, чтобы событие будило service worker.
SyncService.registerLocalToCloudSync();

chrome.runtime.onInstalled.addListener(async (details) => {
    if (details.reason === 'install') {
        await chrome.storage.local.set({
            ga4_install_ts: Date.now(),
            ga4_activation_count: 0
        });

        await trackEvent('extension_installed', {
            extension_version: chrome.runtime.getManifest().version,
            browser_language: navigator.language,
            install_source: 'chrome_web_store'
        });

        chrome.alarms.create(HEARTBEAT_ALARM, {
            delayInMinutes: HEARTBEAT_INTERVAL_MIN,
            periodInMinutes: HEARTBEAT_INTERVAL_MIN
        });

        chrome.tabs.create({ url: 'welcome.html' });
        await trackEvent('onboarding_started', {
            extension_version: chrome.runtime.getManifest().version,
            referrer: details.reason
        });
    }
});

// Uninstall Survey URL
chrome.runtime.setUninstallURL(
  'https://docs.google.com/forms/d/e/1FAIpQLSdKIlHWDWm-uBlQzHJcohqACl2RotbZ6ckShDC0-SyWlk_Y-g/viewform'
);

// Обработчик изменений в storage
Storage.onChange(async (changes: StorageChanges, area: string) => {
    // Обработка локальных изменений
    if (area === 'local') {
        if (StorageKeys.TARGET_STATE in changes) {
            ProxyManager.toggle();
        }

        if (StorageKeys.CURRENT_STATE in changes) {
            IconManager.update();
            publicPoolScheduler.sync();
        }

        if (StorageKeys.PRESETS in changes) {
            publicPoolScheduler.sync();
        }

        if (StorageKeys.PUBLIC_POOL_GEO_EXCLUSIONS in changes) {
            ProxyManager.refreshIfConnected();
        }

        // Смена языка в настройках: перечитать каталог и переписать подсказки
        // открытых вкладок — без перезапуска service worker.
        if (StorageKeys.LANGUAGE in changes) {
            await I18n.init();
            await refreshAllTabBadges();
        }
    }

    // Обработка синхронизируемых изменений (с другого устройства)
    if (area === 'sync') {
        console.log('Background: Sync storage changed:', Object.keys(changes));

        // Если изменились пресеты или прокси - переинициализируем прокси
        if (StorageKeys.PRESETS in changes || StorageKeys.PROXIES in changes) {
            console.log('Background: Presets or proxies changed from sync, reinitializing...');
            await ProxyManager.init();
            publicPoolScheduler.sync();
        }
    }
});

// Обработчик сообщений
chrome.runtime.onMessage.addListener((message: any, sender, sendResponse) => {
    console.log('Background: Received message:', message);

    switch (message.action) {
        case 'toggleProxy':
            // После toggle обновляем бейджи всех вкладок: смена proxyByDefault при
            // уже подключённом прокси не меняет currentState, и слушатель смены
            // состояния бейджи не обновит. Ждём завершения toggle — до этого
            // routing-кэш ещё старый.
            // Активный батч публичных прокси отменяем до toggle: его finally
            // восстановил бы состояние прокси, снятое ДО батча, поверх нового.
            void (async () => {
                await abortActiveCheckBatch();
                await ProxyManager.toggle();
                await refreshAllTabBadges();
            })();
            break;
        case 'resetProxyCache':
            ProxyManager.resetCache();
            sendResponse({ success: true });
            break;
        case 'updateIcon':
            if (message.iconPath) {
                IconManager.setIcon(message.iconPath);
            }
            break;
        case 'checkProxy':
            if (message.proxy) {
                checkProxy(message.proxy).then(sendResponse).catch(() => sendResponse('error'));
                return true;
            }
            break;
        case 'checkProxyBatch':
            if (message.proxies?.length) {
                checkProxyBatch(message.proxies, message.checkSite, message.skipStep1)
                    .then(sendResponse)
                    .catch(() => sendResponse({ results: message.proxies.map(() => 'error') }));
                return true;
            }
            break;
        case 'abortCheckBatch':
            abortActiveCheckBatch().then(() => sendResponse({ success: true }));
            return true;
        case 'deleteProxy':
            if (message.proxyId) {
                console.log('Background: Deleting proxy via Storage API:', message.proxyId);
                Storage.deleteProxy(message.proxyId)
                    .then(() => {
                        console.log('Background: Proxy deleted successfully');
                        sendResponse({ success: true });
                    })
                    .catch((e: unknown) => {
                        console.error('Background: Error deleting proxy:', e);
                        sendResponse({ success: false, error: String(e) });
                    });
                return true;
            }
            break;
        case 'trackGA4Event':
            sendGA4Event(message.eventName, message.params)
                .then(() => sendResponse({ success: true }))
                .catch((e: unknown) => sendResponse({ success: false, error: String(e) }));
            return true;
        case 'listenStart':
            startListening({
                tabId: message.tabId,
                presetId: message.presetId ?? null,
                durationMin: message.durationMin ?? null,
            })
                .then(sendResponse)
                .catch(() => sendResponse({ ok: false, reason: 'presetMissing' }));
            return true;
        case 'listenStop':
            stopListening()
                .then(sendResponse)
                .catch(() => sendResponse({ ok: true }));
            return true;
        case 'listenStatus':
            getListenStatus()
                .then(sendResponse)
                .catch(() => sendResponse({ active: false }));
            return true;
        default:
            console.log('Background: Unknown action:', message.action);
    }
});

// Слушатель регистрируется на верхнем уровне, чтобы событие будило service worker;
// вкладку фильтрует обработчик по сессии из chrome.storage.session.
if (chrome.webRequest.onBeforeRequest) {
    chrome.webRequest.onBeforeRequest.addListener(
        (details) => {
            void handleListenRequest(details);
            return undefined;
        },
        { urls: ['<all_urls>'] }
    );
}

// Proxy error detection
const PROXY_ERRORS = [
    'net::ERR_PROXY_CONNECTION_FAILED',
    'net::ERR_TUNNEL_CONNECTION_FAILED',
    'net::ERR_PROXY_AUTH_UNSUPPORTED',
    'net::ERR_SOCKS_CONNECTION_FAILED',
    'net::ERR_TIMED_OUT',
    'net::ERR_EMPTY_RESPONSE',
];

chrome.webRequest.onErrorOccurred.addListener(
    async (details) => {
        try {
            const host = new URL(details.url).host;
            if (isHostInWindow(host) || isCheckUrl(details.url)) return;
        } catch {
            // ignore malformed URL
        }
        if (!PROXY_ERRORS.includes(details.error)) return;

        const currentState = await Storage.getCurrentState();
        if (currentState !== ProxyState.CONNECTED) return;

        const route = ProxyManager.getRouteForUrl(details.url);
        if (route === null) return;

        if (route.kind === 'pool') {
            updateTabBadge(details.tabId, details.url);
            reapplyTabBadgeOnNextComplete(details.tabId, details.url);
            publicPoolScheduler.requestRecheck();
            return; // не записывать errorProxy, не менять state на ERROR
        }

        const proxyLabel = ProxyManager.getProxyForUrl(details.url);
        if (!proxyLabel) return;

        console.log('Background: Proxy error detected:', details.error, 'proxy:', proxyLabel, 'url:', details.url);
        await chrome.storage.local.set({ [StorageKeys.ERROR_PROXY]: proxyLabel });
        await Storage.setCurrentState(ProxyState.ERROR);
    },
    { urls: ['<all_urls>'] }
);

// Auto-recover from error state when a proxied request succeeds
chrome.webRequest.onCompleted.addListener(
    async (details) => {
        try {
            const host = new URL(details.url).host;
            if (isHostInWindow(host) || isCheckUrl(details.url)) return;
        } catch {
            // ignore malformed URL
        }
        const currentState = await Storage.getCurrentState();
        if (currentState !== ProxyState.ERROR) return;

        const proxyLabel = ProxyManager.getProxyForUrl(details.url);
        if (!proxyLabel) return;

        console.log('Background: Proxy recovered, successful request via', proxyLabel, 'url:', details.url);
        await chrome.storage.local.remove(StorageKeys.ERROR_PROXY);
        await Storage.setCurrentState(ProxyState.CONNECTED);
    },
    { urls: ['<all_urls>'] }
);

// Гео-блок на маршруте kind: 'own': 451 и сигнатуры помечают вкладку,
// обычный ответ и запросы вне своего прокси метку не ставят.
if (chrome.webRequest.onResponseStarted) {
    chrome.webRequest.onResponseStarted.addListener(
        handleGeoBlockResponse,
        { urls: ['<all_urls>'], types: ['main_frame'] },
        ['responseHeaders']
    );
    chrome.webRequest.onResponseStarted.addListener(
        handleGeoBlockResponse,
        { urls: ['https://api.openai.com/*', 'https://api.anthropic.com/*'] },
        ['responseHeaders']
    );
}

if (chrome.webRequest.onBeforeRedirect) {
    chrome.webRequest.onBeforeRedirect.addListener(
        handleGeoBlockRedirect,
        { urls: ['<all_urls>'], types: ['main_frame'] }
    );
    chrome.webRequest.onBeforeRedirect.addListener(
        handleGeoBlockRedirect,
        { urls: ['https://api.openai.com/*', 'https://api.anthropic.com/*'] }
    );
}

// Proxy connectivity check — use HTTP to avoid CONNECT tunnel issues with HTTP proxies
const CHECK_PROXY_URL = 'http://example.com/';
const CHECK_PROXY_TIMEOUT_MS = 15000;

let isChecking = false;

export function getIsChecking(): boolean {
    return isChecking;
}

export function resetIsChecking(): void {
    isChecking = false;
}

async function checkProxy(proxy: NonNullable<ExtensionMessage['proxy']>): Promise<CheckProxyResult> {
    // Одиночная проверка (пользователь добавляет прокси) приоритетнее фонового
    // батча публичных прокси — снимаем батч и дожидаемся восстановления настроек.
    await abortActiveCheckBatch();
    if (isChecking) {
        return 'error';
    }
    isChecking = true;

    const { type, host, port, username, password } = proxy;
    console.log('Background: Checking proxy:', `${type}://${host}:${port}`);

    const wasConnected = (await Storage.getCurrentState()) === ProxyState.CONNECTED;

    if (username && password) {
        ProxyManager.addTemporaryCredentials(host, port, username, password);
    }

    let checkHost: string | undefined;
    try {
        const checkSite = resolveCheckSite(
            await Storage.getProxyCheckSite(),
            await Storage.getProxyCheckCustomUrl()
        );
        const testId = crypto.randomUUID();
        const testProxy: Partial<ProxyServer> = { type, host, port };
        const pacScript = await ProxyManager.generateCheckPacScript(testProxy, testId, checkSite);

        if (checkSite.mode === 'https-host') {
            checkHost = checkSite.host;
            openWindow(checkHost);
        }

        await new Promise<void>(resolve => {
            chrome.proxy.settings.set(
                { value: { mode: 'pac_script', pacScript: { data: pacScript } }, scope: 'regular' },
                resolve
            );
        });

        const url = checkSite.mode === 'http-marker'
            ? `${checkSite.url}?_pulse_check=${testId}`
            : checkSite.url;
        let response: Response;
        try {
            // Bypass HTTP cache — the test must hit the network via PAC, not return a cached response.
            response = await fetch(url, {
                signal: AbortSignal.timeout(CHECK_PROXY_TIMEOUT_MS),
                cache: 'no-store',
                ...(checkSite.mode === 'https-host' ? {
                    redirect: 'manual' as const,
                    credentials: 'omit' as const,
                } : { headers: {
                    'Cache-Control': 'no-cache',
                    'Pragma': 'no-cache',
                } }),
            });
        } catch (e) {
            if (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
                return 'timeout';
            }
            return 'error';
        }

        if (checkSite.mode === 'https-host') {
            return response.type === 'opaqueredirect' || !checkSite.failStatuses.includes(response.status)
                ? 'ok' : 'error';
        }
        return response.ok ? 'ok' : 'error';
    } catch (e) {
        if (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
            return 'timeout';
        }
        return 'error';
    } finally {
        if (checkHost) closeWindow(checkHost);
        isChecking = false;
        ProxyManager.removeTemporaryCredentials(host, port);
        await ProxyManager.restoreAfterCheck(wasConnected);
    }
}

// === Батч-проверка публичных прокси ===
// HTTP marker checks share a PAC; HTTPS host checks must run sequentially.
// The mutex and restoration cover both steps because proxy settings are global.

let activeBatchAbort: AbortController | null = null;
let activeBatchDone: Promise<unknown> | null = null;

export async function abortActiveCheckBatch(): Promise<void> {
    activeBatchAbort?.abort();
    if (activeBatchDone) {
        try {
            await activeBatchDone;
        } catch {
            // Результат отменённого батча не нужен
        }
    }
}

// AbortSignal.any недоступен в старых окружениях — комбинируем вручную
function combineAbortSignals(...signals: AbortSignal[]): AbortSignal {
    const controller = new AbortController();
    for (const signal of signals) {
        if (signal.aborted) {
            controller.abort();
            break;
        }
        signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return controller.signal;
}

async function checkProxyBatch(
    proxies: NonNullable<ExtensionMessage['proxies']>,
    checkSite?: ExtensionMessage['checkSite'],
    skipStep1?: ExtensionMessage['skipStep1']
): Promise<CheckProxyBatchResponse> {
    if (isChecking) {
        return { busy: true };
    }
    isChecking = true;
    const abortController = new AbortController();
    activeBatchAbort = abortController;

    const run = (async (): Promise<CheckProxyBatchResponse> => {
        const wasConnected = (await Storage.getCurrentState()) === ProxyState.CONNECTED;
        try {
            const resolvedCheckSite = checkSite ?? resolveCheckSite(
                await Storage.getProxyCheckSite(),
                await Storage.getProxyCheckCustomUrl()
            );
            const entries = proxies.map(({ type, host, port }) => ({
                proxy: { type, host, port } as Partial<ProxyServer>,
                testId: crypto.randomUUID(),
            }));
            const applyCheckPac = (data: string) => new Promise<void>(resolve => {
                chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data } }, scope: 'regular' }, resolve);
            });
            if (!skipStep1) {
                const pacScript = await ProxyManager.generateBatchCheckPacScript(entries, resolveCheckSite('example', ''));
                await applyCheckPac(pacScript);
            }

            const step1Results = skipStep1
                ? proxies.map((): CheckProxyBatchItemResult => 'ok')
                : await Promise.all(entries.map(async ({ testId }): Promise<CheckProxyBatchItemResult> => {
                    try {
                        const response = await fetch(`${CHECK_PROXY_URL}?_pulse_check=${testId}`, {
                            signal: combineAbortSignals(AbortSignal.timeout(CHECK_PROXY_TIMEOUT_MS), abortController.signal),
                            cache: 'no-store',
                            headers: {
                                'Cache-Control': 'no-cache',
                                'Pragma': 'no-cache',
                            },
                        });
                        return response.ok ? 'ok' : 'error';
                    } catch (e) {
                        if (abortController.signal.aborted) {
                            return 'aborted';
                        }
                        if (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
                            return 'timeout';
                        }
                        return 'error';
                    }
                }));

            const identity = { checkSiteKey: resolvedCheckSite.key, checkSiteUrl: resolvedCheckSite.url };
            if (resolvedCheckSite.mode === 'http-marker') {
                return { results: step1Results, step1Results, ...identity };
            }

            const results = [...step1Results];
            const step2Evidence: CheckProxyBatchStep2Evidence[] = proxies.map(() => ({ outcome: 'aborted' }));
            const deadline = Date.now() + CheckSiteConfig.STEP2_BUDGET_MS;
            for (let i = 0; i < entries.length; i++) {
                if (step1Results[i] !== 'ok') continue;
                results[i] = 'aborted';
                if (abortController.signal.aborted || Date.now() >= deadline) continue;

                const { proxy, testId } = entries[i];
                const pacScript = await ProxyManager.generateCheckPacScript(proxy, testId, resolvedCheckSite);
                if (abortController.signal.aborted || Date.now() >= deadline) continue;
                openWindow(resolvedCheckSite.host);
                let timeout: ReturnType<typeof setTimeout> | undefined;
                try {
                    await applyCheckPac(pacScript);
                    const remaining = deadline - Date.now();
                    if (abortController.signal.aborted || remaining <= 0) continue;
                    const timedOut = new AbortController();
                    const budgetLimited = remaining <= CheckSiteConfig.STEP2_TIMEOUT_MS;
                    timeout = setTimeout(() => timedOut.abort(), Math.min(remaining, CheckSiteConfig.STEP2_TIMEOUT_MS));
                    try {
                        const response = await fetch(resolvedCheckSite.url, {
                            signal: combineAbortSignals(timedOut.signal, abortController.signal),
                            redirect: 'manual', credentials: 'omit', cache: 'no-store',
                        });
                        const redirect = response.type === 'opaqueredirect';
                        const siteOk = redirect || !resolvedCheckSite.failStatuses.includes(response.status);
                        step2Evidence[i] = {
                            outcome: redirect ? 'opaqueredirect' : 'http',
                            status: response.status, siteOk,
                        };
                    } catch (e) {
                        if (abortController.signal.aborted || (budgetLimited && timedOut.signal.aborted)) continue;
                        const isTimeout = timedOut.signal.aborted ||
                            (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError'));
                        step2Evidence[i] = { outcome: isTimeout ? 'timeout' : 'networkError', siteOk: false };
                    }
                } finally {
                    if (timeout !== undefined) clearTimeout(timeout);
                    closeWindow(resolvedCheckSite.host);
                }
            }

            // Classify only after every attempt: a later success can control an earlier failure.
            const positiveControlIndex = step2Evidence.findIndex(e => e.siteOk === true);
            const siteInconclusive = positiveControlIndex === -1;
            const attempted = step2Evidence.filter(e => e.outcome !== 'aborted');
            const siteUnreachable = attempted.length >= CheckSiteConfig.SITE_UNREACHABLE_MIN &&
                attempted.every(e => e.outcome === 'networkError' || e.outcome === 'timeout');
            step2Evidence.forEach((e, i) => {
                if (e.outcome === 'aborted') return;
                if (e.siteOk) {
                    e.classification = 'siteSuccess';
                    results[i] = 'ok';
                } else if (e.outcome === 'http') {
                    e.classification = 'httpFailure';
                    results[i] = siteInconclusive ? step1Results[i] : 'error';
                } else if (!siteInconclusive) {
                    e.classification = 'participantFailure';
                    e.positiveControlIndex = positiveControlIndex;
                    results[i] = e.outcome === 'timeout' ? 'timeout' : 'error';
                } else {
                    e.classification = 'inconclusive';
                    results[i] = step1Results[i];
                }
            });
            return { results, step1Results, siteUnreachable, siteInconclusive, step2Evidence, ...identity };
        } catch {
            return { results: proxies.map((): CheckProxyBatchItemResult => 'error') };
        } finally {
            try {
                await ProxyManager.restoreAfterCheck(wasConnected);
            } finally {
                isChecking = false;
                activeBatchAbort = null;
            }
        }
    })();

    activeBatchDone = run;
    return run;
}

// Per-tab proxy badge: update badge when navigating to a new page
async function updateTabBadge(tabId: number, url: string | undefined): Promise<void> {
    try {
        if (getListeningTabId() === tabId) {
            IconManager.setTabProxyBadge(tabId, null, false, false, true);
            return;
        }

        const mark = getMark(tabId);
        if (mark) {
            IconManager.setTabProxyBadge(tabId, null, false, true);
            return;
        }

        if (!url) {
            IconManager.setTabProxyBadge(tabId, null);
            return;
        }

        const currentState = await Storage.getCurrentState();
        if (currentState === ProxyState.CONNECTED || currentState === ProxyState.ERROR) {
            const route = ProxyManager.getRouteForUrl(url);
            const isError = currentState === ProxyState.ERROR;
            IconManager.setTabProxyBadge(tabId, route, isError);
        } else {
            IconManager.setTabProxyBadge(tabId, null);
        }
    } catch {
        // Tab may have been closed between navigation event and badge update
    }
}

// Refresh badges of all open tabs (state or routing config changed)
async function refreshAllTabBadges(): Promise<void> {
    try {
        const tabs = await chrome.tabs.query({});
        for (const tab of tabs) {
            if (tab.id != null) {
                updateTabBadge(tab.id, tab.url);
            }
        }
    } catch {
        // Ignore errors during tab enumeration
    }
}

// Update badge on page navigation (main frame only)
chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0) return;
    updateTabBadge(details.tabId, details.url);
});

// Chrome clears per-tab action state (badge text/color) when a tab starts a new
// navigation attempt — including one that fails before onCommitted ever fires (e.g.
// a proxy CONNECT refusal to a pool member). The badge set in onErrorOccurred's pool
// branch can be wiped by that internal reset with no observable webNavigation event
// in between. tabs.onUpdated(status: 'complete') fires once the attempt has settled,
// after which no further reset happens, so re-applying the badge there makes it stick.
// Scoped to a one-shot listener for the specific tab/url instead of a permanent
// global listener, so it only does work right after a pool-route navigation error.
function reapplyTabBadgeOnNextComplete(tabId: number, url: string | undefined): void {
    const handler = (updatedTabId: number, changeInfo: chrome.tabs.OnUpdatedInfo) => {
        if (updatedTabId !== tabId || changeInfo.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(handler);
        updateTabBadge(tabId, url);
    };
    chrome.tabs.onUpdated.addListener(handler);
}

// Update badge when active tab changes
chrome.tabs.onActivated.addListener(async (activeInfo) => {
    try {
        const tab = await chrome.tabs.get(activeInfo.tabId);
        updateTabBadge(activeInfo.tabId, tab.url);
    } catch {
        // Tab may no longer exist
    }
});

// Refresh all tabs' badges when proxy state changes
Storage.onChange(async (changes: StorageChanges, area: string) => {
    if (area === 'local' && StorageKeys.CURRENT_STATE in changes) {
        await refreshAllTabBadges();
    }
});

// Бейдж слушаемой вкладки пересчитывает тот же updateTabBadge: он знает маршрут вкладки
setListenBadgeHook((tabId) => {
    void (async () => {
        try {
            const tab = await chrome.tabs.get(tabId);
            await updateTabBadge(tabId, tab.url);
        } catch {
            await updateTabBadge(tabId, undefined);
        }
    })();
});

// Остановка прослушивания при закрытии слушаемой вкладки
if (chrome.tabs.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
        void handleListenTabRemoved(tabId);
    });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === PublicPoolCheckConfig.ALARM_NAME) {
        publicPoolScheduler.runCycle();
        return;
    }
    if (alarm.name === ListenConfig.ALARM_NAME) {
        await handleListenAlarm(alarm.name);
        return;
    }
    if (alarm.name !== HEARTBEAT_ALARM) return;

    const result = await chrome.storage.local.get(['ga4_install_ts', 'ga4_activation_count']);
    const ga4_install_ts = (result['ga4_install_ts'] as number) || 0;
    const ga4_activation_count = (result['ga4_activation_count'] as number) || 0;

    const proxies = await Storage.getProxies();
    const proxyConfigured = proxies.length > 0 ? 'true' : 'false';
    const presets = await Storage.getPresets();

    await trackEvent('extension_active_session', {
        days_since_install: Math.floor((Date.now() - ga4_install_ts) / 86400000),
        total_activations: ga4_activation_count,
        extension_version: chrome.runtime.getManifest().version,
        proxy_configured: proxyConfigured,
        presets_count: presets.length
    });
});

// Инициализация
async function init() {
    await Storage.init();
    await loadListenSession();
    console.log('Background: Storage initialized');
    // Каталог нужного языка готов до первой подсказки вкладки
    await I18n.init();
    IconManager.update();
    await ProxyManager.init();
    publicPoolScheduler.sync();
}

init();
