import { Storage } from '../shared/storage';
import { PublicProxyCheckConfig, PublicPoolCheckConfig } from '../shared/constants';
import { PublicProxyCatalog } from '../shared/public-proxy-catalog';
import { interleaveBySubnet } from '../shared/public-proxy-queue';
import { poolMemberKey, poolSignature, resolvePoolMembers } from '../shared/public-pool';
import { CheckSiteDescriptor, presetCheckSite, resolveCheckSite } from '../shared/check-site';
import {
    CheckProxyBatchResponse,
    NormalizedPublicProxy,
    Preset,
    ProxyType,
    PublicProxyCheckResults,
} from '../types';

export interface PublicPoolSchedulerDeps {
    runBatch: (
        proxies: Array<{ type: ProxyType; host: string; port: number }>,
        checkSite: CheckSiteDescriptor,
        skipStep1: boolean
    ) => Promise<CheckProxyBatchResponse>;
    refreshProxy: () => Promise<void>;
}

type PoolPreset = Preset & { publicPool: NonNullable<Preset['publicPool']> };

function hasPublicPool(presets: Preset[]): boolean {
    return presets.some(preset => preset.publicPool !== null && preset.publicPool !== undefined);
}

function isPoolPreset(preset: Preset): preset is PoolPreset {
    return preset.publicPool !== null && preset.publicPool !== undefined;
}

function toBatchProxy(proxy: NormalizedPublicProxy): { type: ProxyType; host: string; port: number } {
    return { type: proxy.protocol, host: proxy.ip, port: proxy.port };
}

function wait(delayMs: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, delayMs));
}

/**
 * Manages the public proxy pool lifecycle in the background:
 * - Fetches and caches the public proxy catalog (TTL: CATALOG_TTL_MS)
 * - Checks liveness of pool members (via runBatch)
 * - Triggers PAC refresh when pool composition changes (poolSignature)
 * - Responds to proxy errors via requestRecheck() with debounce
 *
 * Runs on chrome.alarms every CHECK_INTERVAL_MIN minutes.
 * Single-concurrent: concurrent runCycle() calls return the current cycle promise.
 *
 * DI dependencies injected via constructor:
 *   runBatch — batch liveness checker
 *   refreshProxy — ProxyManager.refreshIfConnected()
 */
export class PublicPoolScheduler {
    #cyclePromise: Promise<void> | null = null;
    #lastPoolSignature: string | null = null;
    #lastCycleStartedAt: number | null = null;

    constructor(private readonly deps: PublicPoolSchedulerDeps) {}

    async sync(): Promise<void> {
        const targetState = await Storage.getTargetState();
        const presets = await Storage.getActivePresets();

        if (targetState !== 'connected' || !hasPublicPool(presets)) {
            await chrome.alarms.clear(PublicPoolCheckConfig.ALARM_NAME);
            return;
        }

        const alarm = await chrome.alarms.get(PublicPoolCheckConfig.ALARM_NAME);
        if (!alarm) {
            await chrome.alarms.create(PublicPoolCheckConfig.ALARM_NAME, {
                periodInMinutes: PublicPoolCheckConfig.CHECK_INTERVAL_MIN,
            });
        }

        await this.runCycle();
    }

    runCycle(): Promise<void> {
        if (this.#cyclePromise) {
            return this.#cyclePromise;
        }

        const cycle = this.runCycleInternal();
        this.#cyclePromise = cycle;
        cycle.then(
            () => this.clearCycle(cycle),
            () => this.clearCycle(cycle),
        );
        return cycle;
    }

    requestRecheck(): void {
        const now = Date.now();
        if (
            this.#lastCycleStartedAt !== null
            && now - this.#lastCycleStartedAt < PublicPoolCheckConfig.ERROR_RECHECK_DEBOUNCE_MS
        ) {
            return;
        }

        try {
            Promise.resolve(this.runCycle()).catch(() => undefined);
        } catch {
            return;
        }
    }

    private clearCycle(cycle: Promise<void>): void {
        if (this.#cyclePromise === cycle) {
            this.#cyclePromise = null;
        }
    }

