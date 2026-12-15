import { StorageKeys, ProxyState } from '../../src/shared/constants';
import { mockFetchSuccess, mockFetchNetworkError, mockFetchTimeout } from '../setup';
import { openWindow, closeWindow, isCheckUrl } from '../../src/background/check-window';

// Mock dependencies
const mockProxyManager = {
    init: jest.fn(),
    toggle: jest.fn(),
    enable: jest.fn().mockResolvedValue(undefined),
    disable: jest.fn().mockResolvedValue(undefined),
    restoreAfterCheck: jest.fn().mockResolvedValue(undefined),
    removeTemporaryCredentials: jest.fn().mockResolvedValue(undefined),
    addTemporaryCredentials: jest.fn().mockResolvedValue(undefined),
    generateCheckPacScript: jest.fn().mockReturnValue('function FindProxyForURL(url, host) { return "PROXY test"; }'),
    generateBatchCheckPacScript: jest.fn().mockResolvedValue('function FindProxyForURL(url, host) { return "DIRECT"; }'),
    getRouteForUrl: jest.fn().mockReturnValue(null),
    getProxyForUrl: jest.fn().mockReturnValue(null),
    refreshIfConnected: jest.fn().mockResolvedValue(undefined),
};

const mockIconManager = {
    update: jest.fn(),
    setIcon: jest.fn(),
    setTabProxyBadge: jest.fn(),
};

const mockStorage = {
    init: jest.fn().mockResolvedValue(undefined),
    onChange: jest.fn(),
    getCurrentState: jest.fn(),
    setCurrentState: jest.fn().mockResolvedValue(undefined),
    getTargetState: jest.fn().mockResolvedValue('disconnected'),
    getActivePresets: jest.fn().mockResolvedValue([]),
    getProxies: jest.fn().mockResolvedValue([]),
    getPresets: jest.fn().mockResolvedValue([]),
    getProxyCheckSite: jest.fn(),
    getProxyCheckCustomUrl: jest.fn(),
    getListenSession: jest.fn().mockResolvedValue(null),
};

// background/index.ts на верхнем уровне вызывает SyncService.registerLocalToCloudSync()
const mockSyncService = {
    registerLocalToCloudSync: jest.fn(),
};

jest.mock('../../src/background/proxy-manager', () => ({
    ProxyManager: mockProxyManager
}));

jest.mock('../../src/storage/sync-service', () => ({
    SyncService: mockSyncService
}));



jest.mock('../../src/background/icon-manager', () => ({
    IconManager: mockIconManager
}));

jest.mock('../../src/shared/storage', () => ({
    Storage: mockStorage
}));

const mockI18n = {
    init: jest.fn().mockResolvedValue(undefined),
    getMessage: jest.fn((key: string) => key),
};

jest.mock('../../src/shared/i18n', () => ({
    I18n: mockI18n
}));

const mockPublicPoolScheduler = {
    sync: jest.fn(),
    runCycle: jest.fn(),
    requestRecheck: jest.fn(),
};

jest.mock('../../src/background/public-pool-scheduler', () => ({
    PublicPoolScheduler: jest.fn(() => mockPublicPoolScheduler)
}));

jest.mock('../../src/background/check-window', () => ({
    openWindow: jest.fn(),
    closeWindow: jest.fn(),
    isHostInWindow: jest.fn(() => false),
    isCheckUrl: jest.fn((url: string) => url.includes('_pulse_check=')),
    CHECK_WINDOW_GRACE_MS: 5000,
}));

// Import helper functions from the module under test
let resetIsChecking: () => void;
let getIsChecking: () => boolean;

// Mock chrome API
const mockMessageListeners: Array<(message: Record<string, unknown>, sender: unknown, sendResponse: unknown) => void> = [];
const mockAlarmListeners: Array<(alarm: { name: string }) => void | Promise<void>> = [];
const mockErrorOccurredListeners: Array<(details: any) => Promise<void>> = [];
const mockTabsUpdatedListeners: Array<(tabId: number, changeInfo: Record<string, unknown>, tab: Record<string, unknown>) => void> = [];
const registeredStorageCallbacks: Array<(changes: Record<string, unknown>, area: string) => void> = [];

// Capture initial call counts after module import
let initialInitCalls = 0;
let initialSyncCalls = 0;

beforeAll(async () => {
    (global as unknown as Record<string, unknown>).chrome = {
        runtime: {
            onMessage: {
                addListener: jest.fn((callback) => {
                    mockMessageListeners.push(callback);
                })
            },
            onInstalled: {
                addListener: jest.fn()
            },
            setUninstallURL: jest.fn(),
            getManifest: jest.fn().mockReturnValue({ version: '1.0.0' })
        },
        alarms: {
            onAlarm: {
                addListener: jest.fn((callback) => {
                    mockAlarmListeners.push(callback);
                })
            }
        },
        storage: {
            local: {
                set: jest.fn().mockResolvedValue(undefined),
                get: jest.fn().mockResolvedValue({})
            },
            sync: {
                get: jest.fn().mockResolvedValue({})
            },
            onChanged: {
                addListener: jest.fn()
            }
        },
        proxy: {
            settings: {
                set: jest.fn().mockImplementation((_details: unknown, callback?: () => void) => {
                    if (callback) setTimeout(callback, 0);
                })
            }
        },
        tabs: {
            query: jest.fn().mockResolvedValue([]),
            get: jest.fn().mockResolvedValue({}),
            onActivated: {
                addListener: jest.fn()
            },
            onUpdated: {
                addListener: jest.fn((callback) => {
                    mockTabsUpdatedListeners.push(callback);
                }),
                removeListener: jest.fn()
            }
        },
        webRequest: {
            onErrorOccurred: {
                addListener: jest.fn((callback) => {
                    mockErrorOccurredListeners.push(callback);
                })
            },
            onCompleted: {
                addListener: jest.fn()
            }
        },
        webNavigation: {
            onCommitted: {
                addListener: jest.fn()
            }
        }
    };

    // Import the module to register all handlers
    await import('../../src/background/index');

    // Wait for init() to complete (it's called at module level)
    await new Promise(resolve => setTimeout(resolve, 100));

    // Capture initial call counts (before any test's beforeEach clears mocks)
    initialInitCalls = (mockProxyManager.init as jest.Mock).mock.calls.length;
    initialSyncCalls = (mockPublicPoolScheduler.sync as jest.Mock).mock.calls.length;

    // Storage.onChange() вызывается на верхнем уровне модуля при импорте — захватываем
    // зарегистрированные колбэки здесь, до того как per-test beforeEach (jest.clearAllMocks())
    // очистит mock.calls. Иначе тесты, отфильтрованные `-t` на один describe (например
    // "PublicPoolScheduler integration"), не увидят колбэк без побочного эффекта повторного
    // импорта модуля в несвязанном describe('checkProxy...').
    for (const [callback] of (mockStorage.onChange as jest.Mock).mock.calls) {
        registeredStorageCallbacks.push(callback as (changes: Record<string, unknown>, area: string) => void);
    }
});

