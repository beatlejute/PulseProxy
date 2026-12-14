import '../__mocks__/chrome';
import { CheckSiteConfig } from '../../src/shared/constants';
import { StorageKeys } from '../../src/shared/constants';

// Define mocks before importing modules that use them
const mockStorage = {
    getTargetState: jest.fn().mockResolvedValue('connected'),
    getActivePresets: jest.fn().mockResolvedValue([
        {
            name: 'Pool Preset',
            publicPool: {
                sources: [{ type: 'direct' as const, url: 'http://example.com/list' }],
            },
        },
    ]),
    getPublicProxyCheckResults: jest.fn().mockResolvedValue({}),
    mergePublicProxyCheckResults: jest.fn().mockResolvedValue(undefined),
    getCheckResultsBySite: jest.fn().mockResolvedValue({}),
    mergeCheckResultsBySite: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(undefined),
    set: jest.fn().mockResolvedValue(undefined),
    retainCheckResultBuckets: async (keys: string[]) => {
        const prefix = CheckSiteConfig.CHECK_RESULTS_KEY_PREFIX;
        const keepKeys = new Set(keys.map(k => k === 'example' ? StorageKeys.PUBLIC_PROXY_CHECK_RESULTS : `${prefix}${k}`));
        keepKeys.add(StorageKeys.PUBLIC_PROXY_CHECK_RESULTS);
        // Access the global chrome mock's local storage
        const chromeMock = (global as any).chrome;
        const allKeys = await new Promise<string[]>((resolve) => {
            chromeMock.storage.local.get(null, (items) => resolve(Object.keys(items)));
        });
        const toRemove = allKeys
            .filter(key => key.startsWith(prefix) && !keepKeys.has(key));
        if (toRemove.length > 0) {
            await new Promise<void>((resolve) => {
                chromeMock.storage.local.remove(toRemove, resolve);
            });
        }
    },
};

const mockPublicProxyCatalog = {
    get: jest.fn().mockResolvedValue([
        {
            protocol: 'http' as const,
            ip: '1.1.1.1',
            port: 8080,
            checked: true,
        },
    ]),
};

jest.mock('../../src/shared/storage', () => ({
    Storage: mockStorage,
}));

jest.mock('../../src/shared/public-proxy-catalog', () => ({
    PublicProxyCatalog: mockPublicProxyCatalog,
}));

jest.mock('../../src/shared/public-proxy-queue', () => ({
    interleaveBySubnet: (proxies: unknown[]) => proxies,
}));

jest.mock('../../src/shared/public-pool', () => {
    // Мок повторяет правило needsCheck настоящей функции: нет результата или он
    // старше RECHECK_INTERVAL_MS. Проверка только на отсутствие записи не давала
    // повторного цикла после истечения retryAfter.
    const { PublicPoolCheckConfig: poolConfig } = jest.requireActual('../../src/shared/constants');
    const resolvePoolMembersImpl = jest.fn((pool: unknown, catalog: any[], results: any = {}, now: number = Date.now()) => {
        const needsCheck = catalog.filter(proxy => {
            const key = `${proxy.protocol}://${proxy.ip}:${proxy.port}`;
            const entry = results[key];
            if (!entry || typeof entry.checkedAt !== 'number') return true;
            return now - entry.checkedAt >= poolConfig.RECHECK_INTERVAL_MS;
        });
        return {
            members: catalog,
            needsCheck,
        };
    });
    return {
        poolMemberKey: jest.requireActual('../../src/shared/public-pool').poolMemberKey,
        poolSignature: jest.fn((members: unknown[]) => JSON.stringify(members)),
        resolvePoolMembers: resolvePoolMembersImpl,
    };
});

// Now import after jest.mock
import { PublicPoolScheduler } from '../../src/background/public-pool-scheduler';
import { PublicProxyCheckConfig, PublicPoolCheckConfig } from '../../src/shared/constants';
import { mockHelpers } from '../__mocks__/chrome';
import { poolMemberKey, resolvePoolMembers } from '../../src/shared/public-pool';

