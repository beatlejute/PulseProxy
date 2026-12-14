/**
 * Фоновая проверка публичных прокси из модалки.
 *
 * Очередь строится с приоритетами:
 *   1. Прокси, запрошенные вручную кнопкой «Проверить»
 *   2. Прокси, попадающие под текущий фильтр модалки
 *   3. Остальные
 * Внутри групп 2 и 3 порядок «в разброс» — двухуровневый round-robin по
 * подсетям (/16 → /24), чтобы соседние проверки шли из максимально разных
 * сетей и мёртвая подсеть не занимала целый батч.
 *
 * Сессия гонит батчи по PublicProxyCheckConfig.BATCH_SIZE через background
 * ('checkProxyBatch'), пишет результаты в кеш (TTL сутки) и дёргает onUpdate
 * для пересортировки списка. Пока пользователь проверяет прокси перед
 * добавлением, сессия приостанавливается (suspendForUserCheck/resume).
 */

import {
    CheckProxyBatchResponse,
    NormalizedPublicProxy,
    PublicProxyCheckResults,
    PublicProxyLiveStatus,
} from '../types';
import { PublicProxyCheckConfig } from '../shared/constants';
import { buildCheckQueue } from '../shared/public-proxy-queue';
import { Storage } from '../shared/storage';
import { publicProxyCacheKey } from '../storage/public-proxy-check-cache';
import { CheckSiteDescriptor, resolveCheckSite } from '../shared/check-site';

export { publicProxyCacheKey };

// Логика очереди проверки живёт в shared-модуле, здесь только реэкспорт
// для обратной совместимости потребителей из popup.
export { sortByLiveStatus, interleaveBySubnet, buildCheckQueue } from '../shared/public-proxy-queue';

function delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export interface PublicProxyCheckSessionOptions {
    checkSite?: CheckSiteDescriptor;
    /** Полный список прокси из фида */
    proxies: NormalizedPublicProxy[];
    /** Статусы по ключу `protocol://ip:port` (общая с UI мапа) */
    statuses: Map<string, PublicProxyLiveStatus>;
    /** Матчер текущего фильтра модалки (читается перед каждым батчем) */
    getFilterMatcher: () => (proxy: NormalizedPublicProxy) => boolean;
    /** Жива ли модалка; false — сессия завершает работу */
    isAlive: () => boolean;
    /** Вызывается после изменения статусов — пересортировать/перерисовать список */
    onUpdate: () => void;
}

export class PublicProxyCheckSession {
    private stopped = false;
    private suspended = false;
    private loopPromise: Promise<void> | null = null;
    private inFlight: Promise<unknown> | null = null;
    private priorityKeys: string[] = [];
    private siteHalted = false;
    private sitePromise: Promise<CheckSiteDescriptor> | null = null;
    private step2Progress: Record<string, number> = {};

    constructor(private readonly opts: PublicProxyCheckSessionOptions) {}

    getStatus(proxy: NormalizedPublicProxy): PublicProxyLiveStatus {
        return this.opts.statuses.get(publicProxyCacheKey(proxy)) ?? 'unchecked';
    }

    /** Запускает цикл проверки; промис резолвится, когда очередь исчерпана */
    start(): Promise<void> {
        return this.runLoop();
    }

    stop(): void {
        this.stopped = true;
    }

    /**
     * Приостанавливает сессию на время пользовательской проверки перед
     * добавлением: снимает активный батч в background и дожидается его
     * завершения, чтобы одиночный чек не получил занятый mutex.
     */
    async suspendForUserCheck(): Promise<void> {
        this.suspended = true;
        try {
            await chrome.runtime.sendMessage({ action: 'abortCheckBatch' });
        } catch {
            // Background недоступен — активный батч завершится сам
        }
        if (this.inFlight) {
            await this.inFlight;
        }
    }

    resume(): void {
        this.suspended = false;
        void this.runLoop();
    }

    /** Ручная проверка по кнопке: прокси уходит в начало очереди */
    requestPriorityCheck(proxy: NormalizedPublicProxy): void {
        const key = publicProxyCacheKey(proxy);
        if (this.opts.statuses.get(key) === 'checking') {
            return;
        }
        this.siteHalted = false;
        // Спиннер сразу; в очередь элемент попадёт через priorityKeys
        this.opts.statuses.set(key, 'checking');
        this.priorityKeys.push(key);
        this.opts.onUpdate();
        // Текущий батч снимаем, чтобы приоритетный прокси не ждал до 15 секунд
        if (this.inFlight && !this.suspended) {
            void Promise.resolve(chrome.runtime.sendMessage({ action: 'abortCheckBatch' })).catch(() => undefined);
        }
        void this.runLoop();
    }

    private nextBatch(): NormalizedPublicProxy[] {
        const prioritySet = new Set(this.priorityKeys);
        const matcher = this.opts.getFilterMatcher();
        const queue = buildCheckQueue(
            this.opts.proxies,
            matcher,
            proxy => {
                const key = publicProxyCacheKey(proxy);
                const status = this.opts.statuses.get(key) ?? 'unchecked';
                // 'checking' у приоритетных — визуальный маркер, чек ещё не шёл
                return status === 'unchecked' || (status === 'checking' && prioritySet.has(key));
            },
            this.priorityKeys
        );
        // Explicit requests retain precedence; unattempted step 2 candidates precede old attempts.
        const ordered = queue.sort((a, b) => {
            const aKey = publicProxyCacheKey(a);
            const bKey = publicProxyCacheKey(b);
            if (prioritySet.has(aKey) || prioritySet.has(bKey)) return 0;
            return (this.step2Progress[aKey] ?? 0) - (this.step2Progress[bKey] ?? 0);
        });
        const batch = ordered.slice(0, PublicProxyCheckConfig.BATCH_SIZE);
        const batchKeys = new Set(batch.map(publicProxyCacheKey));
        this.priorityKeys = this.priorityKeys.filter(key => !batchKeys.has(key));
        return batch;
    }