    private async runCycleInternal(): Promise<void> {
        const [targetState, presets] = await Promise.all([
            Storage.getTargetState(),
            Storage.getActivePresets(),
        ]);
        if (targetState !== 'connected' || !hasPublicPool(presets)) {
            return;
        }

        this.#lastCycleStartedAt = Date.now();
        const poolPresets = presets.filter(isPoolPreset);
        let catalog: NormalizedPublicProxy[];
        try {
            catalog = await PublicProxyCatalog.get();
        } catch {
            return;
        }

        const results = await Storage.getPublicProxyCheckResults();
        const scheduleKey = 'publicPoolCheckSchedule';
        const schedule = (await Storage.get(scheduleKey) as {
            nextSite?: string; retryAfter?: Record<string, number>;
        } | undefined) ?? {};
        const retryAfter = schedule.retryAfter ?? {};
        const sites = new Map<string, {
            site: CheckSiteDescriptor | null;
            candidates: Map<string, NormalizedPublicProxy>;
            progress: Record<string, number>;
            queue: NormalizedPublicProxy[];
        }>();
        for (const preset of poolPresets) {
            const site = presetCheckSite(preset.domains);
            const key = site?.key ?? 'example';
            if (Date.now() < (retryAfter[key] ?? 0)) continue;
            const siteResults = site ? await Storage.getCheckResultsBySite(site.key) : undefined;
            const resolution = resolvePoolMembers(preset.publicPool, catalog, results, Date.now(), siteResults);
            let work = sites.get(key);
            if (!work) {
                const progress = site
                    ? (await Storage.get(`publicProxyCheckProgress:${key}`) as Record<string, number> | undefined) ?? {}
                    : {};
                work = { site, candidates: new Map(), progress, queue: [] };
                sites.set(key, work);
            }
            for (const proxy of resolution.needsCheck) {
                work.candidates.set(poolMemberKey(proxy), proxy);
            }
        }

        for (const work of sites.values()) {
            work.queue = interleaveBySubnet([...work.candidates.values()]);
            if (work.site) {
                work.queue.sort((a, b) => (work.progress[poolMemberKey(a)] ?? 0) - (work.progress[poolMemberKey(b)] ?? 0)
                    || poolMemberKey(a).localeCompare(poolMemberKey(b)));
            }
        }
        const siteKeys = [...sites.keys()];
        const start = Math.max(0, siteKeys.indexOf(schedule.nextSite ?? ''));
        const orderedKeys = [...siteKeys.slice(start), ...siteKeys.slice(0, start)];
        // Round-robin sites before applying the unique step-one budget.
        const selected = new Map<string, NormalizedPublicProxy>();
        const longest = Math.max(0, ...[...sites.values()].map(work => work.queue.length));
        for (let index = 0; index < longest && selected.size < PublicPoolCheckConfig.MAX_PER_CYCLE; index += 1) {
            for (const key of orderedKeys) {
                const proxy = sites.get(key)!.queue[index];
                if (proxy) selected.set(poolMemberKey(proxy), proxy);
                if (selected.size >= PublicPoolCheckConfig.MAX_PER_CYCLE) break;
            }
        }
        schedule.nextSite = siteKeys.length ? siteKeys[(start + 1) % siteKeys.length] : undefined;
        schedule.retryAfter = retryAfter;
        await Storage.set(scheduleKey, schedule);
        const queue = [...selected.values()];
        const passedStep1 = new Set<string>();
        for (let offset = 0; offset < queue.length; offset += PublicProxyCheckConfig.BATCH_SIZE) {
            const batch = queue.slice(offset, offset + PublicProxyCheckConfig.BATCH_SIZE);
            const updates: PublicProxyCheckResults = {};
            let response: CheckProxyBatchResponse | undefined;

            for (let attempt = 0; attempt < PublicPoolCheckConfig.BUSY_RETRIES; attempt += 1) {
                response = await this.deps.runBatch(batch.map(toBatchProxy), resolveCheckSite('example'), false);
                if (!response.busy) {
                    break;
                }
                if (attempt < PublicPoolCheckConfig.BUSY_RETRIES - 1) {
                    await wait(PublicProxyCheckConfig.BUSY_RETRY_DELAY_MS);
                }
            }

            if (!response || response.busy) {
                return;
            }

            const checkedAt = Date.now();
            batch.forEach((proxy, index) => {
                const result = response.results?.[index];
                if (result === 'ok') {
                    updates[`${proxy.protocol}://${proxy.ip}:${proxy.port}`] = { status: 'alive', checkedAt };
                    passedStep1.add(poolMemberKey(proxy));
                } else if (result === 'error' || result === 'timeout') {
                    updates[`${proxy.protocol}://${proxy.ip}:${proxy.port}`] = { status: 'dead', checkedAt };
                }
            });
            if (Object.keys(updates).length > 0) {
                await Storage.mergePublicProxyCheckResults(updates);
            }
        }

        for (const key of orderedKeys) {
            const work = sites.get(key)!;
            const site = work.site;
            if (!site) continue;

            const step1Passed = work.queue.filter(proxy => passedStep1.has(poolMemberKey(proxy)));
            for (let offset = 0; offset < step1Passed.length; offset += PublicProxyCheckConfig.BATCH_SIZE) {
                const batch = step1Passed.slice(offset, offset + PublicProxyCheckConfig.BATCH_SIZE);
                let response: CheckProxyBatchResponse | undefined;
                for (let attempt = 0; attempt < PublicPoolCheckConfig.BUSY_RETRIES; attempt += 1) {
                    response = await this.deps.runBatch(batch.map(toBatchProxy), site, true);
                    if (!response.busy) break;
                    if (attempt < PublicPoolCheckConfig.BUSY_RETRIES - 1) await wait(PublicProxyCheckConfig.BUSY_RETRY_DELAY_MS);
                }
                if (!response || response.busy) break;
                const updates: PublicProxyCheckResults = {};
                const checkedAt = Date.now();
                const identityMatches = response.checkSiteKey === site.key && response.checkSiteUrl === site.url;
                const inconclusive = response.siteUnreachable || response.siteInconclusive;
                batch.forEach((proxy, index) => {
                    const result = response?.results?.[index];
                    const evidence = response?.step2Evidence?.[index];
                    const proxyKey = poolMemberKey(proxy);
                    if (!identityMatches || !evidence || evidence.outcome === 'aborted') return;
                    work.progress[proxyKey] = checkedAt;
                    if (inconclusive) return;
                    const controlIndex = evidence.positiveControlIndex;
                    const control = controlIndex === undefined ? undefined : response?.step2Evidence?.[controlIndex];
                    const positiveControl = controlIndex !== index && control?.siteOk === true
                        && (control.outcome === 'http' || control.outcome === 'opaqueredirect');
                    const success = evidence.siteOk === true
                        && (evidence.outcome === 'http' || evidence.outcome === 'opaqueredirect');
                    const failure = evidence.classification === 'participantFailure' && positiveControl
                        && (evidence.outcome === 'networkError' || evidence.outcome === 'timeout');
                    const details = { step: 2 as const, step2Evidence: evidence, checkSiteKey: site.key, checkSiteUrl: site.url };
                    if (result === 'ok' && success) updates[proxyKey] = { status: 'alive', checkedAt, ...details };
                    else if ((result === 'error' || result === 'timeout') && failure) {
                        updates[proxyKey] = { status: 'dead', checkedAt, ...details };
                    }
                });
                if (Object.keys(updates).length) await Storage.mergeCheckResultsBySite(site.key, updates);
                await Storage.set(`publicProxyCheckProgress:${site.key}`, work.progress);
                if (inconclusive) {
                    retryAfter[site.key] = checkedAt + PublicPoolCheckConfig.CHECK_INTERVAL_MIN * 60_000;
                    await Storage.set(scheduleKey, schedule);
                    break;
                }
            }
        }

        const latestResults = await Storage.getPublicProxyCheckResults();
        const currentSignature = await Promise.all(poolPresets.map(async preset => {
            const site = presetCheckSite(preset.domains);
            const siteResults = site ? await Storage.getCheckResultsBySite(site.key) : undefined;
            const resolution = resolvePoolMembers(preset.publicPool, catalog, latestResults, Date.now(), siteResults);
            return poolSignature(resolution.members);
        })).then(signatures => signatures.join(';'));

        if (currentSignature !== this.#lastPoolSignature) {
            await this.deps.refreshProxy();
            this.#lastPoolSignature = currentSignature;
        }
    }
}
