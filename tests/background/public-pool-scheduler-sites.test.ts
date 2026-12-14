import '../__mocks__/chrome';
import { presetCheckSite, CheckSiteDescriptor } from '../../src/shared/check-site';
import { poolMemberKey, resolvePoolMembers } from '../../src/shared/public-pool';
import { PublicPoolCheckConfig } from '../../src/shared/constants';
import { CheckProxyBatchResponse, NormalizedPublicProxy, Preset, PublicProxyCheckResults } from '../../src/types';

const mockStorage = {
    getTargetState: jest.fn(), getActivePresets: jest.fn(),
    getPublicProxyCheckResults: jest.fn(), mergePublicProxyCheckResults: jest.fn(),
    getCheckResultsBySite: jest.fn(), mergeCheckResultsBySite: jest.fn(),
    get: jest.fn(), set: jest.fn(),
};
jest.mock('../../src/shared/storage', () => ({ Storage: mockStorage }));
const mockCatalog = { get: jest.fn() };
jest.mock('../../src/shared/public-proxy-catalog', () => ({ PublicProxyCatalog: mockCatalog }));
import { PublicPoolScheduler } from '../../src/background/public-pool-scheduler';

describe('PublicPoolScheduler preset sites', () => {
    let local: Record<string, unknown>;
    let example: PublicProxyCheckResults;
    let buckets: Record<string, PublicProxyCheckResults>;
    let proxies: NormalizedPublicProxy[];
    let presets: Preset[];
    let runBatch: jest.Mock;
    let refreshProxy: jest.Mock;
    const makeScheduler = () => new PublicPoolScheduler({ runBatch, refreshProxy });
    const preset = (host: string): Preset => ({
        id: host, name: host, domains: [host], publicPool: { protocols: ['http'] },
    } as Preset);
    const success = (count: number, site: CheckSiteDescriptor): CheckProxyBatchResponse => ({
        results: Array(count).fill('ok'), checkSiteKey: site.key, checkSiteUrl: site.url,
        step2Evidence: Array.from({ length: count }, () => ({
            outcome: 'http', status: 200, siteOk: true, classification: 'siteSuccess',
        })),
    });

    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(2_000_000);
        jest.clearAllMocks();
        local = {}; example = {}; buckets = {};
        proxies = Array.from({ length: 3 }, (_, i) => ({
            protocol: 'http', ip: `8.8.8.${i + 1}`, port: 8080,
            country: 'US', connectionType: 'datacenter', score: 100 - i,
        } as NormalizedPublicProxy));
        presets = [preset('alpha.test'), preset('beta.test')];
        mockStorage.getTargetState.mockResolvedValue('connected');
        mockStorage.getActivePresets.mockImplementation(async () => presets);
        mockCatalog.get.mockImplementation(async () => proxies);
        mockStorage.getPublicProxyCheckResults.mockImplementation(async () => ({ ...example }));
        mockStorage.mergePublicProxyCheckResults.mockImplementation(async updates => Object.assign(example, updates));
        mockStorage.getCheckResultsBySite.mockImplementation(async key => ({ ...buckets[key] }));
        mockStorage.mergeCheckResultsBySite.mockImplementation(async (key, updates) => {
            buckets[key] = { ...buckets[key], ...updates };
        });
        mockStorage.get.mockImplementation(async key => local[key]);
        mockStorage.set.mockImplementation(async (key, value) => { local[key] = JSON.parse(JSON.stringify(value)); });
        runBatch = jest.fn(async (batch, site) => success(batch.length, site));
        refreshProxy = jest.fn().mockResolvedValue(undefined);
    });
    afterEach(() => jest.useRealTimers());

    it('checks each proxy once on example, then sequentially on each preset site', async () => {
        runBatch.mockImplementation(async (batch, site, skip) => {
            if (!skip) return { results: ['ok', 'error', 'aborted'] };
            return success(batch.length, site);
        });
        await makeScheduler().runCycle();
        expect(runBatch.mock.calls.map(([, site, skip]) => [site.key, skip])).toEqual([
            ['example:example.com', false], ['preset:alpha.test', true], ['preset:beta.test', true],
        ]);
        expect(runBatch.mock.calls[1][0]).toEqual([{ type: 'http', host: proxies[0].ip, port: 8080 }]);
        expect(example[poolMemberKey(proxies[1])].status).toBe('dead');
        expect(example[poolMemberKey(proxies[2])]).toBeUndefined();
        expect(buckets['preset:alpha.test'][poolMemberKey(proxies[0])].status).toBe('alive');
        expect(buckets['preset:beta.test'][poolMemberKey(proxies[0])].status).toBe('alive');
    });

    it.each(['siteUnreachable', 'siteInconclusive'] as const)('halts %s until the periodic interval across worker restarts, retaining other sites', async flag => {
        proxies = Array.from({ length: 25 }, (_, i) => ({ ...proxies[0], ip: `8.8.8.${i + 1}` }));
        runBatch.mockImplementation(async (batch, site, skip) => {
            if (skip && site.host === 'alpha.test') return {
                results: batch.map(() => 'ok'), [flag]: true,
                checkSiteKey: site.key, checkSiteUrl: site.url,
                step2Evidence: batch.map(() => ({ outcome: 'networkError', classification: 'inconclusive' })),
            };
            return success(batch.length, site);
        });
        await makeScheduler().runCycle();
        expect(runBatch.mock.calls.filter(([, site]) => site.host === 'alpha.test')).toHaveLength(1);
        expect(buckets['preset:alpha.test']).toBeUndefined();
        expect(Object.keys(example)).toHaveLength(25);
        expect(Object.keys(buckets['preset:beta.test'])).toHaveLength(25);
        runBatch.mockClear();
        jest.advanceTimersByTime(61_000);
        await makeScheduler().runCycle();
        expect(runBatch.mock.calls.filter(([, site]) => site.host === 'alpha.test')).toHaveLength(0);
        jest.advanceTimersByTime(PublicPoolCheckConfig.CHECK_INTERVAL_MIN * 60_000);
        await makeScheduler().runCycle();
        expect(runBatch.mock.calls.filter(([, site]) => site.host === 'alpha.test')).toHaveLength(1);
    });

    it('persists attempted step-two progress and prioritizes a budget-skipped tail before the step-one limit', async () => {
        presets = [preset('alpha.test')];
        proxies = Array.from({ length: 130 }, (_, i) => ({ ...proxies[0], ip: `8.8.${Math.floor(i / 250)}.${i % 250 + 1}`, score: 100 }));
        runBatch.mockImplementation(async (batch, site, skip) => {
            const response = success(batch.length, site);
            if (skip) {
                response.siteInconclusive = true;
                response.results = batch.map(() => 'ok');
                response.step2Evidence = batch.map((_: unknown, i: number) => i === 0
                    ? { outcome: 'networkError', classification: 'inconclusive' }
                    : { outcome: 'aborted' });
            }
            return response;
        });
        await makeScheduler().runCycle();
        const attemptedHost = runBatch.mock.calls.find(([, , skip]) => skip)[0][0].host;
        const firstCycleHosts = runBatch.mock.calls.filter(([, , skip]) => !skip).flatMap(([batch]) => batch.map((p: any) => p.host));
        expect(firstCycleHosts).toHaveLength(100);
        runBatch.mockClear();
        jest.advanceTimersByTime(PublicPoolCheckConfig.CHECK_INTERVAL_MIN * 60_000);
        await makeScheduler().runCycle();
        const nextHosts = runBatch.mock.calls.filter(([, , skip]) => !skip).flatMap(([batch]) => batch.map((p: any) => p.host));
        expect(nextHosts).not.toContain(attemptedHost);
        expect(nextHosts.some((host: string) => !firstCycleHosts.includes(host))).toBe(true);
    });

    it('requires current matching positive-control evidence and protects the last usable member in a small pool', async () => {
        presets = [preset('alpha.test')];
        proxies = proxies.slice(0, 2);
        runBatch.mockImplementation(async (batch, site, skip) => !skip ? success(batch.length, site) : ({
            checkSiteKey: site.key, checkSiteUrl: site.url, results: ['error', 'ok'],
            step2Evidence: [
                { outcome: 'networkError', classification: 'participantFailure', positiveControlIndex: 1 },
                { outcome: 'http', status: 200, siteOk: true, classification: 'siteSuccess' },
            ],
        }));
        const scheduler = makeScheduler();
        await scheduler.runCycle();
        const site = presetCheckSite(presets[0].domains)!;
        expect(buckets[site.key][poolMemberKey(proxies[0])]).toMatchObject({ status: 'dead', step: 2 });
        expect(resolvePoolMembers(presets[0].publicPool!, proxies, example, Date.now(), buckets[site.key]).members).toEqual([proxies[1]]);
        expect(refreshProxy).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(PublicPoolCheckConfig.RECHECK_INTERVAL_MS);
        runBatch.mockImplementation(async (batch, descriptor, skip) => !skip ? success(batch.length, descriptor) : ({
            checkSiteKey: descriptor.key, checkSiteUrl: descriptor.url, results: ['error'],
            step2Evidence: [{ outcome: 'networkError', classification: 'participantFailure', positiveControlIndex: 0 }],
        }));
        await scheduler.runCycle();
        expect(buckets[site.key][poolMemberKey(proxies[1])].status).toBe('alive');
        expect(refreshProxy).toHaveBeenCalledTimes(1);
    });

    it('checks invalid preset domains only on example and coalesces identical preset sites', async () => {
        presets = [preset('localhost'), preset('alpha.test'), preset('alpha.test')];
        await makeScheduler().runCycle();
        expect(runBatch.mock.calls.map(([, site]) => site.key)).toEqual(['example:example.com', 'preset:alpha.test']);
    });

    it('shares the unique budget between disjoint site queues and rotates site service across restarts', async () => {
        presets[0].publicPool!.country = 'US';
        presets[1].publicPool!.country = 'DE';
        proxies = Array.from({ length: 240 }, (_, i) => ({
            ...proxies[0], ip: `9.9.0.${i + 1}`, country: i < 120 ? 'US' : 'DE',
        }));
        await makeScheduler().runCycle();
        const step1 = runBatch.mock.calls.filter(([, , skip]) => !skip).flatMap(([batch]) => batch);
        expect(step1).toHaveLength(100);
        expect(new Set(step1.map(p => p.host)).size).toBe(100);
        expect(runBatch.mock.calls.filter(([, site]) => site.host === 'alpha.test').flatMap(([batch]) => batch)).toHaveLength(50);
        expect(runBatch.mock.calls.filter(([, site]) => site.host === 'beta.test').flatMap(([batch]) => batch)).toHaveLength(50);
        runBatch.mockClear();
        jest.advanceTimersByTime(PublicPoolCheckConfig.RECHECK_INTERVAL_MS);
        await makeScheduler().runCycle();
        expect(runBatch.mock.calls.find(([, , skip]) => skip)[1].host).toBe('beta.test');
    });

    it('orders prior attempts oldest first, independently of fresh example timestamps', async () => {
        presets = [preset('alpha.test')];
        local['publicProxyCheckProgress:preset:alpha.test'] = {
            [poolMemberKey(proxies[0])]: 300, [poolMemberKey(proxies[1])]: 100,
            [poolMemberKey(proxies[2])]: 200,
        };
        await makeScheduler().runCycle();
        expect(runBatch.mock.calls[0][0].map((p: any) => p.host)).toEqual([proxies[1].ip, proxies[2].ip, proxies[0].ip]);
    });

    it.each(['other-url', 'no-control'] as const)('rejects %s evidence without changing the site bucket', async kind => {
        presets = [preset('alpha.test')];
        runBatch.mockImplementation(async (batch, site, skip) => !skip ? success(batch.length, site) : ({
            checkSiteKey: site.key, checkSiteUrl: kind === 'other-url' ? site.url + '?other=1' : site.url,
            results: batch.map(() => 'error'),
            step2Evidence: batch.map(() => ({ outcome: 'networkError', classification: 'participantFailure' })),
        }));
        await makeScheduler().runCycle();
        expect(buckets['preset:alpha.test']).toBeUndefined();
        expect(Object.values(example).every(result => result.status === 'alive')).toBe(true);
    });

    it.each([1, 2])('keeps the last step-one-usable member in a pool of %i', async size => {
        const members = proxies.slice(0, size);
        const alive = Object.fromEntries(members.map(p => [poolMemberKey(p), { status: 'alive' as const, checkedAt: Date.now() }]));
        const dead = Object.fromEntries(members.map(p => [poolMemberKey(p), { status: 'dead' as const, checkedAt: Date.now() }]));
        expect(resolvePoolMembers({ protocols: ['http'] }, members, alive, Date.now(), dead).members).toEqual([members[0]]);
        expect(resolvePoolMembers({ protocols: ['http'] }, members, dead, Date.now(), dead).members).toEqual([]);
    });

    it('refreshes PAC when only the preset bucket changes and does not recheck fresh site results', async () => {
        presets = [preset('alpha.test')];
        const scheduler = makeScheduler();
        await scheduler.runCycle();
        expect(refreshProxy).toHaveBeenCalledTimes(1);
        runBatch.mockClear();
        await scheduler.runCycle();
        expect(runBatch).not.toHaveBeenCalled();
        expect(refreshProxy).toHaveBeenCalledTimes(1);
        buckets['preset:alpha.test'][poolMemberKey(proxies[0])] = { status: 'dead', checkedAt: Date.now() };
        await scheduler.runCycle();
        expect(refreshProxy).toHaveBeenCalledTimes(2);
    });

    it('retries a busy step-two batch without repeating step one', async () => {
        presets = [preset('alpha.test')];
        let attempts = 0;
        runBatch.mockImplementation(async (batch, site, skip) => {
            if (skip && attempts++ < 2) return { busy: true };
            return success(batch.length, site);
        });
        const promise = makeScheduler().runCycle();
        await jest.runAllTimersAsync();
        await promise;
        expect(runBatch.mock.calls.filter(([, , skip]) => !skip)).toHaveLength(1);
        expect(runBatch.mock.calls.filter(([, , skip]) => skip)).toHaveLength(3);
        expect(Object.keys(buckets['preset:alpha.test'])).toHaveLength(3);
    });
});