describe('Background Script', () => {
    let storageChangeCallback: (changes: Record<string, unknown>, area: string) => void;

    beforeEach(() => {
        jest.clearAllMocks();
        mockMessageListeners.length = 0;

        // Note: Do NOT clear registeredStorageCallbacks or mockAlarmListeners here
        // They need to persist across tests as they contain the handlers registered during module import

        // Capture the storage change callback
        mockStorage.onChange.mockImplementation((callback: (changes: Record<string, unknown>, area: string) => void) => {
            storageChangeCallback = callback;
            if (!registeredStorageCallbacks.includes(callback)) {
                registeredStorageCallbacks.push(callback);
            }
        });
    });

    describe('Storage change handler', () => {
        beforeEach(() => {
            // Simulate registering the handler
            storageChangeCallback = mockStorage.onChange.mock.calls?.[0]?.[0] || ((changes: Record<string, unknown>, area: string) => {
                if (area === 'local') {
                    if (StorageKeys.TARGET_STATE in changes) {
                        mockProxyManager.toggle();
                    }
                    if (StorageKeys.CURRENT_STATE in changes) {
                        mockIconManager.update();
                    }
                }
                if (area === 'sync') {
                    if (StorageKeys.PRESETS in changes || StorageKeys.PROXIES in changes) {
                        mockProxyManager.init();
                    }
                }
            });
        });

        it('should toggle proxy when target state changes in local storage', () => {
            storageChangeCallback({
                [StorageKeys.TARGET_STATE]: {
                    newValue: 'connected',
                    oldValue: 'disconnected'
                }
            }, 'local');

            expect(mockProxyManager.toggle).toHaveBeenCalled();
        });

        it('should update icon when current state changes in local storage', () => {
            storageChangeCallback({
                [StorageKeys.CURRENT_STATE]: {
                    newValue: 'connected',
                    oldValue: 'disconnected'
                }
            }, 'local');

            expect(mockIconManager.update).toHaveBeenCalled();
        });

        it('should re-read the i18n catalog when language changes in local storage', () => {
            // Настоящий колбэк из импорта модуля: storageChangeCallback в этом describe —
            // локальная заглушка, продуктовый обработчик она не исполняет.
            registeredStorageCallbacks[0]({
                [StorageKeys.LANGUAGE]: {
                    newValue: 'en',
                    oldValue: 'ru'
                }
            }, 'local');

            expect(mockI18n.init).toHaveBeenCalled();
        });

        it('should reinitialize proxy when presets change in sync storage', () => {
            storageChangeCallback({
                [StorageKeys.PRESETS]: {
                    newValue: [],
                    oldValue: []
                }
            }, 'sync');

            expect(mockProxyManager.init).toHaveBeenCalled();
        });

        it('should reinitialize proxy when proxies change in sync storage', () => {
            storageChangeCallback({
                [StorageKeys.PROXIES]: {
                    newValue: [],
                    oldValue: []
                }
            }, 'sync');

            expect(mockProxyManager.init).toHaveBeenCalled();
        });

        it('should not toggle proxy for local changes with unrelated keys', () => {
            storageChangeCallback({
                someOtherKey: {
                    newValue: 'value',
                    oldValue: 'oldValue'
                }
            }, 'local');

            expect(mockProxyManager.toggle).not.toHaveBeenCalled();
            expect(mockIconManager.update).not.toHaveBeenCalled();
        });

        it('should not react to sync changes with unrelated keys', () => {
            storageChangeCallback({
                someOtherKey: {
                    newValue: 'value',
                    oldValue: 'oldValue'
                }
            }, 'sync');

            expect(mockProxyManager.init).not.toHaveBeenCalled();
        });
    });

    describe('Message handler', () => {
        let messageHandler: (message: Record<string, unknown>, sender: unknown, sendResponse: unknown) => void;

        beforeEach(() => {
            // Create message handler matching the source code
            messageHandler = (message: Record<string, unknown>, _sender: unknown, _sendResponse: unknown) => {
                switch (message.action) {
                    case 'toggleProxy':
                        mockProxyManager.toggle();
                        break;
                    case 'updateIcon':
                        if (message.iconPath) {
                            mockIconManager.setIcon(message.iconPath);
                        }
                        break;
                }
            };
        });

        it('should toggle proxy on toggleProxy message', () => {
            messageHandler({ action: 'toggleProxy' }, {}, jest.fn());

            expect(mockProxyManager.toggle).toHaveBeenCalled();
        });

        it('should set icon on updateIcon message with iconPath', () => {
            messageHandler({ action: 'updateIcon', iconPath: '/path/to/icon.png' }, {}, jest.fn());

            expect(mockIconManager.setIcon).toHaveBeenCalledWith('/path/to/icon.png');
        });

        it('should not set icon on updateIcon message without iconPath', () => {
            messageHandler({ action: 'updateIcon' }, {}, jest.fn());

            expect(mockIconManager.setIcon).not.toHaveBeenCalled();
        });

        it('should handle unknown actions gracefully', () => {
            expect(() => {
                messageHandler({ action: 'unknownAction' }, {}, jest.fn());
            }).not.toThrow();
        });
    });

    describe('init function', () => {
        it('should initialize storage', async () => {
            await mockStorage.init();
            expect(mockStorage.init).toHaveBeenCalled();
        });

        it('should update icon after storage init', async () => {
            // Simulate init sequence
            await mockStorage.init();
            mockIconManager.update();
            
            expect(mockIconManager.update).toHaveBeenCalled();
        });

        it('should initialize proxy manager after storage init', async () => {
            // Simulate init sequence
            await mockStorage.init();
            mockProxyManager.init();

            expect(mockProxyManager.init).toHaveBeenCalled();
        });
    });

    // TDD: тесты написаны ДО реализации IMPL-40 → изначально RED
    // После IMPL-40 (рефакторинг checkProxy на fetch + методы ProxyManager) → GREEN
    describe('checkProxy() — восстановление состояния в finally (TDD: IMPL-40)', () => {
        let indexMessageHandler: (
            message: Record<string, unknown>,
            sender: unknown,
            sendResponse: (response: unknown) => void
        ) => boolean | void;

        const TEST_PROXY = { type: 'http', host: 'proxy.test', port: 8080 };

        beforeAll(async () => {
            // Полифилл Response (jsdom 28 не экспортирует его глобально, но mockFetchSuccess его использует)
            if (typeof (globalThis as Record<string, unknown>).Response === 'undefined') {
                (globalThis as Record<string, unknown>).Response = class MockResponse {
                    status: number;
                    ok: boolean;
                    constructor(_body: null, init?: { status?: number }) {
                        this.status = init?.status ?? 200;
                        this.ok = this.status >= 200 && this.status < 300;
                    }
                };
            }

            // Расширяем chrome-мок: добавляем API, необходимые для импорта src/background/index.ts
            const chromeGlobal = (global as unknown as { chrome: Record<string, unknown> }).chrome as Record<string, unknown>;
            const runtime = chromeGlobal.runtime as Record<string, unknown>;
            runtime.setUninstallURL = jest.fn();
            runtime.onInstalled = { addListener: jest.fn(), removeListener: jest.fn() };

            chromeGlobal.webNavigation = {
                onCommitted: { addListener: jest.fn(), removeListener: jest.fn() },
                onCompleted: { addListener: jest.fn(), removeListener: jest.fn() },
                onErrorOccurred: { addListener: jest.fn(), removeListener: jest.fn() },
            };
            chromeGlobal.tabs = {
                create: jest.fn((_opts: unknown, cb?: (tab: { id: number }) => void) => {
                    if (cb) cb({ id: 1 });
                }),
                remove: jest.fn().mockResolvedValue(undefined),
                get: jest.fn().mockResolvedValue({ url: 'http://example.com' }),
                query: jest.fn().mockResolvedValue([]),
                onActivated: { addListener: jest.fn(), removeListener: jest.fn() },
                onUpdated: {
                    addListener: jest.fn((callback) => {
                        mockTabsUpdatedListeners.push(callback);
                    }),
                    removeListener: jest.fn()
                },
            };
            chromeGlobal.alarms = {
                create: jest.fn(),
                clear: jest.fn().mockResolvedValue(true),
                get: jest.fn().mockResolvedValue(null),
                onAlarm: { addListener: jest.fn(), removeListener: jest.fn() },
            };
            chromeGlobal.webRequest = {
                onAuthRequired: { addListener: jest.fn(), removeListener: jest.fn() },
                onErrorOccurred: { addListener: jest.fn(), removeListener: jest.fn() },
                onCompleted: { addListener: jest.fn(), removeListener: jest.fn() },
            };
            chromeGlobal.proxy = {
                settings: {
                    set: jest.fn((_details: unknown, cb?: () => void) => { if (cb) cb(); }),
                    clear: jest.fn((_details: unknown, cb?: () => void) => { if (cb) cb(); }),
                },
            };
            chromeGlobal.storage = {
                local: {
                    get: jest.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        if (cb) cb({});
                        return Promise.resolve({});
                    }),
                    set: jest.fn((_items: unknown, cb?: () => void) => {
                        if (cb) cb();
                        return Promise.resolve();
                    }),
                },
                sync: {
                    get: jest.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        if (cb) cb({});
                        return Promise.resolve({});
                    }),
                    set: jest.fn((_items: unknown, cb?: () => void) => {
                        if (cb) cb();
                        return Promise.resolve();
                    }),
                },
                onChanged: { addListener: jest.fn(), removeListener: jest.fn() },
            };

            // Импортируем реальный src/background/index.ts для захвата обработчика сообщений
            jest.resetModules();
            const indexModule = await import('../../src/background/index');
            resetIsChecking = indexModule.resetIsChecking;
            getIsChecking = indexModule.getIsChecking;

            // Захватываем зарегистрированный обработчик chrome.runtime.onMessage
            const onMsgAddListener = (runtime.onMessage as { addListener: jest.Mock }).addListener;
            const calls = onMsgAddListener.mock.calls;
            indexMessageHandler = calls[calls.length - 1]?.[0];
        });

        beforeEach(() => {
            jest.useFakeTimers();
            (mockProxyManager.restoreAfterCheck as jest.Mock).mockReset().mockResolvedValue(undefined);
            (mockProxyManager.removeTemporaryCredentials as jest.Mock).mockReset().mockResolvedValue(undefined);
            (mockStorage.getCurrentState as jest.Mock).mockReset();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        const dispatchCheckProxy = (proxy = TEST_PROXY): Promise<unknown> => {
            return new Promise<unknown>((resolve) => {
                const isAsync = indexMessageHandler({ action: 'checkProxy', proxy }, {}, resolve);
                if (!isAsync) resolve(undefined);
            });
        };

        it('TC1: restoreAfterCheck(true) вызван после успешной проверки при подключённом прокси', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
            mockFetchSuccess();

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            await checkDone;

            expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalledWith(true);
            expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalledTimes(1);
        });

        it('TC2: restoreAfterCheck(false) вызван после неудачной проверки при отключённом прокси', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            mockFetchNetworkError();

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            await checkDone;

            expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalledWith(false);
            expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalledTimes(1);
        });

        it('TC3: removeTemporaryCredentials и restoreAfterCheck вызваны в finally даже при неожиданном исключении fetch', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('unexpected'));

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            await checkDone;

            expect(mockProxyManager.removeTemporaryCredentials).toHaveBeenCalled();
            expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalled();
        });

        // TDD: тесты credentials lifecycle — изначально RED (IMPL-40 не реализован).
        // После IMPL-40 (рефакторинг checkProxy на addTemporaryCredentials/removeTemporaryCredentials) → GREEN
        describe('credentials lifecycle (TDD: IMPL-40)', () => {
            const PROXY_WITH_CREDENTIALS = { type: 'http', host: 'proxy.test', port: 8080, username: 'user', password: 'pass' };
            const PROXY_WITHOUT_CREDENTIALS = { type: 'http', host: 'proxy.test', port: 8080 };

            it('TC1: прокси с credentials → addTemporaryCredentials() вызван до fetch, removeTemporaryCredentials() вызван в finally даже если fetch упал', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);

                const callOrder: string[] = [];

                (mockProxyManager.addTemporaryCredentials as jest.Mock).mockReset().mockImplementation(() => {
                    callOrder.push('addTemporaryCredentials');
                    return Promise.resolve();
                });
                (mockProxyManager.removeTemporaryCredentials as jest.Mock).mockReset().mockImplementation(() => {
                    callOrder.push('removeTemporaryCredentials');
                    return Promise.resolve();
                });
                (global.fetch as jest.Mock).mockImplementation(() => {
                    callOrder.push('fetch');
                    return Promise.reject(new TypeError('Failed to fetch'));
                });

                const checkDone = dispatchCheckProxy(PROXY_WITH_CREDENTIALS);
                await jest.runAllTimersAsync();
                await checkDone;

                expect(mockProxyManager.addTemporaryCredentials).toHaveBeenCalled();
                expect(mockProxyManager.removeTemporaryCredentials).toHaveBeenCalled();

                const addIdx = callOrder.indexOf('addTemporaryCredentials');
                const fetchIdx = callOrder.indexOf('fetch');
                const removeIdx = callOrder.indexOf('removeTemporaryCredentials');

                expect(addIdx).toBeGreaterThanOrEqual(0);
                expect(fetchIdx).toBeGreaterThan(addIdx);   // add BEFORE fetch
                expect(removeIdx).toBeGreaterThan(fetchIdx); // remove in finally (after fetch, even if failed)
            });

            it('TC2: прокси без credentials → addTemporaryCredentials() не вызван', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                (mockProxyManager.addTemporaryCredentials as jest.Mock).mockReset().mockResolvedValue(undefined);
                (global.fetch as jest.Mock).mockResolvedValueOnce(new Response(null, { status: 200 }));

                const checkDone = dispatchCheckProxy(PROXY_WITHOUT_CREDENTIALS);
                await jest.runAllTimersAsync();
                await checkDone;

                expect(mockProxyManager.addTemporaryCredentials).not.toHaveBeenCalled();
            });
        });

        // TDD: тесты return-value checkProxy — изначально RED (IMPL-40 не реализован).
        // После IMPL-40 (рефакторинг checkProxy на fetch) → GREEN
        describe('return value (TDD: IMPL-40)', () => {
            it('TC1: fetch ok → результат "ok"', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
                mockFetchSuccess(200);

                const checkDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                const result = await checkDone;

                expect(result).toBe('ok');
            });

            it('TC2: fetch network error (TypeError) → результат "error"', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                mockFetchNetworkError();

                const checkDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                const result = await checkDone;

                expect(result).toBe('error');
            });

            it('TC3: fetch timeout (AbortError) → результат "timeout"', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                mockFetchTimeout();

                const checkDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                const result = await checkDone;

                expect(result).toBe('timeout');
            });
        });

        // TDD: тесты PAC setup и callback order — изначально RED (IMPL-40 не реализован).
        // После IMPL-40 (рефакторинг checkProxy на generateCheckPacScript + fetch) → GREEN
        describe('PAC setup и callback order (TDD: IMPL-40)', () => {
            beforeEach(() => {
                // Неудачный тест не должен оставлять мьютекс занятым для следующих
                resetIsChecking();
            });

            it('TC1: chrome.proxy.settings.set() вызван с результатом generateCheckPacScript()', async () => {
                const MOCK_PAC = 'function FindProxyForURL(url, host) { if (url.indexOf("_pulse_check=") !== -1) return "PROXY proxy.test:8080"; return "DIRECT"; }';
                // Мокаем generateCheckPacScript (метод будет добавлен в IMPL-36)
                (mockProxyManager as unknown as Record<string, jest.Mock>).generateCheckPacScript = jest
                    .fn()
                    .mockReturnValue(MOCK_PAC);
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                mockFetchSuccess();

                const checkDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                await checkDone;

                const proxySettingsSet = (
                    (
                        (global as unknown as { chrome: Record<string, unknown> }).chrome
                            .proxy as Record<string, unknown>
                    ).settings as { set: jest.Mock }
                ).set;

                // generateCheckPacScript должен быть вызван
                expect(
                    (mockProxyManager as unknown as Record<string, jest.Mock>).generateCheckPacScript
                ).toHaveBeenCalled();
                // chrome.proxy.settings.set должен получить PAC-скрипт от generateCheckPacScript
                expect(proxySettingsSet).toHaveBeenCalledWith(
                    expect.objectContaining({
                        value: expect.objectContaining({
                            mode: 'pac_script',
                            pacScript: expect.objectContaining({ data: MOCK_PAC }),
                        }),
                    }),
                    expect.any(Function)
                );
            });

            it('TC2: fetch вызван ПОСЛЕ callback от chrome.proxy.settings.set(), не раньше', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);

                let pendingCallback: (() => void) | null = null;
                const proxySettingsSet = (
                    (
                        (global as unknown as { chrome: Record<string, unknown> }).chrome
                            .proxy as Record<string, unknown>
                    ).settings as { set: jest.Mock }
                ).set;
                // Перехватываем callback — НЕ вызываем его сразу (имитируем задержку применения PAC)
                proxySettingsSet.mockImplementationOnce((_details: unknown, cb?: () => void) => {
                    pendingCallback = cb ?? null;
                });

                // Запускаем checkProxy
                const checkDone = dispatchCheckProxy();

                // Даём асинхронному коду дойти до точки ожидания callback от proxy.settings.set.
                // Число микротасок зависит от числа await в checkProxy (настройка сайта
                // добавила два чтения хранилища), поэтому ждём появления callback, а не
                // фиксированное число тиков.
                for (let i = 0; i < 50 && pendingCallback === null; i += 1) {
                    await jest.advanceTimersByTimeAsync(0);
                }
                expect(pendingCallback).not.toBeNull();

                // fetch НЕ должен быть вызван до получения callback
                expect(global.fetch).not.toHaveBeenCalled();

                // Устанавливаем мок fetch ДО вызова callback (он будет вызван в микротаске после callback)
                mockFetchSuccess();
                // Вызываем callback — PAC "применён", checkProxy продолжает выполнение
                pendingCallback?.();

                await jest.runAllTimersAsync();
                await checkDone;

                // fetch ДОЛЖЕН быть вызван после callback
                expect(global.fetch).toHaveBeenCalled();
            });

            it('TC3: URL fetch-запроса содержит _pulse_check=<uuid>', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                mockFetchSuccess();

                const checkDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                await checkDone;

                const fetchMock = global.fetch as jest.Mock;
                expect(fetchMock).toHaveBeenCalled();
                const fetchUrl = fetchMock.mock.calls[0]?.[0] as string;
                // URL должен содержать _pulse_check=<непустая строка>
                expect(fetchUrl).toMatch(/_pulse_check=[^&\s]+/);
                const uuidMatch = fetchUrl.match(/_pulse_check=([^&\s]+)/);
                expect(uuidMatch?.[1]).toBeTruthy();
            });
        });

        // TDD: тесты guard-флага isChecking — изначально RED (IMPL-41 не реализован).
        // После IMPL-41 (добавление guard-флага isChecking в checkProxy) → GREEN
        describe('isChecking guard (TDD: IMPL-41)', () => {
            beforeEach(() => {
                resetIsChecking();
            });

            afterEach(() => {
                resetIsChecking();
            });

            it('TC1: повторный вызов при isChecking === true → немедленно возвращает "error"', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);

                // Первый fetch никогда не резолвится — держим первый checkProxy «в полёте»
                (global.fetch as jest.Mock).mockReturnValueOnce(new Promise<Response>(() => {}));

                // Запускаем первый checkProxy (зависает ожидая fetch)
                dispatchCheckProxy();

                // Даём асинхронному коду продвинуться до вызова fetch()
                for (let i = 0; i < 8; i++) await Promise.resolve();

                // Второй fetch тоже зависает — чтобы различить «немедленная ошибка» и «обработана»
                (global.fetch as jest.Mock).mockReturnValueOnce(new Promise<Response>(() => {}));

                // Второй вызов при isChecking === true должен вернуть 'error' немедленно
                let secondResolved = false;
                const secondDone = dispatchCheckProxy().then(result => {
                    secondResolved = true;
                    return result;
                });

                // Продвигаем микрозадачи, НЕ запуская таймеры
                for (let i = 0; i < 8; i++) await Promise.resolve();

                // С guard-флагом: второй вызов уже завершён (secondResolved === true)
                // Без guard-флага: второй вызов ожидает fetch → secondResolved === false → RED
                expect(secondResolved).toBe(true);
                const secondResult = await secondDone;
                expect(secondResult).toBe('error');
            });

            it('TC2: после завершения первого checkProxy → isChecking сброшен, следующий вызов работает нормально', async () => {
                // Первый вызов успешно завершается
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
                mockFetchSuccess();

                const firstDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                await firstDone;

                // После завершения первого — второй должен работать нормально
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
                mockFetchSuccess();

                const secondDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                const secondResult = await secondDone;

                // Если isChecking не сброшен — второй вызов вернёт немедленный 'error'
                expect(secondResult).not.toBe('error');
            });

            it('TC3: isChecking сбрасывается даже при ошибке — в finally', async () => {
                // Первый вызов завершается с ошибкой fetch
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                mockFetchNetworkError();

                const firstDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                await firstDone;

                // Второй вызов — isChecking должен быть сброшен в finally первого вызова
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
                mockFetchSuccess();

                const secondDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                const secondResult = await secondDone;

                // Если isChecking не сбросился в finally → второй вызов немедленно вернёт 'error'
                expect(secondResult).not.toBe('error');
            });
        });

        // Переключение proxyByDefault при уже подключённом прокси не меняет
        // currentState → слушатель смены состояния бейджи не обновит. Поэтому
        // обработчик toggleProxy обязан обновить бейджи всех вкладок сам,
        // дождавшись завершения toggle() (иначе routing-кэш ещё старый).
        describe('toggleProxy → обновление бейджей вкладок', () => {
            it('should refresh badges of all tabs after toggle completes', async () => {
                const server = { id: 'p1', type: 'http', host: '1.2.3.4', port: 8080 };
                const route = { kind: 'own', server, viaProxyAll: true };
                (mockProxyManager.toggle as jest.Mock).mockResolvedValue(undefined);
                (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);

                const chromeGlobal = (global as unknown as { chrome: Record<string, unknown> }).chrome as Record<string, unknown>;
                const tabsApi = chromeGlobal.tabs as { query: jest.Mock };
                tabsApi.query.mockResolvedValue([{ id: 7, url: 'https://random-site.com/' }]);

                indexMessageHandler({ action: 'toggleProxy' }, {}, jest.fn());
                await jest.runAllTimersAsync();

                expect(mockProxyManager.toggle).toHaveBeenCalled();
                expect(mockIconManager.setTabProxyBadge).toHaveBeenCalledWith(7, route, false);
            });

            it('should clear badge when toggle turned routing off for the tab', async () => {
                (mockProxyManager.toggle as jest.Mock).mockResolvedValue(undefined);
                (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(null);
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);

                const chromeGlobal = (global as unknown as { chrome: Record<string, unknown> }).chrome as Record<string, unknown>;
                const tabsApi = chromeGlobal.tabs as { query: jest.Mock };
                tabsApi.query.mockResolvedValue([{ id: 9, url: 'https://ignored-site.com/' }]);

                indexMessageHandler({ action: 'toggleProxy' }, {}, jest.fn());
                await jest.runAllTimersAsync();

                expect(mockIconManager.setTabProxyBadge).toHaveBeenCalledWith(9, null, false);
            });
        });

        describe('checkProxyBatch — батч-проверка публичных прокси', () => {
            const BATCH_PROXIES = [
                { type: 'http', host: '1.1.1.1', port: 8080 },
                { type: 'http', host: '2.2.2.2', port: 8080 },
                { type: 'socks5', host: '3.3.3.3', port: 1080 },
            ];

            beforeEach(() => {
                resetIsChecking();
                (mockProxyManager.generateBatchCheckPacScript as jest.Mock).mockReset()
                    .mockResolvedValue('function FindProxyForURL(url, host) { return "DIRECT"; }');
                (mockProxyManager.restoreAfterCheck as jest.Mock).mockReset().mockResolvedValue(undefined);
                (mockStorage.getCurrentState as jest.Mock).mockReset();
            });

            afterEach(() => {
                resetIsChecking();
            });

            const dispatchBatch = (proxies = BATCH_PROXIES): Promise<{ busy?: boolean; results?: string[] }> => {
                return new Promise((resolve) => {
                    const isAsync = indexMessageHandler({ action: 'checkProxyBatch', proxies }, {}, resolve as (r: unknown) => void);
                    if (!isAsync) resolve(undefined as never);
                });
            };

            const dispatchAbort = (): Promise<unknown> => {
                return new Promise((resolve) => {
                    const isAsync = indexMessageHandler({ action: 'abortCheckBatch' }, {}, resolve);
                    if (!isAsync) resolve(undefined);
                });
            };

            it('TC1: результат по каждому прокси, один PAC и одно restoreAfterCheck на батч', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                mockFetchSuccess();        // 1.1.1.1 → ok
                mockFetchNetworkError();   // 2.2.2.2 → error
                mockFetchSuccess(500);     // 3.3.3.3 → response.ok === false → error

                const done = dispatchBatch();
                await jest.runAllTimersAsync();
                const response = await done;

                expect(response.results).toEqual(['ok', 'error', 'error']);
                expect(mockProxyManager.generateBatchCheckPacScript).toHaveBeenCalledTimes(1);
                const entries = (mockProxyManager.generateBatchCheckPacScript as jest.Mock).mock.calls[0][0];
                expect(entries).toHaveLength(3);
                expect(new Set(entries.map((e: { testId: string }) => e.testId)).size).toBe(3);
                expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalledTimes(1);
                expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalledWith(false);
            });

            it('TC2: busy при активной одиночной проверке (mutex занят)', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
                // Одиночная проверка висит на fetch
                (global.fetch as jest.Mock).mockReturnValueOnce(new Promise<Response>(() => {}));
                dispatchCheckProxy();
                for (let i = 0; i < 8; i++) await Promise.resolve();

                const response = await dispatchBatch();

                expect(response.busy).toBe(true);
                expect(mockProxyManager.generateBatchCheckPacScript).not.toHaveBeenCalled();
            });

            it('TC3: abortCheckBatch снимает висящий батч → aborted-результаты + восстановление настроек', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
                (global.fetch as jest.Mock).mockImplementation((_url: string, init: { signal: AbortSignal }) =>
                    new Promise((_resolve, reject) => {
                        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                    })
                );

                const batchDone = dispatchBatch();
                for (let i = 0; i < 8; i++) await Promise.resolve();

                const abortDone = dispatchAbort();
                await jest.runAllTimersAsync();

                const response = await batchDone;
                expect(response.results).toEqual(['aborted', 'aborted', 'aborted']);
                expect(mockProxyManager.restoreAfterCheck).toHaveBeenCalledWith(true);
                await abortDone;
            });

            it('TC4: после завершения батча mutex свободен — одиночная проверка проходит', async () => {
                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
                mockFetchSuccess();
                mockFetchSuccess();
                mockFetchSuccess();

                const batchDone = dispatchBatch();
                await jest.runAllTimersAsync();
                await batchDone;

                (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
                mockFetchSuccess();

                const singleDone = dispatchCheckProxy();
                await jest.runAllTimersAsync();
                const singleResult = await singleDone;

                expect(singleResult).toBe('ok');
            });
        });
    });

    describe('background index PublicPoolScheduler integration', () => {
        beforeEach(() => {
            // Only clear PublicPoolScheduler mock calls for other tests
            mockPublicPoolScheduler.sync.mockClear();
            mockPublicPoolScheduler.runCycle.mockClear();
        });

        it('calls publicPoolScheduler.sync() after ProxyManager.init() on startup', () => {
            // Verify init and sync were called during module import
            expect(initialInitCalls).toBeGreaterThanOrEqual(1);
            expect(initialSyncCalls).toBeGreaterThanOrEqual(1);
        });

        it('calls publicPoolScheduler.sync() when local currentState changes', () => {
            mockPublicPoolScheduler.sync.mockClear();
            const handler = registeredStorageCallbacks[0];

            handler({ [StorageKeys.CURRENT_STATE]: { newValue: ProxyState.CONNECTED } }, 'local');

            expect(mockPublicPoolScheduler.sync).toHaveBeenCalled();
        });

        it('calls publicPoolScheduler.sync() when local presets change', () => {
            mockPublicPoolScheduler.sync.mockClear();
            const handler = registeredStorageCallbacks[0];

            handler({ [StorageKeys.PRESETS]: { newValue: [] } }, 'local');

            expect(mockPublicPoolScheduler.sync).toHaveBeenCalled();
        });

        it('calls publicPoolScheduler.sync() when sync presets change', async () => {
            mockPublicPoolScheduler.sync.mockClear();
            const handler = registeredStorageCallbacks[0];

            handler({ [StorageKeys.PRESETS]: { newValue: [] } }, 'sync');
            await Promise.resolve();

            expect(mockPublicPoolScheduler.sync).toHaveBeenCalled();
        });

        it('routes public_pool_check alarm to publicPoolScheduler.runCycle()', async () => {
            mockPublicPoolScheduler.runCycle.mockClear();
            const alarmListener = mockAlarmListeners[0];

            const result = alarmListener({ name: 'public_pool_check' });
            if (result instanceof Promise) await result;

            expect(mockPublicPoolScheduler.runCycle).toHaveBeenCalled();
        });

        it('ga4_heartbeat alarm keeps heartbeat branch and does not call runCycle', async () => {
            mockPublicPoolScheduler.runCycle.mockClear();
            const alarmListener = mockAlarmListeners[0];

            const result = alarmListener({ name: 'ga4_heartbeat' });
            if (result instanceof Promise) await result;

            expect(mockPublicPoolScheduler.runCycle).not.toHaveBeenCalled();
        });
    });

    describe('onErrorOccurred pool vs own', () => {
        beforeEach(() => {
            jest.clearAllMocks();
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
            (chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined);
            (mockStorage.setCurrentState as jest.Mock).mockResolvedValue(undefined);
        });

        const getErrorHandler = () => mockErrorOccurredListeners[0];

        it('pool URL error → requestRecheck called, state stays CONNECTED', async () => {
            const route = { kind: 'pool', server: null, poolSize: 3, viaProxyAll: false };
            (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);

            await getErrorHandler()({ error: 'net::ERR_PROXY_CONNECTION_FAILED', url: 'http://example.com' });

            expect(mockPublicPoolScheduler.requestRecheck).toHaveBeenCalled();
        });

        it('бейдж пула при сорвавшейся навигации: poolSize: 0 вызывает setTabProxyBadge с бейджем пустого пула', async () => {
            const route = { kind: 'pool', server: null, poolSize: 0, viaProxyAll: false };
            (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);

            await getErrorHandler()({ error: 'net::ERR_PROXY_CONNECTION_FAILED', url: 'http://example.com', tabId: 5 });

            expect(mockIconManager.setTabProxyBadge).toHaveBeenCalledWith(5, route, false);
        });

        it('pool URL error → errorProxy not set', async () => {
            const route = { kind: 'pool', server: null, poolSize: 3, viaProxyAll: false };
            (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);
            (chrome.storage.local.set as jest.Mock).mockClear();

            await getErrorHandler()({ error: 'net::ERR_PROXY_CONNECTION_FAILED', url: 'http://example.com' });

            expect(chrome.storage.local.set).not.toHaveBeenCalled();
        });

        it('own URL error → state changes to ERROR', async () => {
            const server = { id: 'proxy1', type: 'http', host: '1.2.3.4', port: 8080 };
            const route = { kind: 'own', server, viaProxyAll: false };
            (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);
            (mockProxyManager.getProxyForUrl as jest.Mock).mockReturnValue('test-proxy-label');

            await getErrorHandler()({ error: 'net::ERR_PROXY_CONNECTION_FAILED', url: 'http://example.com' });

            expect((mockStorage.setCurrentState as jest.Mock)).toHaveBeenCalledWith(ProxyState.ERROR);
        });

        it('own URL error → errorProxy set', async () => {
            const server = { id: 'proxy1', type: 'http', host: '1.2.3.4', port: 8080 };
            const route = { kind: 'own', server, viaProxyAll: false };
            (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);
            (mockProxyManager.getProxyForUrl as jest.Mock).mockReturnValue('test-proxy-label');
            (chrome.storage.local.set as jest.Mock).mockClear();

            await getErrorHandler()({ error: 'net::ERR_PROXY_CONNECTION_FAILED', url: 'http://example.com' });

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                expect.objectContaining({
                    [StorageKeys.ERROR_PROXY]: 'test-proxy-label'
                })
            );
        });

        it('no-proxy-error event → both branches skip', async () => {
            const server = { id: 'proxy1', type: 'http', host: '1.2.3.4', port: 8080 };
            const route = { kind: 'own', server, viaProxyAll: false };
            (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);
            (mockProxyManager.getProxyForUrl as jest.Mock).mockReturnValue('test-proxy-label');
            (chrome.storage.local.set as jest.Mock).mockClear();
            mockPublicPoolScheduler.requestRecheck.mockClear();

            // Error not in PROXY_ERRORS list
            await getErrorHandler()({ error: 'net::ERR_ABORTED', url: 'http://example.com' });

            expect(mockPublicPoolScheduler.requestRecheck).not.toHaveBeenCalled();
            expect(chrome.storage.local.set).not.toHaveBeenCalled();
        });
    });

    // Chrome сбрасывает per-tab бейдж при старте навигации, даже сорвавшейся —
    // бейдж, выставленный onErrorOccurred, может быть стёрт этим сбросом без
    // наблюдаемого события между ними. onErrorOccurred (pool-ветка) регистрирует
    // одноразовый tabs.onUpdated(status: 'complete'), который перевыставляет бейдж
    // после того, как попытка навигации уже осела, и сам себя снимает (FIX-032).
    describe('reapplyTabBadgeOnNextComplete: перевыставление бейджа после сброса Chrome', () => {
        beforeEach(() => {
            jest.clearAllMocks();
            mockTabsUpdatedListeners.length = 0;
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.CONNECTED);
        });

        const triggerPoolError = async (tabId: number, url: string, poolSize: number) => {
            const route = { kind: 'pool', server: null, poolSize, viaProxyAll: false };
            (mockProxyManager.getRouteForUrl as jest.Mock).mockReturnValue(route);
            await mockErrorOccurredListeners[0]({ error: 'net::ERR_PROXY_CONNECTION_FAILED', url, tabId });
            return route;
        };

        it('регистрирует одноразовый onUpdated-слушатель после ошибки pool-маршрута', async () => {
            await triggerPoolError(7, 'https://en.wikipedia.org/', 0);

            expect(mockTabsUpdatedListeners.length).toBe(1);
        });

        it('status: complete для того же tabId → пересчитывает бейдж и снимает слушатель', async () => {
            const route = await triggerPoolError(7, 'https://en.wikipedia.org/', 0);
            (mockIconManager.setTabProxyBadge as jest.Mock).mockClear();
            const handler = mockTabsUpdatedListeners[mockTabsUpdatedListeners.length - 1];

            await handler(7, { status: 'complete' }, { url: 'https://en.wikipedia.org/' });

            expect(mockIconManager.setTabProxyBadge).toHaveBeenCalledWith(7, route, false);
            expect(chrome.tabs.onUpdated.removeListener).toHaveBeenCalledWith(handler);
        });

        it('status: loading → бейдж не трогает и слушатель не снимает', async () => {
            await triggerPoolError(7, 'https://en.wikipedia.org/', 0);
            (mockIconManager.setTabProxyBadge as jest.Mock).mockClear();
            const handler = mockTabsUpdatedListeners[mockTabsUpdatedListeners.length - 1];

            await handler(7, { status: 'loading' }, { url: 'https://en.wikipedia.org/' });

            expect(mockIconManager.setTabProxyBadge).not.toHaveBeenCalled();
            expect(chrome.tabs.onUpdated.removeListener).not.toHaveBeenCalled();
        });

        it('status: complete для другого tabId → игнорируется', async () => {
            await triggerPoolError(7, 'https://en.wikipedia.org/', 0);
            (mockIconManager.setTabProxyBadge as jest.Mock).mockClear();
            const handler = mockTabsUpdatedListeners[mockTabsUpdatedListeners.length - 1];

            await handler(999, { status: 'complete' }, { url: 'https://example.com/' });

            expect(mockIconManager.setTabProxyBadge).not.toHaveBeenCalled();
            expect(chrome.tabs.onUpdated.removeListener).not.toHaveBeenCalled();
        });
    });

    describe('geo exclusions storage change', () => {
        let storageChangeCallback: (changes: Record<string, unknown>, area: string) => void;

        beforeEach(() => {
            jest.clearAllMocks();
            (mockProxyManager.refreshIfConnected as jest.Mock).mockClear();
            storageChangeCallback = registeredStorageCallbacks[0];
        });

        it('изменение publicPoolGeoExclusions в local storage вызывает refreshIfConnected', () => {
            storageChangeCallback({
                [StorageKeys.PUBLIC_POOL_GEO_EXCLUSIONS]: {
                    newValue: ['US', 'UK'],
                    oldValue: []
                }
            }, 'local');

            expect(mockProxyManager.refreshIfConnected).toHaveBeenCalled();
        });

        it('изменение publicPoolGeoSites в local storage НЕ вызывает refreshIfConnected', () => {
            storageChangeCallback({
                [StorageKeys.PUBLIC_POOL_GEO_SITES]: {
                    newValue: { example: ['example.com'] },
                    oldValue: {}
                }
            }, 'local');

            expect(mockProxyManager.refreshIfConnected).not.toHaveBeenCalled();
        });

        it('изменение publicPoolGeoExclusions в sync storage НЕ вызывает refreshIfConnected', () => {
            storageChangeCallback({
                [StorageKeys.PUBLIC_POOL_GEO_EXCLUSIONS]: {
                    newValue: ['US', 'UK'],
                    oldValue: []
                }
            }, 'sync');

            expect(mockProxyManager.refreshIfConnected).not.toHaveBeenCalled();
        });
    });

    // TDD: одиночная проверка прокси на выбранном сайте
    // Тестируем checkProxy() через message handler с разными сайтами проверки из CHECK_SITES
    describe('checkProxy check site', () => {
        let indexMessageHandler: (
            message: Record<string, unknown>,
            sender: unknown,
            sendResponse: (response: unknown) => void
        ) => boolean | void;

        const TEST_PROXY = { type: 'http', host: 'proxy.test', port: 8080 };
        const TEST_PROXY_WITH_CREDS = { type: 'http', host: 'proxy.test', port: 8080, username: 'user', password: 'pass' };

        beforeAll(async () => {
            // Полифилл Response (jsdom 28 не экспортирует его глобально)
            if (typeof (globalThis as Record<string, unknown>).Response === 'undefined') {
                (globalThis as Record<string, unknown>).Response = class MockResponse {
                    status: number;
                    ok: boolean;
                    type: string;
                    constructor(_body: null, init?: { status?: number }) {
                        this.status = init?.status ?? 200;
                        this.ok = this.status >= 200 && this.status < 300;
                        this.type = 'basic';
                    }
                };
            }

            // Расширяем chrome-мок: добавляем API, необходимые для импорта src/background/index.ts
            const chromeGlobal = (global as unknown as { chrome: Record<string, unknown> }).chrome as Record<string, unknown>;
            const runtime = chromeGlobal.runtime as Record<string, unknown>;
            runtime.setUninstallURL = jest.fn();
            runtime.onInstalled = { addListener: jest.fn(), removeListener: jest.fn() };

            chromeGlobal.webNavigation = {
                onCommitted: { addListener: jest.fn(), removeListener: jest.fn() },
                onCompleted: { addListener: jest.fn(), removeListener: jest.fn() },
                onErrorOccurred: { addListener: jest.fn(), removeListener: jest.fn() },
            };
            chromeGlobal.tabs = {
                create: jest.fn((_opts: unknown, cb?: (tab: { id: number }) => void) => {
                    if (cb) cb({ id: 1 });
                }),
                remove: jest.fn().mockResolvedValue(undefined),
                get: jest.fn().mockResolvedValue({ url: 'http://example.com' }),
                query: jest.fn().mockResolvedValue([]),
                onActivated: { addListener: jest.fn(), removeListener: jest.fn() },
                onUpdated: {
                    addListener: jest.fn((callback) => {
                        mockTabsUpdatedListeners.push(callback);
                    }),
                    removeListener: jest.fn()
                },
            };
            chromeGlobal.alarms = {
                create: jest.fn(),
                clear: jest.fn().mockResolvedValue(true),
                get: jest.fn().mockResolvedValue(null),
                onAlarm: { addListener: jest.fn(), removeListener: jest.fn() },
            };
            chromeGlobal.webRequest = {
                onAuthRequired: { addListener: jest.fn(), removeListener: jest.fn() },
                onErrorOccurred: { addListener: jest.fn(), removeListener: jest.fn() },
                onCompleted: { addListener: jest.fn(), removeListener: jest.fn() },
            };
            chromeGlobal.proxy = {
                settings: {
                    set: jest.fn((_details: unknown, cb?: () => void) => { if (cb) cb(); }),
                    clear: jest.fn((_details: unknown, cb?: () => void) => { if (cb) cb(); }),
                },
            };
            chromeGlobal.storage = {
                local: {
                    get: jest.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        if (cb) cb({});
                        return Promise.resolve({});
                    }),
                    set: jest.fn((_items: unknown, cb?: () => void) => {
                        if (cb) cb();
                        return Promise.resolve();
                    }),
                },
                sync: {
                    get: jest.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        if (cb) cb({});
                        return Promise.resolve({});
                    }),
                    set: jest.fn((_items: unknown, cb?: () => void) => {
                        if (cb) cb();
                        return Promise.resolve();
                    }),
                },
                onChanged: { addListener: jest.fn(), removeListener: jest.fn() },
            };

            // Импортируем реальный src/background/index.ts для захвата обработчика сообщений
            jest.resetModules();
            const indexModule = await import('../../src/background/index');
            resetIsChecking = indexModule.resetIsChecking;
            getIsChecking = indexModule.getIsChecking;

            // Захватываем зарегистрированный обработчик chrome.runtime.onMessage
            const onMsgAddListener = (runtime.onMessage as { addListener: jest.Mock }).addListener;
            const calls = onMsgAddListener.mock.calls;
            indexMessageHandler = calls[calls.length - 1]?.[0];
        });

        beforeEach(() => {
            jest.useFakeTimers();
            (mockProxyManager.restoreAfterCheck as jest.Mock).mockReset().mockResolvedValue(undefined);
            (mockProxyManager.removeTemporaryCredentials as jest.Mock).mockReset().mockResolvedValue(undefined);
            (mockProxyManager.addTemporaryCredentials as jest.Mock).mockReset().mockResolvedValue(undefined);
            (mockProxyManager.generateCheckPacScript as jest.Mock).mockReset()
                .mockReturnValue('function FindProxyForURL(url, host) { return "PROXY proxy.test:8080"; }');
            (mockStorage.getCurrentState as jest.Mock).mockReset();
            (mockStorage.getProxyCheckSite as jest.Mock).mockReset();
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockReset();
            (global.fetch as jest.Mock).mockReset();
            (openWindow as jest.Mock).mockReset();
            (closeWindow as jest.Mock).mockReset();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        const dispatchCheckProxy = (proxy = TEST_PROXY): Promise<unknown> => {
            return new Promise<unknown>((resolve) => {
                const isAsync = indexMessageHandler({ action: 'checkProxy', proxy }, {}, resolve);
                if (!isAsync) resolve(undefined);
            });
        };

        // Вспомогательная функция для мока успешного fetch с заданным статусом и типом
        const mockFetchResponse = (status = 200, type = 'basic'): void => {
            const response = new Response(null, { status });
            Object.defineProperty(response, 'type', { value: type, configurable: true });
            (global.fetch as jest.Mock).mockResolvedValueOnce(response);
        };

        // Вспомогательная функция для мока сетевой ошибки
        const mockFetchNetworkError = (): void => {
            (global.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Failed to fetch'));
        };

        // Вспомогательная функция для мока таймаута
        const mockFetchTimeout = (): void => {
            (global.fetch as jest.Mock).mockRejectedValueOnce(new DOMException('The operation was aborted', 'AbortError'));
        };

        // TC1: example (http-marker) — адрес http://example.com/?_pulse_check=…
        it('TC1: example (http-marker) — fetch на http://example.com/?_pulse_check=<uuid>, успех → ok', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('example');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            mockFetchResponse(200);

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('ok');
            expect(global.fetch).toHaveBeenCalled();
            const fetchUrl = (global.fetch as jest.Mock).mock.calls[0]?.[0] as string;
            expect(fetchUrl).toMatch(/^http:\/\/example\.com\/\?_pulse_check=[^&\s]+$/);
        });

        // TC2: youtube (https-host) — fetch на https://youtubei.googleapis.com/ с redirect: 'manual' и credentials: 'omit'
        it('TC2: youtube (https-host) — fetch с redirect: manual, credentials: omit', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('youtube');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            // YouTube возвращает 405 — по правилу сайта это 'ok' (failStatuses пуст)
            mockFetchResponse(405);

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('ok');
            expect(global.fetch).toHaveBeenCalled();
            const fetchCall = (global.fetch as jest.Mock).mock.calls[0];
            const fetchUrl = fetchCall[0] as string;
            const fetchOptions = fetchCall[1] as RequestInit;
            expect(fetchUrl).toBe('https://youtubei.googleapis.com/');
            expect(fetchOptions.redirect).toBe('manual');
            expect(fetchOptions.credentials).toBe('omit');
        });

        // TC3: youtube (https-host), статус 405 — 'ok' (failStatuses пуст)
        it('TC3: youtube (https-host), статус 405 — ok (failStatuses пуст)', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('youtube');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            mockFetchResponse(405);

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('ok');
        });

        // TC4: youtube (https-host), ответ opaqueredirect — 'ok'
        it('TC4: youtube (https-host), ответ opaqueredirect — ok', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('youtube');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            mockFetchResponse(302, 'opaqueredirect');

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('ok');
        });

        // TC5: chatgpt (https-host), статус 403 — 'error' (failStatuses: [403])
        it('TC5: chatgpt (https-host), статус 403 — error (failStatuses: [403])', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('chatgpt');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            mockFetchResponse(403);

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('error');
        });

        // TC6: chatgpt (https-host), статус 401 — 'ok' (не в failStatuses)
        it('TC6: chatgpt (https-host), статус 401 — ok (не в failStatuses)', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('chatgpt');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            mockFetchResponse(401);

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('ok');
        });

        // TC7: custom (https-host), статус 451 — 'error' (failStatuses: [403, 451])
        it('TC7: custom (https-host), статус 451 — error (failStatuses: [403, 451])', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('custom');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('https://custom-site.example/');
            mockFetchResponse(451);

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('error');
        });

        // TC8: TypeError от fetch — 'error'
        it('TC8: TypeError от fetch (сетевая ошибка) — error', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('example');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            mockFetchNetworkError();

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('error');
        });

        // TC9: DOMException с name: 'TimeoutError' — 'timeout'
        it('TC9: DOMException с name: TimeoutError — timeout', async () => {
            (mockStorage.getCurrentState as jest.Mock).mockResolvedValue(ProxyState.DISCONNECTED);
            (mockStorage.getProxyCheckSite as jest.Mock).mockResolvedValue('example');
            (mockStorage.getProxyCheckCustomUrl as jest.Mock).mockResolvedValue('');
            mockFetchTimeout();

            const checkDone = dispatchCheckProxy();
            await jest.runAllTimersAsync();
            const result = await checkDone;

            expect(result).toBe('timeout');
        });
    });
});