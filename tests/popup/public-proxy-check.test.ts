import {
    buildCheckQueue,
    interleaveBySubnet,
    publicProxyCacheKey,
    sortByLiveStatus,
    PublicProxyCheckSession,
} from '../../src/popup/public-proxy-check';
import * as queue from '../../src/shared/public-proxy-queue';
import { StorageKeys } from '../../src/shared/constants';
import { Storage } from '../../src/shared/storage';
import { resolveCheckSite } from '../../src/shared/check-site';
import { NormalizedPublicProxy, PublicProxyLiveStatus } from '../../src/types';

function makeProxy(ip: string, overrides: Partial<NormalizedPublicProxy> = {}): NormalizedPublicProxy {
    return {
        protocol: 'http',
        ip,
        port: 8080,
        score: 4.0,
        connectionType: 'residential',
        country: 'US',
        ...overrides,
    };
}

function subnet24(ip: string): string {
    return ip.split('.').slice(0, 3).join('.');
}

describe('public-proxy-check', () => {
    describe('sortByLiveStatus', () => {
        it('should order alive → unchecked/checking → dead, keeping relative order inside groups', () => {
            const proxies = [
                makeProxy('1.1.1.1', { score: 5 }),
                makeProxy('2.2.2.2', { score: 4.8 }),
                makeProxy('3.3.3.3', { score: 4.5 }),
                makeProxy('4.4.4.4', { score: 4.2 }),
                makeProxy('5.5.5.5', { score: 4.0 }),
            ];
            const statuses: Record<string, PublicProxyLiveStatus> = {
                '1.1.1.1': 'dead',
                '2.2.2.2': 'unchecked',
                '3.3.3.3': 'alive',
                '4.4.4.4': 'checking',
                '5.5.5.5': 'alive',
            };

            const sorted = sortByLiveStatus(proxies, p => statuses[p.ip]);

            expect(sorted.map(p => p.ip)).toEqual([
                '3.3.3.3', // alive (выше по score)
                '5.5.5.5', // alive
                '2.2.2.2', // unchecked (исходный порядок внутри группы)
                '4.4.4.4', // checking
                '1.1.1.1', // dead — в конец
            ]);
        });

        it('should not mutate the input array', () => {
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            const original = [...proxies];

            sortByLiveStatus(proxies, () => 'dead');

            expect(proxies).toEqual(original);
        });
    });

    describe('interleaveBySubnet', () => {
        it('should not place neighbours from the same /24 while alternatives exist', () => {
            const proxies = [
                makeProxy('10.0.0.1'),
                makeProxy('10.0.0.2'),
                makeProxy('10.0.0.3'),
                makeProxy('20.5.1.1'),
                makeProxy('20.5.1.2'),
                makeProxy('30.9.9.1'),
            ];

            const result = interleaveBySubnet(proxies);

            expect(result).toHaveLength(proxies.length);
            // Первые три элемента — из трёх разных /24
            const firstThree = result.slice(0, 3).map(p => subnet24(p.ip));
            expect(new Set(firstThree).size).toBe(3);
        });

        it('should spread across /16 groups first', () => {
            // Две /24 внутри одной /16 и одна отдельная /16
            const proxies = [
                makeProxy('10.0.0.1'),
                makeProxy('10.0.1.1'),
                makeProxy('99.9.9.1'),
            ];

            const result = interleaveBySubnet(proxies);
            const first16 = result.slice(0, 2).map(p => p.ip.split('.').slice(0, 2).join('.'));

            // Соседние элементы из разных /16
            expect(new Set(first16).size).toBe(2);
        });

        it('should keep all proxies when everything is in one subnet', () => {
            const proxies = [
                makeProxy('10.0.0.1'),
                makeProxy('10.0.0.2'),
                makeProxy('10.0.0.3'),
            ];

            const result = interleaveBySubnet(proxies);

            expect(result.map(p => p.ip).sort()).toEqual(['10.0.0.1', '10.0.0.2', '10.0.0.3']);
        });
    });

    describe('buildCheckQueue', () => {
        const proxies = [
            makeProxy('10.0.0.1'),
            makeProxy('10.0.0.2'),
            makeProxy('20.5.1.1'),
            makeProxy('30.9.9.1'),
        ];

        it('should put filter-matched proxies before the rest', () => {
            const queue = buildCheckQueue(
                proxies,
                p => p.ip.startsWith('20.'),
                () => true
            );

            expect(queue[0].ip).toBe('20.5.1.1');
            expect(queue).toHaveLength(4);
        });

        it('should exclude proxies that do not need a check', () => {
            const queue = buildCheckQueue(
                proxies,
                () => true,
                p => p.ip !== '10.0.0.1'
            );

            expect(queue.map(p => p.ip)).not.toContain('10.0.0.1');
            expect(queue).toHaveLength(3);
        });

        it('should put priority keys first in click order, ahead of filter-matched', () => {
            const queue = buildCheckQueue(
                proxies,
                p => p.ip.startsWith('20.'),
                () => true,
                [publicProxyCacheKey(makeProxy('30.9.9.1')), publicProxyCacheKey(makeProxy('10.0.0.2'))]
            );

            expect(queue[0].ip).toBe('30.9.9.1');
            expect(queue[1].ip).toBe('10.0.0.2');
            expect(queue[2].ip).toBe('20.5.1.1');
        });

        it('should ignore priority keys that no longer need a check', () => {
            const queue = buildCheckQueue(
                proxies,
                () => true,
                p => p.ip !== '30.9.9.1',
                [publicProxyCacheKey(makeProxy('30.9.9.1'))]
            );

            expect(queue.map(p => p.ip)).not.toContain('30.9.9.1');
        });
    });

    describe('PublicProxyCheckSession', () => {
        const sendMessageMock = chrome.runtime.sendMessage as jest.Mock;

        it('pins the configured site, separates step 1 and retains classified step 2 evidence', async () => {
            await Storage.setProxyCheckSite('chatgpt');
            const site = resolveCheckSite('chatgpt');
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            const evidence = [
                { outcome: 'networkError', classification: 'participantFailure', siteOk: false, positiveControlIndex: 1 },
                { outcome: 'http', classification: 'siteSuccess', status: 401, siteOk: true },
            ];
            const messages: unknown[] = [];
            sendMessageMock.mockImplementation(async message => {
                messages.push(message);
                await Storage.setProxyCheckSite('youtube');
                return { results: ['error', 'ok'], step1Results: ['ok', 'ok'], step2Evidence: evidence,
                    checkSiteKey: site.key, checkSiteUrl: site.url };
            });
            const statuses = new Map<string, PublicProxyLiveStatus>();
            const session = createSession(proxies, statuses);
            await session.start();
            statuses.set(publicProxyCacheKey(proxies[1]), 'unchecked');
            session.requestPriorityCheck(proxies[0]);
            await session.start();
            expect(messages).toEqual([
                expect.objectContaining({ checkSite: site }), expect.objectContaining({ checkSite: site }),
            ]);
            const example = await Storage.getCheckResultsBySite('example');
            const selected = await Storage.getCheckResultsBySite(site.key);
            expect(example[publicProxyCacheKey(proxies[0])].status).toBe('alive');
            expect(selected[publicProxyCacheKey(proxies[0])]).toEqual(expect.objectContaining({
                status: 'dead', step: 2, step2Evidence: evidence[0], checkSiteKey: site.key, checkSiteUrl: site.url,
            }));
            expect(await Storage.getCheckResultsBySite(resolveCheckSite('youtube').key)).toEqual({});
        });

        it.each(['siteUnreachable', 'siteInconclusive'])('stops on %s without caching site results or automatic retry', async flag => {
            await Storage.setProxyCheckSite('chatgpt');
            const proxies = [makeProxy('1.1.1.1')];
            const statuses = new Map<string, PublicProxyLiveStatus>();
            sendMessageMock.mockResolvedValue({ results: ['ok'], step1Results: ['ok'], [flag]: true });
            const session = createSession(proxies, statuses);
            await session.start();
            session.resume();
            await session.start();
            expect(sendMessageMock).toHaveBeenCalledTimes(1);
            expect(statuses.get(publicProxyCacheKey(proxies[0]))).toBe('unchecked');
            expect(await Storage.getCheckResultsBySite(resolveCheckSite('chatgpt').key)).toEqual({});
            expect((await Storage.getCheckResultsBySite('example'))[publicProxyCacheKey(proxies[0])].status).toBe('alive');
        });

        it('continues with the unchecked budget tail and persists only completed step 2 attempts', async () => {
            await Storage.setProxyCheckSite('chatgpt');
            const site = resolveCheckSite('chatgpt');
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            const batches: string[][] = [];
            sendMessageMock.mockImplementation(async message => {
                batches.push(message.proxies.map((p: { host: string }) => p.host));
                return { checkSiteKey: site.key, checkSiteUrl: site.url,
                    step1Results: message.proxies.map(() => 'ok'),
                    results: batches.length === 1 ? ['ok', 'aborted'] : ['ok'],
                    step2Evidence: batches.length === 1
                        ? [{ outcome: 'http', siteOk: true, classification: 'siteSuccess' }, { outcome: 'aborted' }]
                        : [{ outcome: 'http', siteOk: true, classification: 'siteSuccess' }],
                };
            });
            await createSession(proxies, new Map()).start();
            expect(batches).toEqual([['1.1.1.1', '2.2.2.2'], ['2.2.2.2']]);
            const progress = await Storage.get(`publicProxyCheckProgress:${site.key}`) as Record<string, number>;
            expect(Object.keys(progress).sort()).toEqual(proxies.map(publicProxyCacheKey).sort());
        });

        it('restores per-site attempt order independently from step 1 and leaves budget skips untouched', async () => {
            await Storage.setProxyCheckSite('chatgpt');
            const site = resolveCheckSite('chatgpt');
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            const progressKey = `publicProxyCheckProgress:${site.key}`;
            await Storage.set(progressKey, { [publicProxyCacheKey(proxies[0])]: 123 });
            sendMessageMock.mockResolvedValue({ results: ['aborted', 'aborted'], step1Results: ['ok', 'ok'],
                checkSiteKey: site.key, checkSiteUrl: site.url, siteInconclusive: true,
                step2Evidence: [{ outcome: 'aborted' }, { outcome: 'aborted' }],
            });
            await createSession(proxies, new Map()).start();
            expect(sendMessageMock).toHaveBeenCalledWith(expect.objectContaining({
                proxies: [expect.objectContaining({ host: '2.2.2.2' }), expect.objectContaining({ host: '1.1.1.1' })],
            }));
            expect(await Storage.get(progressKey)).toEqual({ [publicProxyCacheKey(proxies[0])]: 123 });
        });

        function createSession(
            proxies: NormalizedPublicProxy[],
            statuses: Map<string, PublicProxyLiveStatus>,
            overrides: Partial<{
                isAlive: () => boolean;
                onUpdate: () => void;
                matcher: (p: NormalizedPublicProxy) => boolean;
            }> = {}
        ): PublicProxyCheckSession {
            return new PublicProxyCheckSession({
                proxies,
                statuses,
                getFilterMatcher: () => overrides.matcher ?? (() => true),
                isAlive: overrides.isAlive ?? (() => true),
                onUpdate: overrides.onUpdate ?? (() => undefined),
            });
        }

        it('should check queue in batches, apply statuses and cache results', async () => {
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2'), makeProxy('3.3.3.3')];
            const statuses = new Map<string, PublicProxyLiveStatus>();
            sendMessageMock.mockImplementation((message: { action: string; proxies?: unknown[] }) => {
                if (message.action === 'checkProxyBatch') {
                    return Promise.resolve({ results: ['ok', 'error', 'timeout'] });
                }
                return Promise.resolve({});
            });

            const session = createSession(proxies, statuses);
            await session.start();

            const byIp = (ip: string) => statuses.get(publicProxyCacheKey(makeProxy(ip)));
            expect(byIp('1.1.1.1')).toBe('alive');
            expect(byIp('2.2.2.2')).toBe('dead');
            expect(byIp('3.3.3.3')).toBe('dead');

            // Результаты записаны в кеш (chrome.storage.local)
            const stored = await new Promise<Record<string, unknown>>(resolve => {
                chrome.storage.local.get(StorageKeys.PUBLIC_PROXY_CHECK_RESULTS, resolve);
            });
            const cache = stored[StorageKeys.PUBLIC_PROXY_CHECK_RESULTS] as Record<string, { status: string }>;
            expect(cache['http://1.1.1.1:8080'].status).toBe('alive');
            expect(cache['http://2.2.2.2:8080'].status).toBe('dead');
        });

        it('should skip proxies that already have a status', async () => {
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            const statuses = new Map<string, PublicProxyLiveStatus>([
                [publicProxyCacheKey(makeProxy('1.1.1.1')), 'alive'],
            ]);
            const checkedBatches: Array<Array<{ host: string }>> = [];
            sendMessageMock.mockImplementation((message: { action: string; proxies?: Array<{ host: string }> }) => {
                if (message.action === 'checkProxyBatch') {
                    checkedBatches.push(message.proxies!);
                    return Promise.resolve({ results: message.proxies!.map(() => 'ok') });
                }
                return Promise.resolve({});
            });

            const session = createSession(proxies, statuses);
            await session.start();

            expect(checkedBatches).toHaveLength(1);
            expect(checkedBatches[0].map(p => p.host)).toEqual(['2.2.2.2']);
        });

        it('should return aborted proxies to unchecked without caching them', async () => {
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
            const statuses = new Map<string, PublicProxyLiveStatus>();
            let calls = 0;
            let alive = true;
            sendMessageMock.mockImplementation((message: { action: string }) => {
                if (message.action === 'checkProxyBatch') {
                    calls++;
                    // Первый батч: один результат и один aborted, затем модалка закрывается
                    alive = false;
                    return Promise.resolve({ results: ['ok', 'aborted'] });
                }
                return Promise.resolve({});
            });

            const session = createSession(proxies, statuses, { isAlive: () => alive });
            await session.start();

            expect(calls).toBe(1);
            expect(statuses.get(publicProxyCacheKey(makeProxy('1.1.1.1')))).toBe('alive');
            expect(statuses.get(publicProxyCacheKey(makeProxy('2.2.2.2')))).toBe('unchecked');
        });

        it('should stop when the modal is closed', async () => {
            const proxies = [makeProxy('1.1.1.1')];
            const statuses = new Map<string, PublicProxyLiveStatus>();
            sendMessageMock.mockResolvedValue({ results: ['ok'] });

            const session = createSession(proxies, statuses, { isAlive: () => false });
            await session.start();

            expect(sendMessageMock).not.toHaveBeenCalled();
        });

        it('should mark manually requested proxy as checking and check it first', async () => {
            const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2'), makeProxy('3.3.3.3')];
            const statuses = new Map<string, PublicProxyLiveStatus>([
                [publicProxyCacheKey(makeProxy('1.1.1.1')), 'dead'],
                [publicProxyCacheKey(makeProxy('2.2.2.2')), 'dead'],
            ]);
            const checkedBatches: Array<Array<{ host: string }>> = [];
            sendMessageMock.mockImplementation((message: { action: string; proxies?: Array<{ host: string }> }) => {
                if (message.action === 'checkProxyBatch') {
                    checkedBatches.push(message.proxies!);
                    return Promise.resolve({ results: message.proxies!.map(() => 'ok') });
                }
                return Promise.resolve({});
            });

            const session = createSession(proxies, statuses);
            const target = makeProxy('3.3.3.3');
            session.requestPriorityCheck(target);

            expect(statuses.get(publicProxyCacheKey(target))).toBe('checking');

            await session.start();

            expect(checkedBatches[0].map(p => p.host)).toEqual(['3.3.3.3']);
            expect(statuses.get(publicProxyCacheKey(target))).toBe('alive');
        });
    });
});

