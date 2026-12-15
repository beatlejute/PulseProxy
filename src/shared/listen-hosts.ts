import { getDomain } from 'tldts';
import { matchesDomain } from './domain-matcher';
import { toASCII } from './punycode';

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

function isValidHost(host: string): boolean {
    if (!host) return false;
    if (host.startsWith('[') || host.endsWith(']') || host.includes(':')) return false;
    if (IPV4_RE.test(host)) return false;
    if (host === 'localhost' || !host.includes('.')) return false;
    return true;
}

function normalizeDomainEntry(entry: string): string {
    return toASCII(entry.trim()).toLowerCase();
}

/**
 * Запись пресета для хоста запроса: хост страницы (main_frame) — точно,
 * остальные хосты — маской `*.<регистрируемый домен>`.
 * Возвращает null для IP-адресов, localhost и однословных хостов.
 */
export function toListenEntry(host: string, isMainFrame: boolean): string | null {
    const normalized = host.trim().toLowerCase();
    if (!isValidHost(normalized)) return null;
    if (isMainFrame) return normalized;

    const domain = getDomain(normalized);
    if (!domain) return normalized;
    if (normalized === domain) return normalized;
    return `*.${domain}`;
}

/**
 * Проверяет, покрывает ли список доменов пресета запись из toListenEntry.
 * Точная запись покрывается совпадением или маской; маска `*.x` —
 * той же маской или маской `*.y`, где `x` оканчивается на `.y`.
 */
export function isCoveredBy(entry: string, domains: string[]): boolean {
    const normalizedEntry = normalizeDomainEntry(entry);
    const normalizedDomains = domains.map(normalizeDomainEntry).filter(d => d.length > 0);

    if (normalizedEntry.startsWith('*.')) {
        const base = normalizedEntry.slice(2);
        return normalizedDomains.some((domain) => {
            if (!domain.startsWith('*.')) return false;
            const domainBase = domain.slice(2);
            return domainBase === base || base.endsWith('.' + domainBase);
        });
    }

    return normalizedDomains.some(domain => matchesDomain(normalizedEntry, domain));
}
