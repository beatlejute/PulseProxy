import { mockHelpers } from '../setup';
import { validateCustomCheckUrl } from '../../src/shared/check-site';
import { CheckSiteConfig, StorageKeys } from '../../src/shared/constants';
import { PublicProxyCheckResult, PublicProxyCheckResults } from '../../src/types';

type Step2Result = PublicProxyCheckResult & { step: 2 };

const EXAMPLE_KEY = StorageKeys.PUBLIC_PROXY_CHECK_RESULTS;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

const siteKey = (site: string): string => `${CheckSiteConfig.CHECK_RESULTS_KEY_PREFIX}${site}`;
const alive = (checkedAt: number): PublicProxyCheckResult => ({ status: 'alive', checkedAt });
const dead = (checkedAt: number): PublicProxyCheckResult => ({ status: 'dead', checkedAt });
const deadStep2 = (checkedAt: number): Step2Result => ({ status: 'dead', checkedAt, step: 2 });

describe('check results by site', () => {
    let Storage: typeof import('../../src/shared/storage').Storage;

    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        jest.resetModules();
        const storageModule = await import('../../src/shared/storage');
        Storage = storageModule.Storage;
    });

    it('merges updates then reads them back from the site basket', async () => {
        const first: PublicProxyCheckResults = { 'http://1.1.1.1:8080': alive(Date.now()) };
        await Storage.mergeCheckResultsBySite('youtube', first);
        await expect(Storage.getCheckResultsBySite('youtube')).resolves.toEqual(first);

        const second: PublicProxyCheckResults = { 'http://2.2.2.2:8080': alive(Date.now()) };
        await Storage.mergeCheckResultsBySite('youtube', second);
        await expect(Storage.getCheckResultsBySite('youtube')).resolves.toEqual({ ...first, ...second });
    });

    it('keeps two site baskets in separate keys without mixing', async () => {
        const youtube = { 'http://1.1.1.1:8080': alive(Date.now()) };
        const custom = { 'http://2.2.2.2:8080': alive(Date.now()) };
        await Storage.mergeCheckResultsBySite('youtube', youtube);
        await Storage.mergeCheckResultsBySite('custom:https://a.test/x', custom);

        await expect(Storage.getCheckResultsBySite('youtube')).resolves.toEqual(youtube);
        await expect(Storage.getCheckResultsBySite('custom:https://a.test/x')).resolves.toEqual(custom);
        await expect(Storage.getCheckResultsBySite('example')).resolves.toEqual({});
    });

    it('does not return old statuses after port, path or query change of the custom url', async () => {
        const own = { 'http://3.3.3.3:8080': alive(Date.now()) };
        await Storage.mergeCheckResultsBySite('custom:https://a.test/x', own);

        await expect(Storage.getCheckResultsBySite('custom:https://a.test/x')).resolves.toEqual(own);
        await expect(Storage.getCheckResultsBySite('custom:https://a.test:8443/x')).resolves.toEqual({});
        await expect(Storage.getCheckResultsBySite('custom:https://a.test/y')).resolves.toEqual({});
        await expect(Storage.getCheckResultsBySite('custom:https://a.test/x?tab=2')).resolves.toEqual({});
    });

    it('uses only its own basket for normalized equivalents of the custom url', async () => {
        const first = validateCustomCheckUrl('https://A.test:443/p?x=1');
        const second = validateCustomCheckUrl('https://a.test/p?x=1');
        if (!first.ok || !second.ok) {
            throw new Error('custom url must validate');
        }
        expect(second.url).toBe(first.url);

        const results = { 'http://4.4.4.4:8080': alive(Date.now()) };
        await Storage.mergeCheckResultsBySite(`custom:${first.url}`, results);

        await expect(Storage.getCheckResultsBySite(`custom:${second.url}`)).resolves.toEqual(results);
        await expect(Storage.getCheckResultsBySite('custom:https://a.test/other')).resolves.toEqual({});
    });

    it('writes the example basket into publicProxyCheckResults', async () => {
        const results: PublicProxyCheckResults = { 'http://5.5.5.5:8080': alive(Date.now()) };
        await Storage.mergeCheckResultsBySite('example', results);

        const local = mockHelpers.getLocalStorageData();
        expect(local[EXAMPLE_KEY]).toEqual(results);
        expect(local[siteKey('example')]).toBeUndefined();
        await expect(Storage.getCheckResultsBySite('example')).resolves.toEqual(results);
    });

    it('does not return entries older than CACHE_TTL_MS', async () => {
        const now = Date.now();
        mockHelpers.setLocalStorageData({
            [EXAMPLE_KEY]: {
                'http://6.6.6.6:8080': alive(now - 25 * HOUR),
                'http://7.7.7.7:8080': alive(now - 23 * HOUR),
            },
        });

        await expect(Storage.getCheckResultsBySite('example')).resolves.toEqual({
            'http://7.7.7.7:8080': alive(now - 23 * HOUR),
        });
    });

    it('does not return dead step 2 entries older than RECHECK_INTERVAL_MS', async () => {
        const now = Date.now();
        mockHelpers.setLocalStorageData({
            [siteKey('youtube')]: { 'http://8.8.8.8:8080': deadStep2(now - 20 * MIN) },
        });

        await expect(Storage.getCheckResultsBySite('youtube')).resolves.toEqual({});
    });

    it('returns dead step 2 entries younger than RECHECK_INTERVAL_MS', async () => {
        const now = Date.now();
        const entry = deadStep2(now - 5 * MIN);
        mockHelpers.setLocalStorageData({ [siteKey('youtube')]: { 'http://9.9.9.9:8080': entry } });

        await expect(Storage.getCheckResultsBySite('youtube')).resolves.toEqual({ 'http://9.9.9.9:8080': entry });
    });

    it('returns dead step 1 entries older than RECHECK_INTERVAL_MS but younger than CACHE_TTL_MS', async () => {
        const now = Date.now();
        const entry = dead(now - 20 * MIN);
        mockHelpers.setLocalStorageData({ [siteKey('youtube')]: { 'http://10.10.10.10:8080': entry } });

        await expect(Storage.getCheckResultsBySite('youtube')).resolves.toEqual({ 'http://10.10.10.10:8080': entry });
    });

    it('keeps basket keys out of chrome.storage.sync', async () => {
        await Storage.mergeCheckResultsBySite('youtube', { 'http://11.11.11.11:8080': alive(Date.now()) });
        await Storage.mergeCheckResultsBySite('example', { 'http://12.12.12.12:8080': alive(Date.now()) });

        const sync = mockHelpers.getSyncStorageData();
        const basketKeys = Object.keys(sync).filter(
            (key) => key === EXAMPLE_KEY || key.startsWith(CheckSiteConfig.CHECK_RESULTS_KEY_PREFIX)
        );
        expect(basketKeys).toEqual([]);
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

    it('deletes buckets not in the keep list', async () => {
        mockHelpers.setLocalStorageData({
            'publicProxyCheckResults': { 'http://1.1.1.1:8080': alive(Date.now()) },
            'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': alive(Date.now()) },
            'publicProxyCheckResults:telegram': { 'http://3.3.3.3:8080': alive(Date.now()) },
            'publicProxyCheckResults:preset:alpha.test': { 'http://4.4.4.4:8080': alive(Date.now()) },
            'otherKey': { 'http://5.5.5.5:8080': alive(Date.now()) },
        });

        await Storage.retainCheckResultBuckets(['example', 'youtube']);

        const data = mockHelpers.getLocalStorageData();
        expect(data['publicProxyCheckResults']).toBeDefined();
        expect(data['publicProxyCheckResults:youtube']).toBeDefined();
        expect(data['publicProxyCheckResults:telegram']).toBeUndefined();
        expect(data['publicProxyCheckResults:preset:alpha.test']).toBeUndefined();
        expect(data['otherKey']).toBeDefined();
    });

    it('preserves buckets in the keep list including preset and custom keys', async () => {
        mockHelpers.setLocalStorageData({
            'publicProxyCheckResults': { 'http://1.1.1.1:8080': alive(Date.now()) },
            'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': alive(Date.now()) },
            'publicProxyCheckResults:preset:alpha.test': { 'http://3.3.3.3:8080': alive(Date.now()) },
            'publicProxyCheckResults:custom:https://example.org': { 'http://4.4.4.4:8080': alive(Date.now()) },
            'publicProxyCheckResults:telegram': { 'http://5.5.5.5:8080': alive(Date.now()) },
        });

        await Storage.retainCheckResultBuckets(['example', 'youtube', 'preset:alpha.test', 'custom:https://example.org']);

        const data = mockHelpers.getLocalStorageData();
        expect(data['publicProxyCheckResults']).toBeDefined();
        expect(data['publicProxyCheckResults:youtube']).toBeDefined();
        expect(data['publicProxyCheckResults:preset:alpha.test']).toBeDefined();
        expect(data['publicProxyCheckResults:custom:https://example.org']).toBeDefined();
        expect(data['publicProxyCheckResults:telegram']).toBeUndefined();
    });

    it('always preserves publicProxyCheckResults (example bucket) even when not in keep list', async () => {
        mockHelpers.setLocalStorageData({
            'publicProxyCheckResults': { 'http://1.1.1.1:8080': alive(Date.now()) },
            'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': alive(Date.now()) },
        });

        await Storage.retainCheckResultBuckets(['youtube']);

        const data = mockHelpers.getLocalStorageData();
        expect(data['publicProxyCheckResults']).toBeDefined();
        expect(data['publicProxyCheckResults:youtube']).toBeDefined();
    });

    it('does not touch keys without the CHECK_RESULTS_KEY_PREFIX', async () => {
        mockHelpers.setLocalStorageData({
            'publicProxyCheckResults': { 'http://1.1.1.1:8080': alive(Date.now()) },
            'publicProxyCheckResults:youtube': { 'http://2.2.2.2:8080': alive(Date.now()) },
            'publicProxyCatalog': { fetchedAt: Date.now(), proxies: [] },
            'publicPoolGeoExclusions': { preset1: { 'http://3.3.3.3:8080': Date.now() } },
            'someOtherKey': 'value',
        });

        await Storage.retainCheckResultBuckets(['example']);

        const data = mockHelpers.getLocalStorageData();
        expect(data['publicProxyCheckResults']).toBeDefined();
        expect(data['publicProxyCheckResults:youtube']).toBeUndefined();
        expect(data['publicProxyCatalog']).toBeDefined();
        expect(data['publicPoolGeoExclusions']).toBeDefined();
        expect(data['someOtherKey']).toBe('value');
    });
});