describe('check site catalog', () => {
    const sendMessageMock = chrome.runtime.sendMessage as jest.Mock;

    function createSession(
        proxies: NormalizedPublicProxy[],
        statuses: Map<string, PublicProxyLiveStatus>,
        overrides: Partial<{
            isAlive: () => boolean;
            onUpdate: () => void;
            matcher: (p: NormalizedPublicProxy) => boolean;
        }> = {}
    ): PublicProxyCheckSession {
        return new PublicProxyCheckSession({
            proxies,
            statuses,
            getFilterMatcher: () => overrides.matcher ?? (() => true),
            isAlive: overrides.isAlive ?? (() => true),
            onUpdate: overrides.onUpdate ?? (() => undefined),
        });
    }

    beforeEach(() => {
        jest.clearAllMocks();
        sendMessageMock.mockResolvedValue({});
    });

    it('message checkProxyBatch carries checkSite of the setting site', async () => {
        await Storage.setProxyCheckSite('youtube');
        const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
        const statuses = new Map<string, PublicProxyLiveStatus>();
        let capturedMessage: unknown;
        sendMessageMock.mockImplementation(async message => {
            capturedMessage = message;
            return {
                results: ['ok', 'ok'], step1Results: ['ok', 'ok'],
                step2Evidence: [
                    { outcome: 'http', siteOk: true, classification: 'siteSuccess' },
                    { outcome: 'http', siteOk: true, classification: 'siteSuccess' },
                ],
                checkSiteKey: 'youtube:youtubei.googleapis.com', checkSiteUrl: 'https://youtubei.googleapis.com/',
            };
        });
        const session = createSession(proxies, statuses);
        await session.start();
        expect(capturedMessage).toEqual(expect.objectContaining({ checkSite: expect.objectContaining({ siteId: 'youtube' }) }));
    });

    it('results written to site bucket, step1Results to example bucket', async () => {
        await Storage.setProxyCheckSite('youtube');
        const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
        const statuses = new Map<string, PublicProxyLiveStatus>();
        const evidence = [
            { outcome: 'http', siteOk: true, classification: 'siteSuccess', status: 200 },
            { outcome: 'networkError', siteOk: false, classification: 'participantFailure', positiveControlIndex: 0 },
        ];
        sendMessageMock.mockResolvedValue({
            results: ['ok', 'error'],
            step1Results: ['ok', 'ok'],
            step2Evidence: evidence,
            checkSiteKey: 'youtube:youtubei.googleapis.com',
            checkSiteUrl: 'https://youtubei.googleapis.com/',
        });
        const session = createSession(proxies, statuses);
        await session.start();
        const siteBucket = await Storage.getCheckResultsBySite('youtube:youtubei.googleapis.com');
        const exampleBucket = await Storage.getCheckResultsBySite('example');
        expect(siteBucket[publicProxyCacheKey(proxies[0])]).toEqual(expect.objectContaining({ status: 'alive', step: 2 }));
        expect(siteBucket[publicProxyCacheKey(proxies[1])]).toEqual(expect.objectContaining({ status: 'dead', step: 2 }));
        expect(exampleBucket[publicProxyCacheKey(proxies[0])].status).toBe('alive');
        expect(exampleBucket[publicProxyCacheKey(proxies[1])].status).toBe('alive');
    });

    it('changing setting during session does not change bucket', async () => {
        await Storage.setProxyCheckSite('youtube');
        const proxies = [makeProxy('1.1.1.1')];
        const statuses = new Map<string, PublicProxyLiveStatus>();
        sendMessageMock.mockImplementation(async message => {
            await Storage.setProxyCheckSite('chatgpt');
            return {
                results: ['ok'], step1Results: ['ok'],
                step2Evidence: [{ outcome: 'http', siteOk: true, classification: 'siteSuccess' }],
                checkSiteKey: 'youtube:youtubei.googleapis.com', checkSiteUrl: 'https://youtubei.googleapis.com/',
            };
        });
        const session = createSession(proxies, statuses);
        await session.start();
        const siteBucket = await Storage.getCheckResultsBySite('youtube:youtubei.googleapis.com');
        const chatgptBucket = await Storage.getCheckResultsBySite('chatgpt:api.openai.com');
        expect(siteBucket[publicProxyCacheKey(proxies[0])]).toBeDefined();
        expect(chatgptBucket[publicProxyCacheKey(proxies[0])]).toBeUndefined();
    });

    it('siteUnreachable and siteInconclusive - step 2 results not written, step 1 preserved, session ends', async () => {
        await Storage.setProxyCheckSite('chatgpt');
        const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2')];
        const statuses = new Map<string, PublicProxyLiveStatus>();
        let callCount = 0;
        sendMessageMock.mockImplementation(async () => {
            callCount++;
            return { results: ['aborted', 'aborted'], step1Results: ['ok', 'ok'], siteUnreachable: true, checkSiteKey: 'chatgpt:api.openai.com' };
        });
        const session = createSession(proxies, statuses);
        await session.start();
        await session.start();
        expect(callCount).toBe(1);
        const siteBucket = await Storage.getCheckResultsBySite('chatgpt:api.openai.com');
        const exampleBucket = await Storage.getCheckResultsBySite('example');
        expect(siteBucket[publicProxyCacheKey(proxies[0])]).toBeUndefined();
        expect(exampleBucket[publicProxyCacheKey(proxies[0])].status).toBe('alive');
        expect(statuses.get(publicProxyCacheKey(proxies[0]))).toBe('unchecked');
    });

    it('multiple budget packages give progress - skipped checked before repeated head, checkedAt not updated until actual check', async () => {
        await Storage.setProxyCheckSite('youtube');
        const proxies = [makeProxy('1.1.1.1'), makeProxy('2.2.2.2'), makeProxy('3.3.3.3')];
        const progressKey = 'publicProxyCheckProgress:youtube:youtubei.googleapis.com';
        await Storage.set(progressKey, { [publicProxyCacheKey(proxies[0])]: 100 });
        const statuses = new Map<string, PublicProxyLiveStatus>();
        const batches: string[][] = [];
        let alive = true;
        sendMessageMock.mockImplementation(async message => {
            batches.push(message.proxies.map((p: { host: string }) => p.host));
            if (batches.length >= 2) alive = false;
            return {
                checkSiteKey: 'youtube:youtubei.googleapis.com', checkSiteUrl: 'https://youtubei.googleapis.com/',
                step1Results: message.proxies.map(() => 'ok'),
                results: message.proxies.map((p: { host: string }) => p.host === '1.1.1.1' ? 'aborted' : 'ok'),
                step2Evidence: message.proxies.map((p: { host: string }) => p.host === '1.1.1.1'
                    ? { outcome: 'aborted' }
                    : { outcome: 'http', siteOk: true, classification: 'siteSuccess' }),
            };
        });
        await createSession(proxies, statuses, { isAlive: () => alive }).start();
        // пропущенные (без прогресса) проверены раньше повторной головы
        expect(batches[0].indexOf('2.2.2.2')).toBeLessThan(batches[0].indexOf('1.1.1.1'));
        expect(batches[0].indexOf('3.3.3.3')).toBeLessThan(batches[0].indexOf('1.1.1.1'));
        const progress = await Storage.get(progressKey) as Record<string, number>;
        // фактическая проверка пишет прогресс по проверенным
        expect(progress[publicProxyCacheKey(proxies[1])]).toBeGreaterThan(0);
        expect(progress[publicProxyCacheKey(proxies[2])]).toBeGreaterThan(0);
        // непроверенная голова: прогресс не обновлён до фактической проверки
        expect(progress[publicProxyCacheKey(proxies[0])]).toBe(100);
    });

    it('changing port/path/query of own address on same host does not use old statuses', async () => {
        await Storage.setProxyCheckSite('custom');
        await Storage.set('proxyCheckCustomUrl', 'https://custom-site.invalid:8080/path?query=1');
        const proxies = [makeProxy('1.1.1.1')];
        sendMessageMock.mockResolvedValue({
            results: ['ok'], step1Results: ['ok'],
            step2Evidence: [{ outcome: 'http', siteOk: true, classification: 'siteSuccess' }],
            checkSiteKey: 'custom:https://custom-site.invalid:8080/path?query=1',
            checkSiteUrl: 'https://custom-site.invalid:8080/path?query=1',
        });
        await createSession(proxies, new Map()).start();
        const bucket1 = await Storage.getCheckResultsBySite('custom:https://custom-site.invalid:8080/path?query=1');
        expect(bucket1[publicProxyCacheKey(proxies[0])]).toBeDefined();
        await Storage.set('proxyCheckCustomUrl', 'https://custom-site.invalid:9090/other?query=2');
        sendMessageMock.mockResolvedValue({
            results: ['ok'], step1Results: ['ok'],
            step2Evidence: [{ outcome: 'http', siteOk: true, classification: 'siteSuccess' }],
            checkSiteKey: 'custom:https://custom-site.invalid:9090/other?query=2',
            checkSiteUrl: 'https://custom-site.invalid:9090/other?query=2',
        });
        // новая сессия после смены адреса не переиспользует старые статусы
        await createSession(proxies, new Map()).start();
        const bucket2 = await Storage.getCheckResultsBySite('custom:https://custom-site.invalid:9090/other?query=2');
        expect(bucket2[publicProxyCacheKey(proxies[0])]).toBeDefined();
        expect(bucket1[publicProxyCacheKey(proxies[0])]).toBeDefined();
    });

    it('for example writes to publicProxyCheckResults', async () => {
        await Storage.setProxyCheckSite('example');
        const proxies = [makeProxy('1.1.1.1')];
        const statuses = new Map<string, PublicProxyLiveStatus>();
        sendMessageMock.mockResolvedValue({ results: ['ok'], step1Results: ['ok'], checkSiteKey: 'example:example.com' });
        const session = createSession(proxies, statuses);
        await session.start();
        const exampleBucket = await Storage.getCheckResultsBySite('example');
        expect(exampleBucket[publicProxyCacheKey(proxies[0])].status).toBe('alive');
    });
});

describe('public-proxy-check re-export', () => {
    it('exports the same sortByLiveStatus, interleaveBySubnet and buildCheckQueue as src/shared/public-proxy-queue', () => {
        expect(sortByLiveStatus).toBe(queue.sortByLiveStatus);
        expect(interleaveBySubnet).toBe(queue.interleaveBySubnet);
        expect(buildCheckQueue).toBe(queue.buildCheckQueue);
    });
});