    // Единственный экземпляр цикла: повторные вызовы возвращают текущий промис
    private runLoop(): Promise<void> {
        if (!this.loopPromise) {
            this.loopPromise = this.loopBody().finally(() => {
                this.loopPromise = null;
            });
        }
        return this.loopPromise;
    }

    private async loopBody(): Promise<void> {
        if (!this.opts.isAlive() || this.stopped || this.siteHalted) return;
        this.sitePromise ??= this.opts.checkSite
            ? Promise.resolve(this.opts.checkSite)
            : Promise.all([Storage.getProxyCheckSite(), Storage.getProxyCheckCustomUrl()])
                .then(([id, url]) => resolveCheckSite(id, url));
        const checkSite = await this.sitePromise;
        const siteKey = checkSite.siteId === 'example' ? 'example' : checkSite.key;
        const progressKey = `publicProxyCheckProgress:${checkSite.key}`;
        this.step2Progress = (await Storage.get(progressKey) as Record<string, number> | undefined) ?? {};
        while (this.opts.isAlive() && !this.stopped && !this.siteHalted) {
            if (this.suspended) {
                await delay(PublicProxyCheckConfig.SUSPEND_POLL_MS);
                continue;
            }

            const batch = this.nextBatch();
            if (batch.length === 0) {
                break;
            }

            batch.forEach(proxy => this.opts.statuses.set(publicProxyCacheKey(proxy), 'checking'));
            this.opts.onUpdate();

            let response: CheckProxyBatchResponse | undefined;
            const request = Promise.resolve(chrome.runtime.sendMessage({
                action: 'checkProxyBatch',
                checkSite,
                proxies: batch.map(proxy => ({ type: proxy.protocol, host: proxy.ip, port: proxy.port })),
            }) as Promise<CheckProxyBatchResponse>);
            this.inFlight = request.catch(() => undefined);
            try {
                response = await request;
            } catch {
                response = undefined;
            } finally {
                this.inFlight = null;
            }

            if (!response || response.busy) {
                // Mutex занят (идёт одиночная проверка) — вернём батч в очередь
                batch.forEach(proxy => this.opts.statuses.set(publicProxyCacheKey(proxy), 'unchecked'));
                this.opts.onUpdate();
                await delay(PublicProxyCheckConfig.BUSY_RETRY_DELAY_MS);
                continue;
            }

            const updates: PublicProxyCheckResults = {};
            const step1Updates: PublicProxyCheckResults = {};
            const now = Date.now();
            const inconclusive = response.siteUnreachable || response.siteInconclusive;
            let progressChanged = false;
            batch.forEach((proxy, index) => {
                const key = publicProxyCacheKey(proxy);
                const step1 = response.step1Results?.[index];
                if (step1 === 'ok' || step1 === 'error' || step1 === 'timeout') {
                    step1Updates[key] = { status: step1 === 'ok' ? 'alive' : 'dead', checkedAt: now };
                }
                const evidence = response.step2Evidence?.[index];
                const identityMatches = response.checkSiteKey === checkSite.key && response.checkSiteUrl === checkSite.url;
                if (checkSite.mode === 'https-host' && identityMatches && evidence && evidence.outcome !== 'aborted') {
                    this.step2Progress[key] = now;
                    progressChanged = true;
                }
                let result = response.results?.[index];
                if (checkSite.mode === 'https-host' && step1 === 'ok') {
                    const control = evidence?.positiveControlIndex;
                    const positiveControl = control !== undefined && control !== index &&
                        response.step2Evidence?.[control]?.siteOk === true;
                    const classified = evidence?.classification === 'siteSuccess' ||
                        evidence?.classification === 'httpFailure' ||
                        (evidence?.classification === 'participantFailure' && positiveControl);
                    if (inconclusive || !identityMatches || !classified || evidence?.outcome === 'aborted') {
                        result = 'aborted';
                    }
                } else if (checkSite.mode === 'https-host' && step1 === undefined) {
                    result = 'aborted';
                }
                const details = checkSite.mode === 'https-host' && step1 === 'ok'
                    ? { step: 2 as const, step2Evidence: evidence, checkSiteKey: checkSite.key, checkSiteUrl: checkSite.url }
                    : {};
                if (result === 'ok') {
                    this.opts.statuses.set(key, 'alive');
                    updates[key] = { status: 'alive', checkedAt: now, ...details };
                } else if (result === 'error' || result === 'timeout') {
                    this.opts.statuses.set(key, 'dead');
                    updates[key] = { status: 'dead', checkedAt: now, ...details };
                } else {
                    // 'aborted' или ответ без результата — вернётся в очередь
                    this.opts.statuses.set(key, 'unchecked');
                }
            });

            if (Object.keys(step1Updates).length > 0) {
                await Storage.mergeCheckResultsBySite('example', step1Updates);
            }
            if (Object.keys(updates).length > 0) {
                await Storage.mergeCheckResultsBySite(siteKey, updates);
            }
            if (progressChanged) await Storage.set(progressKey, this.step2Progress);
            if (inconclusive) this.siteHalted = true;
            this.opts.onUpdate();
        }
    }
}
