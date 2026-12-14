import { mockHelpers } from '../setup';

let ProxyManager: typeof import('../../src/background/proxy-manager').ProxyManager;

const createPreset = (domains: string[], enabled = true, isDefault = false, id = 'test-preset') => ({
    id,
    name: 'Test',
    domains,
    enabled,
    isDefault,
    order: 0,
    createdAt: 0,
    updatedAt: 0
});

// Порядок пресетов задаёт поле order: getAll() ставит isDefault первым,
// остальные сортирует по order. createPreset всегда order:0, поэтому
// для тестов порядка pool → own нужен order > 0 у own-пресета.
const createPresetWithOrder = (
    domains: string[],
    order: number,
    enabled = true,
    isDefault = false,
    id = 'test-preset',
    extra: Record<string, unknown> = {}
) => ({
    id,
    name: 'Test',
    domains,
    enabled,
    isDefault,
    order,
    createdAt: 0,
    updatedAt: 0,
    ...extra
});

const createProxy = (
    host: string,
    port: number,
    type: string = 'http',
    isDefault: boolean = true,
    username?: string,
    password?: string
) => ({
    id: 'test-proxy',
    type,
    host,
    port,
    isDefault,
    username,
    password,
    createdAt: 0,
    updatedAt: 0
});

describe('proxy-manager.ts - ProxyManagerService', () => {
    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        jest.resetModules();
        jest.useFakeTimers();
        
        const proxyManagerModule = await import('../../src/background/proxy-manager');
        ProxyManager = proxyManagerModule.ProxyManager;
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    describe('init()', () => {
        it('should load domains from presets and check target state', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.init();

            expect(chrome.storage.local.get).toHaveBeenCalledWith('presets', expect.any(Function));
            expect(chrome.storage.local.get).toHaveBeenCalledWith('targetState', expect.any(Function));
        });

        it('should disable proxy if target state is disconnected', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
            });

            await ProxyManager.init();

            expect(chrome.proxy.settings.clear).toHaveBeenCalledWith(
                { scope: 'regular' },
                expect.any(Function)
            );
        });

        it('should set connecting state and schedule toggle if target state is connected', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'connected',
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
                proxies: [createProxy('127.0.0.1', 8080)],
            });

            await ProxyManager.init();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'connecting' },
                expect.any(Function)
            );

            await jest.runAllTimersAsync();
            
            expect(chrome.proxy.settings.set).toHaveBeenCalled();
        });
    });

    describe('toggle()', () => {
        it('should enable proxy if target state is connected', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'connected',
                migrationCompleted: true,
                proxies: [createProxy('192.168.1.1', 3128)],
                presets: [createPreset(['example.com'])],
            });

            await ProxyManager.toggle();

            expect(chrome.proxy.settings.set).toHaveBeenCalledWith(
                {
                    value: {
                        mode: 'pac_script',
                        pacScript: { data: expect.any(String) },
                    },
                    scope: 'regular',
                },
                expect.any(Function)
            );
        });

        it('should disable proxy if target state is disconnected', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
            });

            await ProxyManager.toggle();

            expect(chrome.proxy.settings.clear).toHaveBeenCalledWith(
                { scope: 'regular' },
                expect.any(Function)
            );
        });
    });

    describe('enable()', () => {
        it('should set proxy with PAC script containing domains from presets', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['custom.com', 'another.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('custom.com');
            expect(pacScript).toContain('another.com');
            expect(pacScript).toContain('PROXY 10.0.0.1:8080');
        });

        it('should set state to connected on success', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const callback = setCall[1];
            callback();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'connected' },
                expect.any(Function)
            );
        });

        // SYNC (8d23446): при отсутствии прокси enable() ставит DISCONNECTED, не ERROR —
        // попап сам не даёт включиться без прокси (TC-D3f), ошибка тут не нужна
        it('should set state to disconnected if no proxy configured', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [],
                migrationCompleted: true,
                presets: [],
            });

            await ProxyManager.enable();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'disconnected' },
                expect.any(Function)
            );
        });

        it('should set state to disconnected when all proxies have isDefault=false (FIX-001)', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [
                    createProxy('10.0.0.1', 8080, 'http', false), // isDefault = false
                    createProxy('10.0.0.2', 8081, 'http', false), // isDefault = false
                ],
                migrationCompleted: true,
                presets: [],
            });

            await ProxyManager.enable();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'disconnected' },
                expect.any(Function)
            );
        });

        it('connects without default proxy when a pool preset is active', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            const proxy2 = { protocol: 'socks5', ip: '5.6.7.8', port: 1081, score: 4, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxies: [],
                presets: [{
                    ...createPreset(['pool-site.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1, proxy2],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                    'socks5://5.6.7.8:1081': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            expect(setCall).toBeDefined();
            expect(setCall[0].value.mode).toBe('pac_script');
            const pacScript = setCall[0].value.pacScript.data;
            expect(pacScript).toContain('pool-site.com');

            const callback = setCall[1];
            callback();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'connected' },
                expect.any(Function)
            );
        });

        it('stays disconnected without default proxy and without pool preset', async () => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxies: [],
                presets: [createPreset(['own-site.com'], true, false, 'own-preset')],
            });

            await ProxyManager.enable();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'disconnected' },
                expect.any(Function)
            );
            expect(chrome.proxy.settings.set).not.toHaveBeenCalled();
        });

        it('uses DIRECT fallback and skips DEFAULT_DOMAINS without default proxy', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxies: [],
                presets: [{
                    ...createPreset(['pool-site.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('DIRECT');
        });

        it('enable() without options increments ga4_activation_count', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
                ga4_activation_count: 5,
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const callback = setCall[1];
            callback();

            const calls = (chrome.storage.local.set as jest.Mock).mock.calls;
            const gaCountCall = calls.find((call: any[]) =>
                call[0] && typeof call[0] === 'object' && 'ga4_activation_count' in call[0]
            );

            expect(gaCountCall).toBeDefined();
            expect(gaCountCall![0].ga4_activation_count).toBe(6);
        });
    });

    describe('refreshIfConnected()', () => {
        it('refreshIfConnected (silent) does not write ga4_activation_count', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
                ga4_activation_count: 5,
                targetState: 'connected',
                currentState: 'connected',
            });

            (ProxyManager as any).cachedPacScript = '__cached_pac__';

            await ProxyManager.refreshIfConnected();

            const calls = (chrome.storage.local.set as jest.Mock).mock.calls;
            const gaCountCalls = calls.filter((call: any[]) =>
                call[0] && typeof call[0] === 'object' && 'ga4_activation_count' in call[0]
            );

            expect(gaCountCalls.length).toBe(0);
        });

        it('refreshIfConnected (silent) does not send proxy_activated', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
                targetState: 'connected',
                currentState: 'connected',
            });

            (ProxyManager as any).cachedPacScript = '__cached_pac__';

            const trackEventSpy = jest.spyOn(require('../../src/shared/analytics'), 'trackEvent').mockImplementation(() => {});

            await ProxyManager.refreshIfConnected();

            const proxyActivatedCalls = trackEventSpy.mock.calls.filter((call: any[]) =>
                call[0] === 'proxy_activated'
            );

            expect(proxyActivatedCalls.length).toBe(0);

            trackEventSpy.mockRestore();
        });

        it('refreshIfConnected is a no-op when not connected', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
                targetState: 'disconnected',
                currentState: 'disconnected',
            });

            await ProxyManager.refreshIfConnected();

            expect(chrome.proxy.settings.set).not.toHaveBeenCalled();
        });
    });

    describe('PAC pool routing', () => {
        const runPac = async (presets: any[]) => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets,
                publicProxyCatalog: { fetchedAt: Date.now(), proxies: [proxy1] },
                publicProxyCheckResults: { 'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() } },
            });
            await ProxyManager.enable();
            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;
            const execPac = new Function(pac + '; return { FindProxyForURL, domainProxyMap, domainPoolMap };');
            return execPac() as { FindProxyForURL: (url: string, host: string) => string; domainProxyMap: Record<string, string>; domainPoolMap: Record<string, number> };
        };

        describe('own and pool preset order', () => {
        it('pool preset after own preset: PAC returns pool members', async () => {
            const { FindProxyForURL, domainProxyMap, domainPoolMap } = await runPac([
                createPresetWithOrder(['conflict.com'], 0, true, false, 'own-preset'),
                createPresetWithOrder(['conflict.com'], 1, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
            ]);

            expect(FindProxyForURL('https://conflict.com/', 'conflict.com')).toBe('SOCKS5 1.2.3.4:1080');
            expect(domainPoolMap['conflict.com']).toBeDefined();
            expect(domainProxyMap['conflict.com']).toBeUndefined();
        });

        it('own preset after pool preset: PAC returns own proxy', async () => {
            const { FindProxyForURL, domainProxyMap, domainPoolMap } = await runPac([
                createPresetWithOrder(['conflict.com'], 1, true, false, 'own-preset'),
                createPresetWithOrder(['conflict.com'], 0, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
            ]);

            expect(FindProxyForURL('https://conflict.com/', 'conflict.com')).toBe('PROXY 10.0.0.1:3128');
            expect(domainProxyMap['conflict.com']).toBe('PROXY 10.0.0.1:3128');
            expect(domainPoolMap['conflict.com']).toBeUndefined();
        });

        it('domain of the isDefault preset stays DIRECT whatever own and pool order', async () => {
            for (const presets of [
                [
                    createPresetWithOrder(['conflict.com'], 0, true, false, 'own-preset'),
                    createPresetWithOrder(['conflict.com'], 1, true, true, 'ignore-list'),
                    createPresetWithOrder(['conflict.com'], 2, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
                ],
                [
                    createPresetWithOrder(['conflict.com'], 0, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
                    createPresetWithOrder(['conflict.com'], 1, true, false, 'own-preset'),
                    createPresetWithOrder(['conflict.com'], 2, true, true, 'ignore-list'),
                ],
            ]) {
                mockHelpers.resetAllMocks();
                const { FindProxyForURL } = await runPac(presets);
                expect(FindProxyForURL('https://conflict.com/', 'conflict.com')).toBe('DIRECT');
            }
        });
});
    });

    describe('getRouteForUrl()', () => {
        it('should mark route as viaProxyAll for non-preset sites when proxyByDefault is enabled', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['preset-site.com'])],
                proxyByDefault: true,
            });

            await ProxyManager.enable();

            const route = ProxyManager.getRouteForUrl('https://random-site.com/page');

            expect(route).not.toBeNull();
            expect(route!.kind).toBe('own');
            expect(route!.viaProxyAll).toBe(true);
            expect(route!.server!.host).toBe('10.0.0.1');
        });

        it('should not mark route as viaProxyAll for preset-matched sites', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['preset-site.com'])],
                proxyByDefault: true,
            });

            await ProxyManager.enable();

            const route = ProxyManager.getRouteForUrl('https://preset-site.com/page');

            expect(route).not.toBeNull();
            expect(route!.kind).toBe('own');
            expect(route!.viaProxyAll).toBe(false);
            expect(route!.server!.host).toBe('10.0.0.1');
        });

        it('should return null for ignore-list sites even when proxyByDefault is enabled', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['ignored.com'], true, true, 'ignore-list')],
                proxyByDefault: true,
            });

            await ProxyManager.enable();

            expect(ProxyManager.getRouteForUrl('https://ignored.com/page')).toBeNull();
        });

        it('should return null for non-preset sites when proxyByDefault is disabled', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['preset-site.com'])],
                proxyByDefault: false,
            });

            await ProxyManager.enable();

            expect(ProxyManager.getRouteForUrl('https://random-site.com/page')).toBeNull();
        });

        it('should return pool route for pool preset domain', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            const proxy2 = { protocol: 'socks5', ip: '5.6.7.8', port: 1081, score: 4, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [{
                    ...createPreset(['pool-site.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1, proxy2],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                    'socks5://5.6.7.8:1081': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const route = ProxyManager.getRouteForUrl('https://pool-site.com/page');

            expect(route).not.toBeNull();
            expect(route!.kind).toBe('pool');
            expect(route!.server).toBeNull();
            expect(route!.poolSize).toBe(2);
            expect(route!.viaProxyAll).toBe(false);
            expect(route!.presetId).toBe('pool-preset');
            expect(route!.poolRule).toBe('pool-site.com');

            // Состав route.poolMembers сверяется с pools[] PAC, снятого из того же
            // enable(): строки PAC маршрута и PAC-скрипта собирает resolvePools.
            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;
            const execPac = new Function(pac + '; return { domainPoolMap, pools };');
            const { domainPoolMap, pools } = execPac() as { domainPoolMap: Record<string, number>; pools: string[][] };
            const pacPoolMembers = pools[domainPoolMap['pool-site.com']];

            expect(route!.poolMembers).toEqual([
                { key: 'socks5://1.2.3.4:1080', ip: '1.2.3.4', pac: 'SOCKS5 1.2.3.4:1080' },
                { key: 'socks5://5.6.7.8:1081', ip: '5.6.7.8', pac: 'SOCKS5 5.6.7.8:1081' },
            ]);
            expect(route!.poolMembers!.map(m => m.pac)).toEqual(pacPoolMembers);
        });

        it('should give ignore-list priority over pool routes', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [
                    {
                        ...createPreset(['shared-domain.com'], true, false, 'pool-preset'),
                        proxyId: null,
                        publicPool: { protocols: ['socks5' as const] },
                    },
                    createPreset(['shared-domain.com'], true, true, 'ignore-list'),
                ],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            expect(ProxyManager.getRouteForUrl('https://shared-domain.com/page')).toBeNull();
        });

        it('own and pool preset order: pool preset after own preset gives kind pool', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [
                    createPresetWithOrder(['conflict.com'], 0, true, false, 'own-preset'),
                    createPresetWithOrder(['conflict.com'], 1, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
                ],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const route = ProxyManager.getRouteForUrl('https://conflict.com/page');

            expect(route).not.toBeNull();
            expect(route!.kind).toBe('pool');
            expect(route!.server).toBeNull();
        });

        it('own and pool preset order: own preset after pool preset gives kind own', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [
                    createPresetWithOrder(['conflict.com'], 1, true, false, 'own-preset'),
                    createPresetWithOrder(['conflict.com'], 0, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
                ],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const route = ProxyManager.getRouteForUrl('https://conflict.com/page');

            expect(route).not.toBeNull();
            expect(route!.kind).toBe('own');
            expect(route!.server).not.toBeNull();
            expect(route!.server!.host).toBe('10.0.0.1');
            expect(route!.viaProxyAll).toBe(false);
        });

        it('own and pool preset order: domain of the isDefault preset gives null route whatever own and pool order', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            const ownFirst = {
                migrationCompleted: true,
                proxyByDefault: false,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [
                    createPresetWithOrder(['conflict.com'], 0, true, false, 'own-preset'),
                    createPresetWithOrder(['conflict.com'], 1, true, true, 'ignore-list'),
                    createPresetWithOrder(['conflict.com'], 2, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
                ],
                publicProxyCatalog: { fetchedAt: Date.now(), proxies: [proxy1] },
                publicProxyCheckResults: { 'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() } },
            };
            const poolFirst = { ...ownFirst, presets: [
                createPresetWithOrder(['conflict.com'], 0, true, false, 'pool-preset', { proxyId: null, publicPool: { protocols: ['socks5' as const] } }),
                createPresetWithOrder(['conflict.com'], 1, true, false, 'own-preset'),
                createPresetWithOrder(['conflict.com'], 2, true, true, 'ignore-list'),
            ] };

            for (const data of [ownFirst, poolFirst]) {
                mockHelpers.resetAllMocks();
                mockHelpers.setLocalStorageData(data);
                await ProxyManager.enable();
                expect(ProxyManager.getRouteForUrl('https://conflict.com/page')).toBeNull();
            }
        });
    });

    describe('getProxyForUrl()', () => {
        it('should return proxy label for own preset domain', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['own-site.com'])],
                proxyByDefault: false,
            });

            await ProxyManager.enable();

            const label = ProxyManager.getProxyForUrl('https://own-site.com/page');
            expect(label).toBe('10.0.0.1:8080');
        });

        it('should return "Public pool (N)" for pool preset domain', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            const proxy2 = { protocol: 'socks5', ip: '5.6.7.8', port: 1081, score: 4, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [{
                    ...createPreset(['pool-site.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1, proxy2],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                    'socks5://5.6.7.8:1081': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            expect(ProxyManager.getProxyForUrl('https://pool-site.com/page')).toBe('Public pool (2)');
        });

        it('should return null for ignore-list domain with pool', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [
                    createPreset(['ignored.com'], true, true, 'ignore-list'),
                    {
                        ...createPreset(['pool-site.com'], true, false, 'pool-preset'),
                        proxyId: null,
                        publicPool: { protocols: ['socks5' as const] },
                    },
                ],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            expect(ProxyManager.getProxyForUrl('https://ignored.com/page')).toBeNull();
        });
    });

    describe('getProxyServerForUrl()', () => {
        it('should return proxy server for own preset domain', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['own-site.com'])],
                proxyByDefault: false,
            });

            await ProxyManager.enable();

            const server = ProxyManager.getProxyServerForUrl('https://own-site.com/page');
            expect(server).not.toBeNull();
            expect(server!.host).toBe('10.0.0.1');
        });

        it('should return null for pool route', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [{
                    ...createPreset(['pool-site.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            expect(ProxyManager.getProxyServerForUrl('https://pool-site.com/page')).toBeNull();
        });

        it('should return null after disable clears routing cache', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [{
                    ...createPreset(['pool-site.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const routeBefore = ProxyManager.getRouteForUrl('https://pool-site.com/page');
            expect(routeBefore).not.toBeNull();
            expect(routeBefore!.kind).toBe('pool');

            await ProxyManager.disable();

            expect(ProxyManager.getRouteForUrl('https://pool-site.com/page')).toBeNull();
            expect(ProxyManager.getProxyServerForUrl('https://pool-site.com/page')).toBeNull();
        });
    });

    describe('disable()', () => {
        it('should clear proxy settings', async () => {
            mockHelpers.setLocalStorageData({ migrationCompleted: true });
            
            await ProxyManager.disable();

            expect(chrome.proxy.settings.clear).toHaveBeenCalledWith(
                { scope: 'regular' },
                expect.any(Function)
            );
        });

        it('should set state to disconnected on success', async () => {
            mockHelpers.setLocalStorageData({ migrationCompleted: true });
            
            await ProxyManager.disable();

            const clearCall = (chrome.proxy.settings.clear as jest.Mock).mock.calls[0];
            const callback = clearCall[1];
            callback();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'disconnected' },
                expect.any(Function)
            );
        });
    });

    describe('toASCII() - IDN domain conversion', () => {
        it('should convert Cyrillic domains to Punycode', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['тест.рф'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('xn--e1aybc.xn--p1ai');
        });

        it('should keep ASCII-only domains unchanged', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['example.com', 'test.org'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('example.com');
            expect(pacScript).toContain('test.org');
        });

        it('should handle wildcard IDN domains', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['*.яндекс.рф'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('*.xn--d1acpjx3f.xn--p1ai');
        });

        it('should handle mixed ASCII and non-ASCII labels', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['sub.домен.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('sub.xn--d1acufc.com');
        });
    });

    describe('formatProxyForPac()', () => {
        it('should format HTTP proxy as PROXY', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080, 'http')],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('PROXY 10.0.0.1:8080');
        });

        it('should format SOCKS5 proxy as SOCKS5', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 1080, 'socks5')],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('SOCKS5 10.0.0.1:1080');
        });

        it('should format HTTPS proxy as HTTPS', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 443, 'https')],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('HTTPS 10.0.0.1:443');
        });

        it('should format SOCKS4 proxy as SOCKS', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 1080, 'socks4')],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('SOCKS 10.0.0.1:1080');
        });

        it('should default to PROXY for unknown types', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 8080, 'unknown' as any)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('PROXY 10.0.0.1:8080');
        });
    });

    describe('registerAuthHandler()', () => {
        it('should register auth handler on init', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
            });

            await ProxyManager.init();

            expect(chrome.webRequest.onAuthRequired.addListener).toHaveBeenCalledWith(
                expect.any(Function),
                { urls: ['<all_urls>'] },
                ['asyncBlocking']
            );
        });
    });

    describe('handleAuthRequired()', () => {
        it('should return credentials for known proxy', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('proxy.example.com', 8080, 'http', true, 'user1', 'pass1')],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.example.com', port: 8080 },
            });

            expect(result).toEqual({
                authCredentials: { username: 'user1', password: 'pass1' },
            });
        });

        it('should return {} (default handling) for unknown proxy challenge', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('proxy.example.com', 8080, 'http', true, 'user1', 'pass1')],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'unknown.proxy.com', port: 9999 },
            });

            // Раньше здесь был { cancel: true } — он рвал запрос без шанса ввести
            // пароль. Теперь отдаём {} → Chrome показывает штатный диалог логина.
            expect(result).toEqual({});
        });

        it('should NOT leak proxy credentials to a server (non-proxy) auth challenge', async () => {
            // Регрессия: onAuthRequired срабатывает и на серверный 401. Раньше при
            // совпадении host:port расширение отдавало креды прокси серверу и,
            // хуже, cancel'ило любой серверный challenge, ломая Basic/NTLM в браузере.
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('proxy.example.com', 8080, 'http', true, 'user1', 'pass1')],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'https://proxy.example.com:8080/',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: false,
                challenger: { host: 'proxy.example.com', port: 8080 },
            });

            expect(result).toEqual({});
        });

        it('should return {} (default handling) when no challenger provided', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('proxy.example.com', 8080, 'http', true, 'user1', 'pass1')],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
            });

            expect(result).toEqual({});
        });

        it('TC 1: credentials берутся из temporaryCredentials когда основной map пуст', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [],
            });

            await ProxyManager.init();

            (ProxyManager as any).addTemporaryCredentials('temp.host', 8080, 'temp_user', 'temp_pass');

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'temp.host', port: 8080 },
            });

            expect(result).toEqual({
                authCredentials: { username: 'temp_user', password: 'temp_pass' },
            });
        });

        it('TC 2: fallback на основной credentials map когда temporaryCredentials пуст', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('working.host', 3128, 'http', true, 'main_user', 'main_pass')],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'working.host', port: 3128 },
            });

            expect(result).toEqual({
                authCredentials: { username: 'main_user', password: 'main_pass' },
            });
        });

        it('TC 3: temporaryCredentials имеют приоритет над основным credentials map', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('shared.host', 3128, 'http', true, 'main_user', 'main_pass')],
            });

            await ProxyManager.init();

            (ProxyManager as any).addTemporaryCredentials('shared.host', 3128, 'temp_user', 'temp_pass');

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'shared.host', port: 3128 },
            });

            expect(result).toEqual({
                authCredentials: { username: 'temp_user', password: 'temp_pass' },
            });
        });
    });

    describe('loadCredentials()', () => {
        it('should load credentials from proxies with username and password', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [
                    createProxy('proxy1.com', 8080, 'http', true, 'user1', 'pass1'),
                ],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy1.com', port: 8080 },
            });

            expect(result).toEqual({
                authCredentials: { username: 'user1', password: 'pass1' },
            });
        });

        it('should skip proxies without credentials', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [
                    createProxy('proxy1.com', 8080, 'http', true),
                ],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy1.com', port: 8080 },
            });

            expect(result).toEqual({});
        });

        it('should reload credentials on enable()', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('proxy.test.com', 3128, 'http', true, 'newuser', 'newpass')],
            });

            await ProxyManager.init();
            await ProxyManager.enable();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.test.com', port: 3128 },
            });

            expect(result).toEqual({
                authCredentials: { username: 'newuser', password: 'newpass' },
            });
        });
    });

    describe('punycodeEncode() - Unicode string encoding', () => {
        it('should encode simple Cyrillic word correctly', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['москва.рф'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('xn--80adxhks.xn--p1ai');
        });

        it('should encode emoji domain', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['💻.example.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('xn--');
            expect(pacScript).not.toContain('💻');
        });

        it('should handle Chinese characters', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['中文.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('xn--fiq228c.com');
        });

        it('should handle Arabic characters', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['مثال.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('xn--');
            expect(pacScript).not.toContain('مثال');
        });
    });

    describe('toASCII() - edge cases', () => {
        it('should handle domain with only ASCII but special characters', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test-site.example.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('test-site.example.com');
        });

        it('should handle deeply nested subdomains with IDN', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['sub.тест.домен.рф'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('sub.xn--e1aybc.xn--d1acufc.xn--p1ai');
        });

        it('should handle empty domain gracefully in preset', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['valid.com', ''])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('valid.com');
        });
    });

    describe('loadCredentials() - edge cases', () => {
        it('should handle multiple proxies with same host but different ports', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [
                    { ...createProxy('proxy.com', 8080, 'http', true, 'user8080', 'pass8080'), id: 'proxy1' },
                    { ...createProxy('proxy.com', 3128, 'http', false, 'user3128', 'pass3128'), id: 'proxy2' },
                ],
            });

            await ProxyManager.init();

            const result8080 = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.com', port: 8080 },
            });

            const result3128 = await mockHelpers.triggerAuthRequired({
                requestId: '2',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.com', port: 3128 },
            });

            expect(result8080).toEqual({
                authCredentials: { username: 'user8080', password: 'pass8080' },
            });
            expect(result3128).toEqual({
                authCredentials: { username: 'user3128', password: 'pass3128' },
            });
        });

        it('should handle proxy with only username (no password)', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [
                    { ...createProxy('proxy.com', 8080, 'http', true), id: 'proxy1', username: 'user' },
                ],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.com', port: 8080 },
            });

            expect(result).toEqual({});
        });

        it('should handle proxy with only password (no username)', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [
                    { ...createProxy('proxy.com', 8080, 'http', true), id: 'proxy1', password: 'pass' },
                ],
            });

            await ProxyManager.init();

            const result = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.com', port: 8080 },
            });

            expect(result).toEqual({});
        });

        it('should allow retry auth after credentials are reloaded', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('proxy.test.com', 3128, 'http', true, 'user1', 'pass1')],
            });

            await ProxyManager.init();

            const result1 = await mockHelpers.triggerAuthRequired({
                requestId: '1',
                url: 'http://test.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.test.com', port: 3128 },
            });

            expect(result1).toEqual({
                authCredentials: { username: 'user1', password: 'pass1' },
            });

            await ProxyManager.enable();

            const result2 = await mockHelpers.triggerAuthRequired({
                requestId: '2',
                url: 'http://test2.com',
                method: 'GET',
                frameId: 0,
                parentFrameId: -1,
                tabId: 1,
                type: 'main_frame' as chrome.webRequest.ResourceType,
                timeStamp: Date.now(),
                isProxy: true,
                challenger: { host: 'proxy.test.com', port: 3128 },
            });

            expect(result2).toEqual({
                authCredentials: { username: 'user1', password: 'pass1' },
            });
        });
    });

    describe('formatProxyForPac() - edge cases', () => {
        it('should handle IPv6 address in proxy host', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('[::1]', 8080, 'http')],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('PROXY [::1]:8080');
        });

        it('should handle hostname with port in proxy', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('proxy.internal.network', 9999, 'socks5')],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('SOCKS5 proxy.internal.network:9999');
        });
    });

    describe('registerAuthHandler() - edge cases', () => {
        it('should not fail if webRequest API is unavailable', async () => {
            const originalWebRequest = chrome.webRequest;
            (chrome as any).webRequest = undefined;

            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
            });

            await expect(ProxyManager.init()).resolves.not.toThrow();

            (chrome as any).webRequest = originalWebRequest;
        });

        it('should not fail if onAuthRequired is unavailable', async () => {
            const originalOnAuthRequired = chrome.webRequest.onAuthRequired;
            (chrome.webRequest as any).onAuthRequired = undefined;

            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
            });

            await expect(ProxyManager.init()).resolves.not.toThrow();

            (chrome.webRequest as any).onAuthRequired = originalOnAuthRequired;
        });
    });

    describe('PAC Script generation', () => {
        it('should generate valid PAC script with FindProxyForURL function', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('function FindProxyForURL');
            expect(pacScript).toContain('PROXY 127.0.0.1:8080');
            expect(pacScript).toContain('DIRECT');
        });
    });

    describe('check site PAC', () => {
        const TEST_PROXY = createProxy('1.2.3.4', 8080, 'http');
        const TEST_ID = 'test-uuid-123';

        beforeEach(() => {
            (ProxyManager as any).cachedPacScript = null;
        });

        // SYNC: generateCheckPacScript при isConnected больше не встраивает текст
        // cachedPacScript, а перегенерирует полный PAC через generatePacScript({testRule});
        // testRule внедряется первой инструкцией FindProxyForURL
        it('TC 1: proxy connected — test rule precedes routing rules in regenerated PAC', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('9.9.9.9', 3128)],
                migrationCompleted: true,
                presets: [createPreset(['routed.com'])],
            });
            (ProxyManager as any).cachedPacScript = 'non-null → isConnected=true';

            const result = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            const fnPos = result.indexOf('function FindProxyForURL');
            const checkPos = result.indexOf(`_pulse_check=${TEST_ID}`);
            const ignoreCheckPos = result.indexOf('ignoreList.length');
            expect(fnPos).toBeGreaterThanOrEqual(0);
            expect(checkPos).toBeGreaterThan(fnPos);
            expect(checkPos).toBeLessThan(ignoreCheckPos);
        });

        it('TC 2: proxy connected — full routing PAC is regenerated from current config', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('9.9.9.9', 3128)],
                migrationCompleted: true,
                presets: [createPreset(['routed.com'])],
            });
            (ProxyManager as any).cachedPacScript = 'non-null → isConnected=true';

            const result = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            // Маршрутизация из актуального конфига + внедрённое тестовое правило
            expect(result).toContain('PROXY 9.9.9.9:3128');
            expect(result).toContain('routed.com');
            expect(result).toMatch(/domainProxyMap\s*=/);
            expect(result).toContain(`_pulse_check=${TEST_ID}`);
        });

        it('TC 3: proxy disconnected — PAC contains test route and DIRECT fallback, no other routes', async () => {
            // cachedPacScript is null → disconnected state

            const result = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            expect(result).toContain(`_pulse_check=${TEST_ID}`);
            expect(result).toContain('PROXY 1.2.3.4:8080');
            expect(result).toContain('DIRECT');
            // No full PAC routing structures that appear in generatePacScript() output
            expect(result).not.toMatch(/domainProxyMap\s*=/);
            expect(result).not.toMatch(/ignoreList\s*=/);
        });

        it('TC 4: testId UUID is correctly inserted into the _pulse_check condition', async () => {
            const result = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            expect(result).toContain(`url.indexOf("_pulse_check=${TEST_ID}") !== -1`);
        });

        it('keeps the default example PAC byte-for-byte compatible', async () => {
            const result = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            expect(result).toBe(`
            function FindProxyForURL(url, host) {
                if (host === "example.com" && url.indexOf("_pulse_check=${TEST_ID}") !== -1) return "PROXY 1.2.3.4:8080";
                return "DIRECT";
            }
        `);
        });

        it('uses the descriptor host for http-marker rules', async () => {
            const descriptor = {
                key: 'http-marker.test',
                siteId: 'test',
                url: 'http://http-marker.test/',
                host: 'http-marker.test',
                mode: 'http-marker',
                failStatuses: [],
            };

            const pac = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID, descriptor);

            expect(pac).toContain('host === "http-marker.test"');
            expect(pac).toContain(`url.indexOf("_pulse_check=${TEST_ID}") !== -1`);
        });

        it('routes https-host checks only to the exact descriptor host', async () => {
            const descriptor = {
                key: 'test:check.test',
                siteId: 'test',
                url: 'https://check.test/path?query=1',
                host: 'check.test',
                mode: 'https-host',
                failStatuses: [],
            };
            const pac = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID, descriptor);
            const execPac = new Function(pac + '; return FindProxyForURL;');
            const findProxyForURL = execPac() as (url: string, host: string) => string;

            expect(pac).not.toContain('example.com');
            expect(findProxyForURL('https://check.test/', 'check.test')).toBe('PROXY 1.2.3.4:8080');
            expect(findProxyForURL('https://sub.check.test/', 'sub.check.test')).toBe('DIRECT');
            expect(findProxyForURL('https://other.test/', 'other.test')).toBe('DIRECT');
        });

        it('rejects https-host batches with more than one entry', async () => {
            const descriptor = {
                key: 'test:check.test',
                siteId: 'test',
                url: 'https://check.test/',
                host: 'check.test',
                mode: 'https-host',
                failStatuses: [],
            };

            const batch = [
                { proxy: TEST_PROXY, testId: 'first' },
                { proxy: TEST_PROXY, testId: 'second' },
            ];

            await expect((ProxyManager as any).generateBatchCheckPacScript(batch, descriptor))
                .rejects.toThrow();
        });

        it('executes a youtubei.googleapis.com https-host rule without matching subdomains', async () => {
            const descriptor = {
                key: 'youtubei.googleapis.com',
                siteId: 'youtube',
                url: 'https://youtubei.googleapis.com/',
                host: 'youtubei.googleapis.com',
                mode: 'https-host',
                failStatuses: [],
            };
            const pac = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID, descriptor);
            const findProxyForURL = new Function(`${pac}; return FindProxyForURL;`)();

            expect(findProxyForURL('https://youtubei.googleapis.com/', 'youtubei.googleapis.com'))
                .toBe('PROXY 1.2.3.4:8080');
            expect(findProxyForURL('https://www.youtubei.googleapis.com/', 'www.youtubei.googleapis.com'))
                .toBe('DIRECT');
        });

        it('executes an https-host check rule against the generated PAC script', async () => {
            const descriptor = {
                key: 'youtubei.googleapis.com',
                siteId: 'youtube',
                url: 'https://youtubei.googleapis.com/',
                host: 'youtubei.googleapis.com',
                mode: 'https-host',
                failStatuses: [],
            };

            const pac = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID, descriptor);
            const execPac = new Function(`${pac}; return FindProxyForURL;`);
            const findProxyForURL = execPac() as (url: string, host: string) => string;

            expect(pac).toContain('host === "youtubei.googleapis.com"');
            expect(findProxyForURL('https://youtubei.googleapis.com/', 'youtubei.googleapis.com'))
                .toBe('PROXY 1.2.3.4:8080');
        });

        describe('TC 5: proxy string format per proxy type', () => {
            it('HTTP proxy → PROXY host:port', async () => {
                const proxy = createProxy('10.0.0.1', 8888, 'http');
                const result = await (ProxyManager as any).generateCheckPacScript(proxy, TEST_ID);
                expect(result).toContain('PROXY 10.0.0.1:8888');
            });

            it('HTTPS proxy → HTTPS host:port', async () => {
                const proxy = createProxy('10.0.0.2', 443, 'https');
                const result = await (ProxyManager as any).generateCheckPacScript(proxy, TEST_ID);
                expect(result).toContain('HTTPS 10.0.0.2:443');
            });

            it('SOCKS4 proxy → SOCKS host:port', async () => {
                const proxy = createProxy('10.0.0.3', 1080, 'socks4');
                const result = await (ProxyManager as any).generateCheckPacScript(proxy, TEST_ID);
                expect(result).toContain('SOCKS 10.0.0.3:1080');
            });

            it('SOCKS5 proxy → SOCKS5 host:port', async () => {
                const proxy = createProxy('10.0.0.4', 1081, 'socks5');
                const result = await (ProxyManager as any).generateCheckPacScript(proxy, TEST_ID);
                expect(result).toContain('SOCKS5 10.0.0.4:1081');
            });
        });

        it('TC1 (execution): connected — new Function синтаксис не бросает; тест-URL → proxyString(testProxy)', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['custom.com'])],
                migrationCompleted: true,
            });
            // Устанавливаем connected state (cachedPacScript !== null)
            (ProxyManager as any).cachedPacScript = '__connected__';

            const pac = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            // Syntax check: new Function не должен бросить
            let FindProxyForURL: (url: string, host: string) => string;
            expect(() => {
                const execPac = new Function(pac + '; return FindProxyForURL;');
                FindProxyForURL = execPac();
            }).not.toThrow();

            // Execution: тест-URL → proxyString(testProxy) = "PROXY 1.2.3.4:8080"
            const testUrl = `http://example.com/?_pulse_check=${TEST_ID}`;
            expect(FindProxyForURL!(testUrl, 'example.com')).toBe('PROXY 1.2.3.4:8080');
        });

        it('TC2 (execution): disconnected — тест-URL → proxyString(testProxy); прочие URL → DIRECT', async () => {
            // cachedPacScript = null (disconnected) — уже установлен beforeEach

            const pac = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            const execPac = new Function(pac + '; return FindProxyForURL;');
            const FindProxyForURL = execPac() as (url: string, host: string) => string;

            // тест-URL → testProxy
            expect(FindProxyForURL(
                `http://example.com/?_pulse_check=${TEST_ID}`,
                'example.com'
            )).toBe('PROXY 1.2.3.4:8080');

            // прочие URL → DIRECT
            expect(FindProxyForURL('https://other.com/', 'other.com')).toBe('DIRECT');
        });

        it('TC3 (execution): connected — testRule не перехватывает штатный трафик domainProxyMap', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['youtube.com'])],
                migrationCompleted: true,
            });
            (ProxyManager as any).cachedPacScript = '__connected__';

            const pac = await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            const execPac = new Function(pac + '; return FindProxyForURL;');
            const FindProxyForURL = execPac() as (url: string, host: string) => string;

            // (a) тест-URL → testProxy ("PROXY 1.2.3.4:8080")
            expect(FindProxyForURL(
                `http://example.com/?_pulse_check=${TEST_ID}`,
                'example.com'
            )).toBe('PROXY 1.2.3.4:8080');

            // (b) youtube.com → штатный роутинг, НЕ testProxy
            const youtubeResult = FindProxyForURL('https://youtube.com/', 'youtube.com');
            expect(youtubeResult).not.toBe('PROXY 1.2.3.4:8080');
            expect(youtubeResult).toBe('PROXY 10.0.0.1:3128');
        });

        it('TC4: кэш не затронут — cachedPacScript и cachedConfigHash идентичны до/после вызова', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['custom.com'])],
                migrationCompleted: true,
            });
            const cachedPacBefore = '__snapshot_pac__';
            const cachedHashBefore = 'snap-hash-xyz';
            (ProxyManager as any).cachedPacScript = cachedPacBefore;
            (ProxyManager as any).cachedConfigHash = cachedHashBefore;

            await (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID);

            expect((ProxyManager as any).cachedPacScript).toBe(cachedPacBefore);
            expect((ProxyManager as any).cachedConfigHash).toBe(cachedHashBefore);
        });

        it('TC4b: Storage.get* throws → generateCheckPacScript reject; cachedPacScript не затронут', async () => {
            const cachedPacBefore = '__original_pac__';
            (ProxyManager as any).cachedPacScript = cachedPacBefore;

            // Симулируем сбой Storage при первом обращении к chrome.storage.local.get
            (chrome.storage.local.get as jest.Mock).mockImplementationOnce(() => {
                throw new Error('Storage failure');
            });

            await expect(
                (ProxyManager as any).generateCheckPacScript(TEST_PROXY, TEST_ID)
            ).rejects.toThrow();

            // cachedPacScript не затронут
            expect((ProxyManager as any).cachedPacScript).toBe(cachedPacBefore);
        });
    });

    describe('generateBatchCheckPacScript()', () => {
        beforeEach(() => {
            (ProxyManager as any).cachedPacScript = null;
        });

        const BATCH = [
            { proxy: createProxy('1.2.3.4', 8080, 'http'), testId: 'uuid-aaa' },
            { proxy: createProxy('5.6.7.8', 1080, 'socks5'), testId: 'uuid-bbb' },
            { proxy: createProxy('9.9.9.9', 3128, 'http'), testId: 'uuid-ccc' },
        ];

        it('TC 1: содержит по test rule на каждый прокси с его testId', async () => {
            const pac = await (ProxyManager as any).generateBatchCheckPacScript(BATCH);

            expect(pac).toContain('url.indexOf("_pulse_check=uuid-aaa") !== -1');
            expect(pac).toContain('url.indexOf("_pulse_check=uuid-bbb") !== -1');
            expect(pac).toContain('url.indexOf("_pulse_check=uuid-ccc") !== -1');
            expect(pac).toContain('PROXY 1.2.3.4:8080');
            expect(pac).toContain('SOCKS5 5.6.7.8:1080');
            expect(pac).toContain('PROXY 9.9.9.9:3128');
        });

        it('TC 2 (execution): каждый testId роутится через свой прокси, прочие URL → DIRECT', async () => {
            const pac = await (ProxyManager as any).generateBatchCheckPacScript(BATCH);

            const execPac = new Function(pac + '; return FindProxyForURL;');
            const FindProxyForURL = execPac() as (url: string, host: string) => string;

            expect(FindProxyForURL('http://example.com/?_pulse_check=uuid-aaa', 'example.com')).toBe('PROXY 1.2.3.4:8080');
            expect(FindProxyForURL('http://example.com/?_pulse_check=uuid-bbb', 'example.com')).toBe('SOCKS5 5.6.7.8:1080');
            expect(FindProxyForURL('http://example.com/?_pulse_check=uuid-ccc', 'example.com')).toBe('PROXY 9.9.9.9:3128');
            expect(FindProxyForURL('https://other.com/', 'other.com')).toBe('DIRECT');
        });

        it('TC 3: generateCheckPacScript эквивалентен батчу из одного прокси (DRY)', async () => {
            const single = await (ProxyManager as any).generateCheckPacScript(BATCH[0].proxy, BATCH[0].testId);
            const batchOfOne = await (ProxyManager as any).generateBatchCheckPacScript([BATCH[0]]);

            expect(single).toBe(batchOfOne);
        });

        it('TC 4 (execution): connected — test rules не перехватывают штатный роутинг', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['youtube.com'])],
                migrationCompleted: true,
            });
            (ProxyManager as any).cachedPacScript = '__connected__';

            const pac = await (ProxyManager as any).generateBatchCheckPacScript(BATCH);

            const execPac = new Function(pac + '; return FindProxyForURL;');
            const FindProxyForURL = execPac() as (url: string, host: string) => string;

            expect(FindProxyForURL('http://example.com/?_pulse_check=uuid-bbb', 'example.com')).toBe('SOCKS5 5.6.7.8:1080');
            expect(FindProxyForURL('https://youtube.com/', 'youtube.com')).toBe('PROXY 10.0.0.1:3128');
        });
    });

    describe('validateProxyHost()', () => {
        let validateProxyHost: (host: string) => boolean;

        beforeEach(async () => {
            const module = await import('../../src/background/proxy-manager');
            validateProxyHost = module.validateProxyHost;
        });

        it('should accept valid IPv4 address', () => {
            expect(validateProxyHost('192.168.1.1')).toBe(true);
            expect(validateProxyHost('10.0.0.1')).toBe(true);
            expect(validateProxyHost('127.0.0.1')).toBe(true);
            expect(validateProxyHost('255.255.255.255')).toBe(true);
        });

        it('should accept valid hostname', () => {
            expect(validateProxyHost('proxy.example.com')).toBe(true);
            expect(validateProxyHost('my-proxy-server.internal.network')).toBe(true);
            expect(validateProxyHost('a.b.c.d.e.f')).toBe(true);
        });

        it('should accept hostname with hyphens', () => {
            expect(validateProxyHost('my-proxy.example.com')).toBe(true);
            expect(validateProxyHost('proxy-server-1.internal')).toBe(true);
        });

        it('should accept single character labels', () => {
            expect(validateProxyHost('a.b')).toBe(true);
            expect(validateProxyHost('a.b.c')).toBe(true);
        });

        it('should accept localhost', () => {
            expect(validateProxyHost('localhost')).toBe(true);
        });

        it('should reject empty string', () => {
            expect(validateProxyHost('')).toBe(false);
        });

        it('should reject null/undefined', () => {
            expect(validateProxyHost(null as unknown as string)).toBe(false);
            expect(validateProxyHost(undefined as unknown as string)).toBe(false);
        });

        it('should reject XSS injection payloads', () => {
            expect(validateProxyHost('<script>alert("XSS")</script>')).toBe(false);
            expect(validateProxyHost('";alert(1);//')).toBe(false);
            expect(validateProxyHost('proxy.com/<script>')).toBe(false);
            expect(validateProxyHost('proxy.com" onerror="alert(1)')).toBe(false);
        });

        it('should reject hostnames with special characters', () => {
            expect(validateProxyHost('proxy<script>.com')).toBe(false);
            expect(validateProxyHost('proxy".com')).toBe(false);
            expect(validateProxyHost('proxy\'.com')).toBe(false);
            expect(validateProxyHost('proxy .com')).toBe(false);
            expect(validateProxyHost('proxy@com')).toBe(false);
        });

        it('should reject hostname starting/ending with hyphen', () => {
            expect(validateProxyHost('-proxy.com')).toBe(false);
            expect(validateProxyHost('proxy-.com')).toBe(false);
        });

        it('should reject hostname with consecutive dots', () => {
            expect(validateProxyHost('proxy..com')).toBe(false);
            expect(validateProxyHost('.proxy.com')).toBe(false);
            expect(validateProxyHost('proxy.com.')).toBe(false);
        });

        it('should reject hostname longer than 253 characters', () => {
            const longHostname = 'a'.repeat(254) + '.com';
            expect(validateProxyHost(longHostname)).toBe(false);
        });

        it('should accept hostname at max length (253 chars)', () => {
            // Max domain length is 253 chars
            // Each label max 63 chars, so use 4 labels of 63 chars + 3 dots + 3 TLD = 253
            // 63 + 1 + 63 + 1 + 63 + 1 + 63 + 1 + 3 = 259 (too long)
            // Use: 63 + 1 + 63 + 1 + 63 + 1 + 3 = 195 (valid)
            const label63 = 'a'.repeat(63);
            const maxHostname = `${label63}.${label63}.${label63}.com`;
            expect(maxHostname.length).toBeLessThanOrEqual(253);
            expect(validateProxyHost(maxHostname)).toBe(true);
        });

        it('should reject IPv6 in invalid format', () => {
            expect(validateProxyHost('::1')).toBe(false);
            expect(validateProxyHost('2001:db8::1')).toBe(false);
        });

        it('should accept IPv6 in brackets', () => {
            expect(validateProxyHost('[::1]')).toBe(true);
            expect(validateProxyHost('[2001:db8::1]')).toBe(true);
            expect(validateProxyHost('[fe80::1]')).toBe(true);
            expect(validateProxyHost('[::ffff:192.168.1.1]')).toBe(true);
        });
    });

    describe('validateProxyPort()', () => {
        let validateProxyPort: (port: number) => boolean;

        beforeEach(async () => {
            const module = await import('../../src/background/proxy-manager');
            validateProxyPort = module.validateProxyPort;
        });

        it('should accept valid port in range 1-65535', () => {
            expect(validateProxyPort(1)).toBe(true);
            expect(validateProxyPort(80)).toBe(true);
            expect(validateProxyPort(443)).toBe(true);
            expect(validateProxyPort(8080)).toBe(true);
            expect(validateProxyPort(3128)).toBe(true);
            expect(validateProxyPort(65535)).toBe(true);
        });

        it('should accept boundary values', () => {
            expect(validateProxyPort(1)).toBe(true);
            expect(validateProxyPort(65535)).toBe(true);
        });

        it('should reject port 0', () => {
            expect(validateProxyPort(0)).toBe(false);
        });

        it('should reject port > 65535', () => {
            expect(validateProxyPort(65536)).toBe(false);
            expect(validateProxyPort(99999)).toBe(false);
            expect(validateProxyPort(100000)).toBe(false);
        });

        it('should reject negative port', () => {
            expect(validateProxyPort(-1)).toBe(false);
        });

        it('should reject NaN/Infinity', () => {
            expect(validateProxyPort(NaN)).toBe(false);
            expect(validateProxyPort(Infinity)).toBe(false);
        });

        it('should reject non-integer port', () => {
            expect(validateProxyPort(8080.5)).toBe(false);
            expect(validateProxyPort(3128.1)).toBe(false);
        });
    });

    describe('PAC script generation with invalid host/port', () => {
        it('should throw error when proxy has invalid host', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('<script>alert("XSS")</script>', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await expect(ProxyManager.enable()).rejects.toThrow('Invalid proxy host');
        });

        it('should throw error when proxy has invalid port', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('proxy.example.com', 0)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await expect(ProxyManager.enable()).rejects.toThrow('Invalid proxy port');
        });

        it('should throw error when proxy has port > 65535', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('proxy.example.com', 70000)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await expect(ProxyManager.enable()).rejects.toThrow('Invalid proxy port');
        });
    });

    describe('PAC caching', () => {
        let computeConfigHash: (presets: any[], proxies: any[], proxyByDefault: boolean) => string;

        beforeEach(async () => {
            mockHelpers.resetAllMocks();
            jest.resetModules();
            jest.useFakeTimers();
            
            const proxyManagerModule = await import('../../src/background/proxy-manager');
            ProxyManager = proxyManagerModule.ProxyManager;
            
            const service = (ProxyManager as any);
            service.cachedPacScript = null;
            service.cachedConfigHash = null;
            
            computeConfigHash = (presets: any[], proxies: any[], proxyByDefault: boolean) => {
                const config = JSON.stringify({ presets, proxies, proxyByDefault });
                let hash = 5381;
                for (let i = 0; i < config.length; i++) {
                    hash = ((hash << 5) + hash) + config.charCodeAt(i);
                }
                return (hash >>> 0).toString(36);
            };
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it('should generate PAC script on first enable (cache miss)', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;

            expect(pacScript).toContain('test.com');
            expect(pacScript).toContain('PROXY 127.0.0.1:8080');
        });

        it('should use cached PAC script on second enable with same config (cache hit)', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();
            (chrome.proxy.settings.set as jest.Mock).mockClear();

            await ProxyManager.enable();

            expect(chrome.proxy.settings.set).toHaveBeenCalledTimes(1);
            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;
            expect(pacScript).toContain('test.com');
        });

        it('should regenerate PAC when presets change (cache invalidation)', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();
            (chrome.proxy.settings.set as jest.Mock).mockClear();

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com', 'newdomain.com'])],
            });

            await ProxyManager.enable();

            expect(chrome.proxy.settings.set).toHaveBeenCalledTimes(1);
            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;
            expect(pacScript).toContain('newdomain.com');
        });

        it('should regenerate PAC when proxies change (cache invalidation)', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();
            (chrome.proxy.settings.set as jest.Mock).mockClear();

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('192.168.1.1', 3128)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
            });

            await ProxyManager.enable();

            expect(chrome.proxy.settings.set).toHaveBeenCalledTimes(1);
            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;
            expect(pacScript).toContain('192.168.1.1:3128');
        });

        it('should regenerate PAC when proxyByDefault changes (cache invalidation)', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
                proxyByDefault: false,
            });

            await ProxyManager.enable();
            (chrome.proxy.settings.set as jest.Mock).mockClear();

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('127.0.0.1', 8080)],
                migrationCompleted: true,
                presets: [createPreset(['test.com'])],
                proxyByDefault: true,
            });

            await ProxyManager.enable();

            expect(chrome.proxy.settings.set).toHaveBeenCalledTimes(1);
        });

        it('should compute consistent hash for same config', () => {
            const presets = [{ id: '1', domains: ['test.com'] }];
            const proxies = [{ id: '1', host: '127.0.0.1', port: 8080 }];
            
            const hash1 = computeConfigHash(presets, proxies, false);
            const hash2 = computeConfigHash(presets, proxies, false);
            
            expect(hash1).toBe(hash2);
        });

        it('should compute different hash for different config', () => {
            const presets1 = [{ id: '1', domains: ['test.com'] }];
            const presets2 = [{ id: '1', domains: ['new.com'] }];
            const proxies = [{ id: '1', host: '127.0.0.1', port: 8080 }];

            const hash1 = computeConfigHash(presets1, proxies, false);
            const hash2 = computeConfigHash(presets2, proxies, false);

            expect(hash1).not.toBe(hash2);
        });

        it('pool signature change changes config hash and rebuilds PAC', async () => {
            const proxies1 = [
                { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' },
                { protocol: 'socks5', ip: '2.3.4.5', port: 1080, score: 4, connectionType: 'residential', country: 'US' },
            ];
            const checkResults1: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies1.forEach(p => {
                checkResults1[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: proxies1,
                },
                publicProxyCheckResults: checkResults1,
            });

            await ProxyManager.enable();
            (chrome.proxy.settings.set as jest.Mock).mockClear();

            const proxies2 = [
                { protocol: 'socks5', ip: '3.4.5.6', port: 1080, score: 6, connectionType: 'residential', country: 'US' },
                { protocol: 'socks5', ip: '2.3.4.5', port: 1080, score: 4, connectionType: 'residential', country: 'US' },
            ];
            const checkResults2: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies2.forEach(p => {
                checkResults2[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                proxyByDefault: false,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: proxies2,
                },
                publicProxyCheckResults: checkResults2,
            });

            await ProxyManager.enable();

            expect(chrome.proxy.settings.set).toHaveBeenCalledTimes(1);
        });

        it('same pool members in another catalog order keep config hash', async () => {
            const proxies = [
                { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' },
                { protocol: 'socks5', ip: '2.3.4.5', port: 1080, score: 4, connectionType: 'residential', country: 'US' },
                { protocol: 'socks5', ip: '3.4.5.6', port: 1080, score: 6, connectionType: 'residential', country: 'US' },
            ];
            const checkResults: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies.forEach(p => {
                checkResults[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies,
                },
                publicProxyCheckResults: checkResults,
            });

            await ProxyManager.enable();
            const setCall1 = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac1 = setCall1[0].value.pacScript.data;
            (chrome.proxy.settings.set as jest.Mock).mockClear();

            const reorderedProxies = [proxies[2], proxies[0], proxies[1]];

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: reorderedProxies,
                },
                publicProxyCheckResults: checkResults,
            });

            await ProxyManager.enable();

            if ((chrome.proxy.settings.set as jest.Mock).mock.calls.length > 0) {
                const setCall2 = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
                const pac2 = setCall2[0].value.pacScript.data;
                expect(pac1).toBe(pac2);
            } else {
                expect((chrome.proxy.settings.set as jest.Mock).mock.calls.length).toBe(0);
            }
        });
    });

    describe('pool PAC by preset site', () => {
        const catalog = [
            { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' },
            { protocol: 'socks5', ip: '2.3.4.5', port: 1080, score: 4, connectionType: 'residential', country: 'US' },
        ];
        const poolPreset = (domain: string, id = domain) => ({
            ...createPreset([domain], true, false, id),
            publicPool: { protocols: ['socks5' as const] },
        });
        const dead = () => ({ status: 'dead', checkedAt: Date.now(), step: 2 });
        const chainFor = async (domain = 'pool.example.com') => {
            const pac = await (ProxyManager as any).generatePacScript();
            const findProxyForURL = new Function(`${pac}; return FindProxyForURL;`)();
            return findProxyForURL(`https://${domain}/`, domain) as string;
        };

        beforeEach(() => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxyByDefault: false,
                proxies: [],
                presets: [poolPreset('pool.example.com'), poolPreset('other.example.com')],
                publicProxyCatalog: { fetchedAt: Date.now(), proxies: catalog },
                publicProxyCheckResults: {},
            });
        });

        it('excludes a saved dead proxy only from its own preset site chain', async () => {
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults:preset:pool.example.com': { 'socks5://1.2.3.4:1080': dead() },
            });
            expect(await chainFor()).toBe('SOCKS5 2.3.4.5:1080');
            expect(await chainFor('other.example.com')).toContain('SOCKS5 1.2.3.4:1080');
        });

        it('excludes step-one dead proxies even with an empty preset bucket', async () => {
            mockHelpers.setLocalStorageData({
                publicProxyCheckResults: { 'socks5://1.2.3.4:1080': { status: 'dead', checkedAt: Date.now() } },
            });
            expect(await chainFor()).toBe('SOCKS5 2.3.4.5:1080');
        });

        it('keeps proxies without results for an inconclusive site check', async () => {
            const chain = await chainFor();
            expect(chain).toContain('SOCKS5 1.2.3.4:1080');
            expect(chain).toContain('SOCKS5 2.3.4.5:1080');
        });

        it('preserves the last step-one candidate without reviving a step-one dead proxy', async () => {
            mockHelpers.setLocalStorageData({
                publicProxyCheckResults: { 'socks5://1.2.3.4:1080': { status: 'dead', checkedAt: Date.now() } },
                'publicProxyCheckResults:preset:pool.example.com': { 'socks5://2.3.4.5:1080': dead() },
            });
            expect(await chainFor()).toBe('SOCKS5 2.3.4.5:1080');
        });

        it('keeps a deterministic last member if all two site results are dead', async () => {
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults:preset:pool.example.com': {
                    'socks5://1.2.3.4:1080': dead(),
                    'socks5://2.3.4.5:1080': dead(),
                },
            });
            expect(await chainFor()).toBe('SOCKS5 1.2.3.4:1080');
        });

        it('ignores expired step-two dead results', async () => {
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults:preset:pool.example.com': {
                    'socks5://1.2.3.4:1080': { ...dead(), checkedAt: Date.now() - 16 * 60 * 1000 },
                },
            });
            expect(await chainFor()).toContain('SOCKS5 1.2.3.4:1080');
        });

        it('rebuilds cached PAC and route members when a preset bucket changes', async () => {
            await ProxyManager.enable();
            expect(ProxyManager.getRouteForUrl('https://pool.example.com/')?.poolSize).toBe(2);
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults:preset:pool.example.com': { 'socks5://1.2.3.4:1080': dead() },
            });
            await ProxyManager.enable();
            const calls = (chrome.proxy.settings.set as jest.Mock).mock.calls;
            const pac = calls[calls.length - 1][0].value.pacScript.data;
            const findProxyForURL = new Function(`${pac}; return FindProxyForURL;`)();
            expect(findProxyForURL('https://pool.example.com/', 'pool.example.com')).toBe('SOCKS5 2.3.4.5:1080');
            expect(ProxyManager.getRouteForUrl('https://pool.example.com/')?.poolMembers?.map(m => m.key))
                .toEqual(['socks5://2.3.4.5:1080']);
        });
    });

    describe('restoreAfterCheck()', () => {
        const PAC_CONTENT = 'function FindProxyForURL(url, host) { return "PROXY test.host:8080"; }';

        beforeEach(() => {
            (ProxyManager as any).cachedPacScript = null;
        });

        it('TC 1: wasConnected === true — вызывает applyPacScript(cachedPacScript)', async () => {
            // Arrange: устанавливаем кешированный PAC-скрипт
            (ProxyManager as any).cachedPacScript = PAC_CONTENT;
            (chrome.proxy.settings.set as jest.Mock).mockClear();
            (chrome.proxy.settings.clear as jest.Mock).mockClear();

            // Act
            await (ProxyManager as any).restoreAfterCheck(true);

            // Assert: applyPacScript был вызван с cachedPacScript
            expect(chrome.proxy.settings.set).toHaveBeenCalledWith(
                expect.objectContaining({
                    value: expect.objectContaining({
                        pacScript: expect.objectContaining({ data: PAC_CONTENT }),
                    }),
                }),
                expect.any(Function)
            );
            // disable() НЕ вызывался
            expect(chrome.proxy.settings.clear).not.toHaveBeenCalled();
        });

        it('TC 2: wasConnected === false — вызывает disable()', async () => {
            // Arrange
            (chrome.proxy.settings.set as jest.Mock).mockClear();
            (chrome.proxy.settings.clear as jest.Mock).mockClear();

            // Act
            await (ProxyManager as any).restoreAfterCheck(false);

            // Assert: disable() был вызван
            expect(chrome.proxy.settings.clear).toHaveBeenCalledWith(
                { scope: 'regular' },
                expect.any(Function)
            );
            // applyPacScript НЕ вызывался
            expect(chrome.proxy.settings.set).not.toHaveBeenCalled();
        });

        it('TC 3: wasConnected === true при пустом кеше — регенерирует реальный PAC, а не оставляет DIRECT', async () => {
            // Регрессия на утечку IP: правка presets/proxies обнуляет cachedPacScript
            // прямо во время проверки прокси. Раньше restoreAfterCheck(true) при
            // cachedPacScript === null молча ничего не восстанавливал, и в браузере
            // оставался check-PAC "return DIRECT" при статусе CONNECTED.
            mockHelpers.setLocalStorageData({
                targetState: 'connected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('real.proxy', 8080, 'http', true)],
            });
            await ProxyManager.init();

            // Кеш инвалидирован (как после storage-change во время проверки)
            (ProxyManager as any).cachedPacScript = null;
            (ProxyManager as any).cachedConfigHash = null;
            (chrome.proxy.settings.set as jest.Mock).mockClear();
            (chrome.proxy.settings.clear as jest.Mock).mockClear();

            // Act
            await (ProxyManager as any).restoreAfterCheck(true);

            // Assert: применён реальный PAC с боевым прокси, НЕ "return DIRECT"
            expect(chrome.proxy.settings.set).toHaveBeenCalled();
            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pacScript = setCall[0].value.pacScript.data;
            expect(pacScript).toContain('real.proxy:8080');
            // disable() НЕ вызывался — соединение восстановлено, а не разорвано
            expect(chrome.proxy.settings.clear).not.toHaveBeenCalled();
        });
    });

    describe('addTemporaryCredentials() / removeTemporaryCredentials()', () => {
        it('TC 1: credentials добавляются в отдельный temporaryCredentials map', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [],
            });
            await ProxyManager.init();

            (ProxyManager as any).addTemporaryCredentials('proxy.host', 8080, 'user', 'pass');

            const temporaryCredentials = (ProxyManager as any).temporaryCredentials as Map<string, { username: string; password: string }>;
            expect(temporaryCredentials.get('proxy.host:8080')).toEqual({ username: 'user', password: 'pass' });
        });

        it('TC 2: credentials удаляются из temporaryCredentials map', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [],
            });
            await ProxyManager.init();

            (ProxyManager as any).addTemporaryCredentials('proxy.host', 8080, 'user', 'pass');
            (ProxyManager as any).removeTemporaryCredentials('proxy.host', 8080);

            const temporaryCredentials = (ProxyManager as any).temporaryCredentials as Map<string, { username: string; password: string }>;
            expect(temporaryCredentials.has('proxy.host:8080')).toBe(false);
        });

        it('TC 3: addTemporaryCredentials не затрагивает основной credentials map', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('main.host', 1080, 'http', true, 'main_user', 'main_pass')],
            });
            await ProxyManager.init();

            (ProxyManager as any).addTemporaryCredentials('temp.host', 9090, 'tmp', 'pwd');

            const credentials = (ProxyManager as any).credentials as Map<string, { username: string; password: string }>;
            expect(credentials.get('main.host:1080')).toEqual({ username: 'main_user', password: 'main_pass' });
        });

        it('TC 4: при совпадении host:port — temporary не перезаписывает основной map и наоборот', async () => {
            mockHelpers.setLocalStorageData({
                targetState: 'disconnected',
                migrationCompleted: true,
                presets: [],
                proxies: [createProxy('shared.host', 3128, 'http', true, 'main_user', 'main_pass')],
            });
            await ProxyManager.init();

            (ProxyManager as any).addTemporaryCredentials('shared.host', 3128, 'temp_user', 'temp_pass');

            const credentials = (ProxyManager as any).credentials as Map<string, { username: string; password: string }>;
            const temporaryCredentials = (ProxyManager as any).temporaryCredentials as Map<string, { username: string; password: string }>;
            expect(credentials.get('shared.host:3128')).toEqual({ username: 'main_user', password: 'main_pass' });
            expect(temporaryCredentials.get('shared.host:3128')).toEqual({ username: 'temp_user', password: 'temp_pass' });
        });
    });

    describe('PAC pool routing', () => {
        it('fnv1a("") returns FNV offset basis 0x811c9dc5', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { fnv1a };');
            const { fnv1a } = execPac() as { fnv1a: (s: string) => number };

            expect(fnv1a('')).toBe(0x811c9dc5);
        });

        it('fnv1a("foobar") returns reference value 0xbf9cf968', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { fnv1a };');
            const { fnv1a } = execPac() as { fnv1a: (s: string) => number };

            expect(fnv1a('foobar')).toBe(0xbf9cf968);
        });

        it('poolKey strips leading *. so *.example.com and example.com share a key', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { poolKey };');
            const { poolKey } = execPac() as { poolKey: (domain: string) => string };

            expect(poolKey('*.example.com')).toBe('example.com');
            expect(poolKey('example.com')).toBe('example.com');
        });

        it('returns a chain of 3 pool members joined by "; " for a 10-member pool', async () => {
            const proxies = Array.from({ length: 10 }, (_, i) => ({
                protocol: 'socks5' as const,
                ip: `${1 + i}.${2 + i}.${3 + i}.${4 + i}`,
                port: 1080 + i,
                score: 5 - (i % 3),
                connectionType: 'residential' as const,
                country: 'US'
            }));

            const checkResults: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies.forEach(p => {
                checkResults[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies,
                },
                publicProxyCheckResults: checkResults,
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const result = FindProxyForURL('http://pool.example.com/', 'pool.example.com');
            const parts = result.split('; ');
            expect(parts.length).toBe(3);
            parts.forEach(part => {
                expect(part).toMatch(/^SOCKS5 \d+\.\d+\.\d+\.\d+:\d+$/);
            });
        });

        it('returns the identical chain on repeated calls for the same host', async () => {
            const proxies = Array.from({ length: 10 }, (_, i) => ({
                protocol: 'socks5' as const,
                ip: `${1 + i}.${2 + i}.${3 + i}.${4 + i}`,
                port: 1080 + i,
                score: 5 - (i % 3),
                connectionType: 'residential' as const,
                country: 'US'
            }));

            const checkResults: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies.forEach(p => {
                checkResults[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies,
                },
                publicProxyCheckResults: checkResults,
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const result1 = FindProxyForURL('http://pool.example.com/', 'pool.example.com');
            const result2 = FindProxyForURL('http://pool.example.com/', 'pool.example.com');

            expect(result1).toBe(result2);
        });

        it('gives www.example.com and cdn.example.com the same chain for rule *.example.com', async () => {
            const proxies = Array.from({ length: 10 }, (_, i) => ({
                protocol: 'socks5' as const,
                ip: `${1 + i}.${2 + i}.${3 + i}.${4 + i}`,
                port: 1080 + i,
                score: 5 - (i % 3),
                connectionType: 'residential' as const,
                country: 'US'
            }));

            const checkResults: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies.forEach(p => {
                checkResults[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['*.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies,
                },
                publicProxyCheckResults: checkResults,
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const result1 = FindProxyForURL('http://www.example.com/', 'www.example.com');
            const result2 = FindProxyForURL('http://cdn.example.com/', 'cdn.example.com');

            expect(result1).toBe(result2);
        });

        it('gives at least 2 distinct chains across 10 domains', async () => {
            const proxies = Array.from({ length: 10 }, (_, i) => ({
                protocol: 'socks5' as const,
                ip: `${1 + i}.${2 + i}.${3 + i}.${4 + i}`,
                port: 1080 + i,
                score: 5 - (i % 3),
                connectionType: 'residential' as const,
                country: 'US'
            }));

            const checkResults: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies.forEach(p => {
                checkResults[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            const domains = Array.from({ length: 10 }, (_, i) => `d${i}.example.com`);

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(domains, true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies,
                },
                publicProxyCheckResults: checkResults,
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const chains = domains.map(d => FindProxyForURL(`http://${d}/`, d));
            const distinctChains = new Set(chains);

            expect(distinctChains.size).toBeGreaterThanOrEqual(2);
        });

        it('removing a member changes only chains where it was in top-3', async () => {
            const proxies = Array.from({ length: 10 }, (_, i) => ({
                protocol: 'socks5' as const,
                ip: `${1 + i}.${2 + i}.${3 + i}.${4 + i}`,
                port: 1080 + i,
                score: 5 - (i % 3),
                connectionType: 'residential' as const,
                country: 'US'
            }));

            const checkResults: Record<string, { status: 'alive' | 'dead'; checkedAt: number }> = {};
            proxies.forEach(p => {
                checkResults[`socks5://${p.ip}:${p.port}`] = { status: 'alive', checkedAt: Date.now() };
            });

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies,
                },
                publicProxyCheckResults: checkResults,
            });

            await ProxyManager.enable();

            const setCall1 = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac1 = setCall1[0].value.pacScript.data;

            const execPac1 = new Function(pac1 + '; return { FindProxyForURL };');
            const { FindProxyForURL: FindProxyForURL1 } = execPac1() as { FindProxyForURL: (url: string, host: string) => string };

            const result1Before = FindProxyForURL1('http://pool.example.com/', 'pool.example.com');

            (chrome.proxy.settings.set as jest.Mock).mockClear();

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: proxies.slice(1),
                },
                publicProxyCheckResults: Object.fromEntries(
                    Object.entries(checkResults).filter(([key]) => !key.includes('1.2.3.4'))
                ),
            });

            await ProxyManager.enable();

            const setCall2 = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac2 = setCall2[0].value.pacScript.data;

            const execPac2 = new Function(pac2 + '; return { FindProxyForURL };');
            const { FindProxyForURL: FindProxyForURL2 } = execPac2() as { FindProxyForURL: (url: string, host: string) => string };

            const result1After = FindProxyForURL2('http://pool.example.com/', 'pool.example.com');

            expect(result1Before).not.toBe(result1After);
        });

        it('returns PROXY 127.0.0.1:9 for an empty pool', async () => {
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [],
                },
                publicProxyCheckResults: {},
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const result = FindProxyForURL('http://pool.example.com/', 'pool.example.com');

            expect(result).toBe('PROXY 127.0.0.1:9');
        });

        it('test-rule of batch check is matched before pool rules', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['pool.example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const testProxy = { type: 'http', host: '127.0.0.1', port: 9999 };
            const testId = 'test-batch-rule-123';
            const testRulePac = await (ProxyManager as any).generateBatchCheckPacScript([
                { proxy: testProxy, testId },
            ]);

            const execPac = new Function(testRulePac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const testUrl = `http://example.com/?_pulse_check=${testId}`;
            const result = FindProxyForURL(testUrl, 'example.com');

            expect(result).toContain('127.0.0.1:9999');
        });

        it('ignore list domain returns DIRECT even when listed in a pool preset', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [
                    {
                        ...createPreset(['ignored.example.com'], true, true, 'ignore-preset'),
                        isDefault: true,
                    },
                    {
                        ...createPreset(['ignored.example.com', 'pool.example.com'], true, false, 'pool-preset'),
                        proxyId: null,
                        publicPool: { protocols: ['socks5' as const] },
                    },
                ],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            const execPac = new Function(pac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const result = FindProxyForURL('http://ignored.example.com/', 'ignored.example.com');

            expect(result).toBe('DIRECT');
        });

        it('IDN pool domain is written to domainPoolMap as punycode and PAC stays ASCII', async () => {
            const proxy1 = { protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' };
            const idnDomain = '日本.jp';
            const punycodeDomain = 'xn--wgv71a.jp';

            mockHelpers.setLocalStorageData({
                proxies: [createProxy('10.0.0.1', 3128)],
                migrationCompleted: true,
                presets: [{
                    ...createPreset([idnDomain], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [proxy1],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            expect(pac).toMatch(/^[\x00-\x7F]*$/);
            expect(pac).toContain(`"${punycodeDomain}"`);
            expect(pac).not.toContain(idnDomain);

            const execPac = new Function(pac + '; return { FindProxyForURL };');
            const { FindProxyForURL } = execPac() as { FindProxyForURL: (url: string, host: string) => string };

            const result = FindProxyForURL(`http://${punycodeDomain}/`, punycodeDomain);
            expect(result).toContain('SOCKS5 1.2.3.4:1080');
        });
    });

    describe('enable()', () => {
        it('connects without default proxy when a pool preset is active', async () => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [{ protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' }],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            expect(chrome.proxy.settings.set).toHaveBeenCalled();
            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'connected' },
                expect.any(Function)
            );
        });

        it('stays disconnected without default proxy and without pool preset', async () => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                presets: [createPreset(['example.com'], true, true)],
            });

            await ProxyManager.enable();

            expect(chrome.storage.local.set).toHaveBeenCalledWith(
                { currentState: 'disconnected' },
                expect.any(Function)
            );
            expect(chrome.proxy.settings.set).not.toHaveBeenCalled();
        });

        it('uses DIRECT fallback and skips DEFAULT_DOMAINS without default proxy', async () => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                presets: [{
                    ...createPreset(['example.com'], true, false, 'pool-preset'),
                    proxyId: null,
                    publicPool: { protocols: ['socks5' as const] },
                }],
                publicProxyCatalog: {
                    fetchedAt: Date.now(),
                    proxies: [{ protocol: 'socks5', ip: '1.2.3.4', port: 1080, score: 5, connectionType: 'residential', country: 'US' }],
                },
                publicProxyCheckResults: {
                    'socks5://1.2.3.4:1080': { status: 'alive', checkedAt: Date.now() },
                },
            });

            await ProxyManager.enable();

            const setCall = (chrome.proxy.settings.set as jest.Mock).mock.calls[0];
            const pac = setCall[0].value.pacScript.data;

            expect(pac).toContain('DIRECT');
            expect(pac).not.toContain('google.com');
        });

        it('enable() without options increments ga4_activation_count', async () => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['example.com'], true, true)],
                ga4_activation_count: 0,
            });

            await ProxyManager.enable();

            const calls = (chrome.storage.local.set as jest.Mock).mock.calls;
            const ga4CallFound = calls.some(call =>
                call[0]?.ga4_activation_count !== undefined && call[0].ga4_activation_count > 0
            );

            expect(ga4CallFound).toBe(true);
        });
    });

    describe('refreshIfConnected()', () => {
        it('refreshIfConnected (silent) does not write ga4_activation_count', async () => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['example.com'], true, true)],
                currentState: 'connected',
                ga4_activation_count: 0,
            });

            await ProxyManager.init();
            jest.advanceTimersByTime(100);

            const ga4CallsBefore = (chrome.storage.local.set as jest.Mock).mock.calls.filter(
                call => call[0]?.ga4_activation_count !== undefined
            ).length;

            await (ProxyManager as any).refreshIfConnected();

            const ga4CallsAfter = (chrome.storage.local.set as jest.Mock).mock.calls.filter(
                call => call[0]?.ga4_activation_count !== undefined
            ).length;

            expect(ga4CallsAfter).toBe(ga4CallsBefore);
        });

        it('refreshIfConnected (silent) does not send proxy_activated', async () => {
            const mockTrackEvent = jest.fn();
            jest.mock('../../src/shared/analytics', () => ({
                trackEvent: mockTrackEvent,
            }));

            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['example.com'], true, true)],
                currentState: 'connected',
            });

            await ProxyManager.init();
            jest.advanceTimersByTime(100);

            await (ProxyManager as any).refreshIfConnected();

            expect(mockTrackEvent).not.toHaveBeenCalledWith(
                'proxy_activated',
                expect.any(Object)
            );
        });

        it('refreshIfConnected is a no-op when not connected', async () => {
            mockHelpers.setLocalStorageData({
                migrationCompleted: true,
                proxies: [createProxy('10.0.0.1', 3128)],
                presets: [createPreset(['example.com'], true, true)],
                currentState: 'disconnected',
            });

            const setCallsBefore = (chrome.proxy.settings.set as jest.Mock).mock.calls.length;

            await (ProxyManager as any).refreshIfConnected();

            const setCallsAfter = (chrome.proxy.settings.set as jest.Mock).mock.calls.length;

            expect(setCallsAfter).toBe(setCallsBefore);
        });
    });
});