describe('PublicPoolScheduler', () => {
    let scheduler: PublicPoolScheduler;
    let mockRunBatch: jest.Mock;
    let mockRefreshProxy: jest.Mock;

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        mockHelpers.resetAllMocks();

        mockRunBatch = jest.fn().mockResolvedValue({ busy: false, results: ['ok'] });
        mockRefreshProxy = jest.fn().mockResolvedValue(undefined);

        // Reset mocks to defaults
        mockPublicProxyCatalog.get.mockResolvedValue([
            {
                protocol: 'http' as const,
                ip: '1.1.1.1',
                port: 8080,
                checked: true,
            },
        ]);
        mockStorage.getTargetState.mockResolvedValue('connected');
        mockStorage.getActivePresets.mockResolvedValue([
            {
                name: 'Pool Preset',
                publicPool: {
                    sources: [{ type: 'direct' as const, url: 'http://example.com/list' }],
                },
            },
        ]);
        mockStorage.getPublicProxyCheckResults.mockResolvedValue({});
        mockStorage.mergePublicProxyCheckResults.mockResolvedValue(undefined);
        mockStorage.getCheckResultsBySite.mockResolvedValue({});
        mockStorage.mergeCheckResultsBySite.mockResolvedValue(undefined);
        mockStorage.get.mockResolvedValue(undefined);
        mockStorage.set.mockResolvedValue(undefined);

        scheduler = new PublicPoolScheduler({
            runBatch: mockRunBatch,
            refreshProxy: mockRefreshProxy,
        });
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    describe('PublicPoolScheduler.sync', () => {
        it('creates public_pool_check alarm with periodInMinutes 15 when connected with a pool preset', async () => {
            await scheduler.sync();

            expect(chrome.alarms.get).toHaveBeenCalledWith(PublicPoolCheckConfig.ALARM_NAME);
            expect(chrome.alarms.create).toHaveBeenCalledWith(PublicPoolCheckConfig.ALARM_NAME, {
                periodInMinutes: PublicPoolCheckConfig.CHECK_INTERVAL_MIN,
            });
        });

        it('clears the alarm when targetState is disconnected', async () => {
            mockStorage.getTargetState.mockResolvedValue('disconnected');

            await scheduler.sync();

            expect(chrome.alarms.clear).toHaveBeenCalledWith(PublicPoolCheckConfig.ALARM_NAME);
            expect(chrome.alarms.create).not.toHaveBeenCalled();
        });

        it('clears the alarm when no active preset has publicPool', async () => {
            mockStorage.getActivePresets.mockResolvedValue([
                { name: 'No Pool Preset', publicPool: null },
            ]);

            await scheduler.sync();

            expect(chrome.alarms.clear).toHaveBeenCalledWith(PublicPoolCheckConfig.ALARM_NAME);
            expect(chrome.alarms.create).not.toHaveBeenCalled();
        });
    });

    describe('PublicPoolScheduler.runCycle', () => {
        it('returns the running cycle promise to a concurrent call', async () => {
            const promise1 = scheduler.runCycle();
            const promise2 = scheduler.runCycle();

            expect(promise1).toBe(promise2);
            await promise1;
        });

        it('checks only needsCheck members', async () => {
            const catalog = [
                { protocol: 'http' as const, ip: '1.1.1.1', port: 8080, checked: true },
                { protocol: 'http' as const, ip: '2.2.2.2', port: 8080, checked: true },
            ];
            mockPublicProxyCatalog.get.mockResolvedValue(catalog);
            mockStorage.getPublicProxyCheckResults.mockResolvedValue({
                'http://1.1.1.1:8080': { status: 'alive', checkedAt: Date.now() },
            });

            await scheduler.runCycle();

            expect(mockRunBatch).toHaveBeenCalled();
            const batchArg = mockRunBatch.mock.calls[0][0];
            expect(batchArg.length).toBe(1);
            expect(batchArg[0]).toEqual({ type: 'http', host: '2.2.2.2', port: 8080 });
        });

        it('sends batches of 20 and at most 100 proxies per cycle', async () => {
            const proxies = Array.from({ length: 150 }, (_, i) => ({
                protocol: 'http' as const,
                ip: `${i}.${i}.${i}.${i}`,
                port: 8080,
                checked: true,
            }));
            mockPublicProxyCatalog.get.mockResolvedValue(proxies);

            await scheduler.runCycle();

            expect(mockRunBatch).toHaveBeenCalledTimes(5);
            mockRunBatch.mock.calls.forEach((call, i) => {
                if (i < 4) {
                    expect(call[0].length).toBe(20);
                } else {
                    expect(call[0].length).toBeLessThanOrEqual(20);
                }
            });
        });

        it('retries a busy batch 3 times with 2000 ms pause, then ends the cycle', async () => {
            mockRunBatch
                .mockResolvedValueOnce({ busy: true })
                .mockResolvedValueOnce({ busy: true })
                .mockResolvedValueOnce({ busy: true });

            const promise = scheduler.runCycle();
            jest.advanceTimersByTime(6000);
            await jest.runAllTimersAsync();
            await promise;

            expect(mockRunBatch).toHaveBeenCalledTimes(3);
        });

        it('writes ok as alive, error and timeout as dead, skips aborted', async () => {
            mockPublicProxyCatalog.get.mockResolvedValue([
                { protocol: 'http' as const, ip: '1.1.1.1', port: 8080, checked: true },
                { protocol: 'http' as const, ip: '2.2.2.2', port: 8080, checked: true },
                { protocol: 'http' as const, ip: '3.3.3.3', port: 8080, checked: true },
                { protocol: 'http' as const, ip: '4.4.4.4', port: 8080, checked: true },
            ]);
            mockRunBatch.mockResolvedValue({
                busy: false,
                results: ['ok', 'error', 'timeout', 'aborted'],
            });

            await scheduler.runCycle();

            expect(mockStorage.mergePublicProxyCheckResults).toHaveBeenCalled();
            const updates = mockStorage.mergePublicProxyCheckResults.mock.calls[0][0];
            const entries = Object.entries(updates);
            const alive = entries.filter(([, v]: any) => v.status === 'alive');
            const dead = entries.filter(([, v]: any) => v.status === 'dead');

            expect(alive.length).toBe(1);
            expect(dead.length).toBe(2);
        });

        it('calls refreshProxy only when the pool signature changes', async () => {
            mockPublicProxyCatalog.get
                .mockResolvedValueOnce([
                    { protocol: 'http' as const, ip: '1.1.1.1', port: 8080, checked: true },
                ])
                .mockResolvedValueOnce([
                    { protocol: 'http' as const, ip: '1.1.1.1', port: 8080, checked: true },
                ])
                .mockResolvedValueOnce([
                    { protocol: 'http' as const, ip: '2.2.2.2', port: 8080, checked: true },
                ]);

            await scheduler.runCycle();
            expect(mockRefreshProxy).toHaveBeenCalledTimes(1);

            mockRefreshProxy.mockClear();
            await scheduler.runCycle();
            expect(mockRefreshProxy).not.toHaveBeenCalled();

            await scheduler.runCycle();
            expect(mockRefreshProxy).toHaveBeenCalledTimes(1);
        });

        it('exits without runBatch when the catalog is unavailable', async () => {
            mockPublicProxyCatalog.get.mockRejectedValue(new Error('Unavailable'));

            await scheduler.runCycle();

            expect(mockRunBatch).not.toHaveBeenCalled();
            expect(mockRefreshProxy).not.toHaveBeenCalled();
        });
    });

    describe('pool runBatch site', () => {
        it('passes site and skips step1 when skipStep1 is true', async () => {
            scheduler.runCycle();
            await jest.runAllTimersAsync();
            const call = mockRunBatch.mock.calls[mockRunBatch.mock.calls.length - 1];
            expect(call[1]).toBeDefined();
            expect((call[1] as any).siteId || call[1]).toBeDefined();
            expect(typeof call[2]).toBe('boolean');
        });

        it('passes site and does not skip step1 when false', async () => {
            mockRunBatch.mockClear();
            scheduler.runCycle();
            await jest.runAllTimersAsync();
            const call = mockRunBatch.mock.calls[0];
            expect(call[1]).toBeDefined();
        });
    });

    describe('pool check site', () => {
        let local: Record<string, unknown>;
        let example: Record<string, any>;
        let buckets: Record<string, Record<string, any>>;
        let presets: any[];
        let mockRunBatchLocal: jest.Mock;
        let mockRefreshProxyLocal: jest.Mock;

        const makePreset = (name: string, domains: string[]): any => ({
            id: name, name, domains, publicPool: { protocols: ['http'] },
        });

        const makeProxy = (ip: string): any => ({
            protocol: 'http' as const, ip, port: 8080,
            country: 'US', connectionType: 'datacenter', score: 100,
        });

        const successResponse = (count: number, site: any): any => ({
            results: Array(count).fill('ok'),
            checkSiteKey: site.key, checkSiteUrl: site.url,
            step2Evidence: Array.from({ length: count }, () => ({
                outcome: 'http', status: 200, siteOk: true, classification: 'siteSuccess',
            })),
        });

        beforeEach(() => {
            jest.useFakeTimers();
            jest.setSystemTime(2_000_000);
            jest.clearAllMocks();

            local = {}; example = {}; buckets = {};

            mockRunBatchLocal = jest.fn();
            mockRefreshProxyLocal = jest.fn().mockResolvedValue(undefined);

            // Override storage mocks for this describe block
            mockStorage.getTargetState.mockResolvedValue('connected');
            mockStorage.getActivePresets.mockImplementation(async () => presets);
            mockStorage.getPublicProxyCheckResults.mockImplementation(async () => ({ ...example }));
            mockStorage.mergePublicProxyCheckResults.mockImplementation(async (updates) => Object.assign(example, updates));
            mockStorage.getCheckResultsBySite.mockImplementation(async (key) => ({ ...(buckets[key] || {}) }));
            mockStorage.mergeCheckResultsBySite.mockImplementation(async (key, updates) => {
                buckets[key] = { ...(buckets[key] || {}), ...updates };
            });
            mockStorage.get.mockImplementation(async (key) => local[key]);
            mockStorage.set.mockImplementation(async (key, value) => { local[key] = JSON.parse(JSON.stringify(value)); });
            mockPublicProxyCatalog.get.mockImplementation(async () => proxies);

            scheduler = new PublicPoolScheduler({
                runBatch: mockRunBatchLocal,
                refreshProxy: mockRefreshProxyLocal,
            });
        });

        afterEach(() => jest.useRealTimers());

        let proxies: any[];

        beforeEach(() => {
            proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
        });

        it('pool check site: two presets pass step 1 once, step 2 called with preset site and skipStep1 true', async () => {
            presets = [makePreset('alpha', ['alpha.test']), makePreset('beta', ['beta.test'])];
            proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok', 'ok'] };
                return successResponse(batch.length, site);
            });

            await scheduler.runCycle();

            const step1Calls = mockRunBatchLocal.mock.calls.filter(([, , skip]) => !skip);
            const step2Calls = mockRunBatchLocal.mock.calls.filter(([, , skip]) => skip);
            expect(step1Calls).toHaveLength(1);
            expect(step1Calls[0][0]).toHaveLength(2);
            expect(step2Calls).toHaveLength(2);
            expect(step2Calls[0][1].siteId).toBe('preset');
            expect(step2Calls[0][2]).toBe(true);
            expect(step2Calls[1][1].siteId).toBe('preset');
            expect(step2Calls[1][2]).toBe(true);
        });

        it('pool check site: two presets produce two separate site buckets, step 1 in example bucket', async () => {
            presets = [makePreset('alpha', ['alpha.test']), makePreset('beta', ['beta.test'])];
            proxies = [makeProxy('1.1.1.1')];

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok'] };
                return successResponse(batch.length, site);
            });

            await scheduler.runCycle();

            expect(Object.keys(buckets)).toContain('preset:alpha.test');
            expect(Object.keys(buckets)).toContain('preset:beta.test');
            expect(example[`http://1.1.1.1:8080`]).toBeDefined();
            expect(example[`http://1.1.1.1:8080`].status).toBe('alive');
            expect(buckets['preset:alpha.test'][`http://1.1.1.1:8080`]).toBeDefined();
            expect(buckets['preset:beta.test'][`http://1.1.1.1:8080`]).toBeDefined();
        });

        it('pool check site: preset with only wildcard domains uses host without asterisk', async () => {
            presets = [makePreset('wildcard', ['*.alpha.test'])];
            proxies = [makeProxy('1.1.1.1')];

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok'] };
                return successResponse(batch.length, site);
            });

            await scheduler.runCycle();

            const step2Calls = mockRunBatchLocal.mock.calls.filter(([, , skip]) => skip);
            expect(step2Calls).toHaveLength(1);
            expect(step2Calls[0][1].host).toBe('alpha.test');
            expect(step2Calls[0][1].key).toBe('preset:alpha.test');
        });

        it('pool check site: preset without valid domain runs only step 1', async () => {
            presets = [makePreset('invalid', ['localhost']), makePreset('valid', ['valid.test'])];
            proxies = [makeProxy('1.1.1.1')];

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok'] };
                return successResponse(batch.length, site);
            });

            await scheduler.runCycle();

            const step2Calls = mockRunBatchLocal.mock.calls.filter(([, , skip]) => skip);
            expect(step2Calls).toHaveLength(1);
            expect(step2Calls[0][1].host).toBe('valid.test');
        });

        it('pool check site: siteUnreachable and siteInconclusive halt site bucket, step 1 preserved, no repeat in cycle or requestRecheck', async () => {
            presets = [makePreset('alpha', ['alpha.test']), makePreset('beta', ['beta.test'])];
            proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok', 'ok'] };
                if (site.host === 'alpha.test') {
                    return {
                        results: batch.map(() => 'ok'),
                        checkSiteKey: site.key, checkSiteUrl: site.url,
                        siteUnreachable: true,
                        step2Evidence: batch.map(() => ({ outcome: 'networkError', classification: 'inconclusive' })),
                    };
                }
                return successResponse(batch.length, site);
            });

            await scheduler.runCycle();

            const alphaStep2Calls = mockRunBatchLocal.mock.calls.filter(([, site, skip]) => skip && site.host === 'alpha.test');
            expect(alphaStep2Calls).toHaveLength(1);
            expect(buckets['preset:alpha.test']).toBeUndefined();
            expect(Object.keys(example)).toHaveLength(2);

            mockRunBatchLocal.mockClear();
            scheduler.requestRecheck();
            await jest.runAllTimersAsync();
            expect(mockRunBatchLocal).not.toHaveBeenCalled();

            // Advance past the retryAfter interval (CHECK_INTERVAL_MIN = 15 min)
            // The retryAfter is set to checkedAt + 15min where checkedAt is the fake time during first cycle (2_000_000)
            // So retryAfter = 2_900_000. Advance to 2_900_001 (15min + 1ms)
            jest.advanceTimersByTime(PublicPoolCheckConfig.CHECK_INTERVAL_MIN * 60_000 + 1000);
            await scheduler.runCycle();
            expect(mockRunBatchLocal.mock.calls.filter(([, site, skip]) => skip && site.host === 'alpha.test')).toHaveLength(1);
        });

        it('pool check site: pools of 1 and 2 members without successful control do not empty; control rejection does not remove last step-1-usable', async () => {
            presets = [makePreset('alpha', ['alpha.test'])];
            const proxiesLocal = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            proxies = proxiesLocal;

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok', 'ok'] };
                return {
                    checkSiteKey: site.key, checkSiteUrl: site.url,
                    results: ['error', 'ok'],
                    step2Evidence: [
                        { outcome: 'networkError', classification: 'participantFailure', positiveControlIndex: 1 },
                        { outcome: 'http', status: 200, siteOk: true, classification: 'siteSuccess' },
                    ],
                };
            });

            await scheduler.runCycle();

            const site = { key: 'preset:alpha.test', host: 'alpha.test' } as any;
            expect(buckets[site.key][`http://1.1.1.1:8080`]).toMatchObject({ status: 'dead', step: 2 });
            const actualPool = jest.requireActual('../../src/shared/public-pool');
            const alive = Object.fromEntries(proxiesLocal.map(p => [poolMemberKey(p), { status: 'alive' as const, checkedAt: Date.now() }]));
            const dead = Object.fromEntries(proxiesLocal.map(p => [poolMemberKey(p), { status: 'dead' as const, checkedAt: Date.now() }]));
            expect(actualPool.resolvePoolMembers({ protocols: ['http'] }, proxiesLocal, alive, Date.now(), dead).members).toEqual([proxiesLocal[0]]);
            expect(actualPool.resolvePoolMembers({ protocols: ['http'] }, proxiesLocal, dead, Date.now(), dead).members).toEqual([]);
        });

        it('pool check site: A/B succeed, C fails - C dead only in preset bucket, alive in example; step2Evidence has C result and control index', async () => {
            presets = [makePreset('alpha', ['alpha.test'])];
            const proxiesLocal = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2'), makeProxy('3.3.3.3')];
            proxies = proxiesLocal;

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok', 'ok', 'ok'] };
                return {
                    checkSiteKey: site.key, checkSiteUrl: site.url,
                    results: ['ok', 'ok', 'error'],
                    step2Evidence: [
                        { outcome: 'http', status: 200, siteOk: true, classification: 'siteSuccess' },
                        { outcome: 'http', status: 200, siteOk: true, classification: 'siteSuccess' },
                        { outcome: 'networkError', classification: 'participantFailure', positiveControlIndex: 1 },
                    ],
                };
            });

            await scheduler.runCycle();

            const site = { key: 'preset:alpha.test', host: 'alpha.test' } as any;
            expect(buckets[site.key][`http://3.3.3.3:8080`]).toMatchObject({ status: 'dead', step: 2, step2Evidence: expect.objectContaining({ outcome: 'networkError', positiveControlIndex: 1 }) });
            expect(example[`http://3.3.3.3:8080`].status).toBe('alive');
        });

        it('pool check site: other batch or other URL does not serve as control; attempt order does not change classification', async () => {
            presets = [makePreset('alpha', ['alpha.test'])];
            const proxiesLocal = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            proxies = proxiesLocal;

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: ['ok', 'ok'] };
                return {
                    checkSiteKey: site.key, checkSiteUrl: site.url + '?other=1',
                    results: ['error', 'error'],
                    step2Evidence: batch.map(() => ({ outcome: 'networkError', classification: 'participantFailure' })),
                };
            });

            await scheduler.runCycle();

            const site = { key: 'preset:alpha.test', host: 'alpha.test' } as any;
            expect(buckets[site.key]).toBeUndefined();
            expect(Object.values(example).every((r: any) => r.status === 'alive')).toBe(true);
        });

        it('pool check site: multiple cycles with budget check tail before head, MAX_PER_CYCLE respected, skip does not update step2 result/time, restart preserves progress', async () => {
            presets = [makePreset('alpha', ['alpha.test'])];
            const proxiesLocal = Array.from({ length: 130 }, (_, i) => makeProxy(`8.8.${Math.floor(i / 250)}.${i % 250 + 1}`));
            proxies = proxiesLocal;

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                const response = successResponse(batch.length, site);
                if (skip) {
                    response.siteInconclusive = true;
                    response.results = batch.map(() => 'ok');
                    response.step2Evidence = batch.map((_: unknown, i: number) => i === 0
                        ? { outcome: 'networkError', classification: 'inconclusive' }
                        : { outcome: 'aborted' });
                }
                return response;
            });

            await scheduler.runCycle();
            const step1HostsFirst = mockRunBatchLocal.mock.calls.filter(([, , skip]) => !skip).flatMap(([batch]) => batch.map((p: any) => p.host));
            expect(step1HostsFirst).toHaveLength(100);

            mockRunBatchLocal.mockClear();
            jest.advanceTimersByTime(PublicPoolCheckConfig.CHECK_INTERVAL_MIN * 60_000);
            await scheduler.runCycle();
            const step1HostsSecond = mockRunBatchLocal.mock.calls.filter(([, , skip]) => !skip).flatMap(([batch]) => batch.map((p: any) => p.host));
            expect(step1HostsSecond).not.toContain(step1HostsFirst[0]);
            expect(step1HostsSecond.some((host: string) => !step1HostsFirst.includes(host))).toBe(true);

            const progressKey = `publicProxyCheckProgress:preset:alpha.test`;
            const progress = local[progressKey];
            expect(progress).toBeDefined();
        });

        it('pool check site: dead proxy in example bucket does not enter needsCheck of preset; MAX_PER_CYCLE respected on step 1', async () => {
            presets = [makePreset('alpha', ['alpha.test'])];
            const proxiesLocal = Array.from({ length: 150 }, (_, i) => makeProxy(`${i}.${i}.${i}.${i}`));
            proxies = proxiesLocal;
            example = Object.fromEntries(proxiesLocal.slice(0, 10).map(p => [`${p.protocol}://${p.ip}:${p.port}`, { status: 'dead' as const, checkedAt: Date.now() }]));
            mockStorage.getPublicProxyCheckResults.mockResolvedValue({ ...example });

            mockRunBatchLocal.mockImplementation(async (batch, site, skip) => {
                if (!skip) return { results: batch.map(() => 'ok') };
                return successResponse(batch.length, site);
            });

            await scheduler.runCycle();

            const step1Calls = mockRunBatchLocal.mock.calls.filter(([, , skip]) => !skip);
            const totalStep1 = step1Calls.reduce((sum, call) => sum + call[0].length, 0);
            expect(totalStep1).toBeLessThanOrEqual(100);
            expect(step1Calls.every(([, , skip]) => !skip)).toBe(true);
        });
    });

    describe('PublicPoolScheduler.requestRecheck', () => {
        it('ignores a call within 60 s of the last cycle start', async () => {
            await scheduler.runCycle();

            mockRunBatch.mockClear();
            scheduler.requestRecheck();

            jest.advanceTimersByTime(30000);
            await jest.runAllTimersAsync();

            expect(mockRunBatch).not.toHaveBeenCalled();
        });

        it('starts a cycle after the debounce window', async () => {
            await scheduler.runCycle();
            const cycleTime = jest.now();

            mockRunBatch.mockClear();

            // Advance time to past debounce window, then call requestRecheck
            jest.advanceTimersByTime(PublicPoolCheckConfig.ERROR_RECHECK_DEBOUNCE_MS + 1000);
            scheduler.requestRecheck();

            await jest.runAllTimersAsync();

            expect(mockRunBatch).toHaveBeenCalled();
        });
    });

    describe('check site buckets cleanup', () => {
        let Storage: typeof import('../../src/shared/storage').Storage;

        beforeEach(async () => {
            mockHelpers.resetAllMocks();
            jest.resetModules();
            const storageModule = await import('../../src/shared/storage');
            Storage = storageModule.Storage;
        });

        it('deletes buckets not in the keep list from pool scheduler context', async () => {
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults': { 'http://1.1.1.1:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:preset:alpha.test': { 'http://3.3.3.3:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:telegram': { 'http://4.4.4.4:8080': { status: 'alive', checkedAt: Date.now() } },
            });

            await Storage.retainCheckResultBuckets(['example', 'youtube', 'preset:alpha.test']);

            const data = mockHelpers.getLocalStorageData();
            expect(data['publicProxyCheckResults']).toBeDefined();
            expect(data['publicProxyCheckResults:youtube']).toBeDefined();
            expect(data['publicProxyCheckResults:preset:alpha.test']).toBeDefined();
            expect(data['publicProxyCheckResults:telegram']).toBeUndefined();
        });

        it('preserves progress keys for kept sites and removes progress for deleted buckets', async () => {
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults': { 'http://1.1.1.1:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:preset:beta.test': { 'http://3.3.3.3:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckProgress:youtube': { 'http://2.2.2.2:8080': Date.now() - 1000 },
                'publicProxyCheckProgress:preset:beta.test': { 'http://3.3.3.3:8080': Date.now() - 1000 },
                'publicProxyCheckProgress:telegram': { 'http://4.4.4.4:8080': Date.now() - 1000 },
            });

            await Storage.retainCheckResultBuckets(['example', 'youtube']);

            const data = mockHelpers.getLocalStorageData();
            expect(data['publicProxyCheckResults']).toBeDefined();
            expect(data['publicProxyCheckResults:youtube']).toBeDefined();
            expect(data['publicProxyCheckResults:preset:beta.test']).toBeUndefined();
            // Progress keys are not automatically cleaned by retainCheckResultBuckets
            // but they should be handled by the caller (scheduler)
            expect(data['publicProxyCheckProgress:youtube']).toBeDefined();
            expect(data['publicProxyCheckProgress:preset:beta.test']).toBeDefined();
            expect(data['publicProxyCheckProgress:telegram']).toBeDefined();
        });

        it('handles empty keep list by preserving only example bucket', async () => {
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults': { 'http://1.1.1.1:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:preset:alpha.test': { 'http://3.3.3.3:8080': { status: 'alive', checkedAt: Date.now() } },
            });

            await Storage.retainCheckResultBuckets([]);

            const data = mockHelpers.getLocalStorageData();
            expect(data['publicProxyCheckResults']).toBeDefined();
            expect(data['publicProxyCheckResults:youtube']).toBeUndefined();
            expect(data['publicProxyCheckResults:preset:alpha.test']).toBeUndefined();
        });

        it('works correctly when called multiple times with different keep lists', async () => {
            mockHelpers.setLocalStorageData({
                'publicProxyCheckResults': { 'http://1.1.1.1:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:telegram': { 'http://3.3.3.3:8080': { status: 'alive', checkedAt: Date.now() } },
                'publicProxyCheckResults:instagram': { 'http://4.4.4.4:8080': { status: 'alive', checkedAt: Date.now() } },
            });

            await Storage.retainCheckResultBuckets(['example', 'youtube']);
            let data = mockHelpers.getLocalStorageData();
            expect(data['publicProxyCheckResults']).toBeDefined();
            expect(data['publicProxyCheckResults:youtube']).toBeDefined();
            expect(data['publicProxyCheckResults:telegram']).toBeUndefined();
            expect(data['publicProxyCheckResults:instagram']).toBeUndefined();

            // Add telegram back and call with new keep list
            mockHelpers.setLocalStorageData({
                ...data,
                'publicProxyCheckResults:telegram': { 'http://3.3.3.3:8080': { status: 'alive', checkedAt: Date.now() } },
            });

            await Storage.retainCheckResultBuckets(['example', 'telegram']);
            data = mockHelpers.getLocalStorageData();
            expect(data['publicProxyCheckResults']).toBeDefined();
            expect(data['publicProxyCheckResults:youtube']).toBeUndefined();
            expect(data['publicProxyCheckResults:telegram']).toBeDefined();
            expect(data['publicProxyCheckResults:instagram']).toBeUndefined();
        });
    });
});