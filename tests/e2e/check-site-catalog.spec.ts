/**
 * Проверка статусов каталога публичных прокси на выбранном сайте.
 *
 * Функциональная область: проверка каталога публичных прокси.
 * Блок: `e2e check site catalog`.
 *
 * Три локальных HTTP-прокси-заглушки:
 *  - первая отвечает на всё;
 *  - вторая отвечает 200 на GET http://example.com/, но закрывает CONNECT;
 *  - третья — мёртвая 127.0.0.1:1.
 *
 * Изоляция и отчёт: временный профиль Chromium, заглушки и серверы закрываются
 * в afterAll, в репозиторий пишется только reports/check-site-catalog.json.
 */

import { test, expect, BrowserContext, Page, Worker } from '@playwright/test';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'path';
import * as fs from 'fs';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'url';
import { launchExtension, openPopup } from './helpers/extension';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ARTIFACTS_DIR = path.resolve(__dirname, '../../reports');
const REPORT_PATH = path.join(ARTIFACTS_DIR, 'check-site-catalog.json');
const CATALOG_URL = 'https://catalog-check.invalid/';

function ensureArtifactsDir(): void {
    if (!fs.existsSync(ARTIFACTS_DIR)) {
        fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    }
}

interface ProxyStub {
    port: number;
    getLog: string[];
    connectLog: string[];
    close: () => Promise<void>;
}

const sockets: net.Socket[] = [];
let endpointPort = 0;
let certificateDir: string | undefined;

function createEndpoint(): https.Server {
    const keyPath = path.join(certificateDir as string, 'key.pem');
    const certPath = path.join(certificateDir as string, 'cert.pem');
    return https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'close' });
        res.end('local check site');
    });
}

function startProxyStub(connectLog: string[], getLog: string[], answerExampleOnly: boolean, tunnelConnect: boolean): Promise<ProxyStub> {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            getLog.push(req.method + ' ' + req.url);
            const example = req.method === 'GET' && req.url != null && req.url.startsWith('http://example.com/');
            res.writeHead(answerExampleOnly ? (example ? 200 : 502) : 200, { 'Content-Type': 'text/plain' });
            res.end('ok');
        });
        server.on('connect', (req, socket, head) => {
            connectLog.push('CONNECT ' + req.url);
            if (!tunnelConnect) {
                socket.destroy();
                return;
            }
            const upstream = net.connect(endpointPort, '127.0.0.1', () => {
                socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                if (head.length) {
                    upstream.write(head);
                }
                socket.pipe(upstream).pipe(socket);
            });
            sockets.push(upstream);
            upstream.on('close', () => {
                const i = sockets.indexOf(upstream);
                if (i >= 0) sockets.splice(i, 1);
            });
            upstream.on('error', () => socket.destroy());
            socket.on('error', () => upstream.destroy());
            socket.on('close', () => upstream.destroy());
        });
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as AddressInfo).port;
            resolve({
                port: port,
                getLog: getLog,
                connectLog: connectLog,
                close: (): Promise<void> => {
                    return new Promise((done): void => {
                        server.close((): void => {
                            done();
                        });
                    });
                },
            });
        });
    });
}

async function closeServers(stubs: ProxyStub[]): Promise<void> {
    for (const stub of stubs) {
        await stub.close().catch(() => undefined);
    }
    for (const socket of sockets) {
        socket.destroy();
    }
    if (certificateDir) {
        fs.rmSync(certificateDir, { recursive: true, force: true });
    }
}

async function seedCatalog(sw: Worker, site: string, customUrl: string, enabled: boolean, proxies: { protocol: string; ip: string; port: number }[]): Promise<void> {
    await sw.evaluate(async ({ site, customUrl, enabled, proxies }) => {
        await chrome.storage.local.set({
            syncEnabled: false,
            language: 'en',
            proxies: [],
            presets: [],
            targetState: 'disconnected',
            proxyCheckSite: site,
            proxyCheckCustomUrl: customUrl,
            proxyCheckEnabled: enabled,
            publicProxyCatalog: { fetchedAt: Date.now(), proxies: proxies },
        });
    }, { site: site, customUrl: customUrl, enabled: enabled, proxies: proxies });
}

async function openCatalogModal(popup: Page): Promise<void> {
    await expect.poll(async () => {
        if (!(await popup.locator('#add-proxy-btn').isVisible())) {
            await popup.locator('[data-tab="proxy"]').click();
        }
        return popup.locator('#add-proxy-btn').isVisible();
    }, { timeout: 10000 }).toBe(true);
    await popup.locator('#add-proxy-btn').click();
    await popup.locator('.proxy-type-option[data-type="public"]').click();
    await expect(popup.locator('.public-proxies-modal')).toBeVisible({ timeout: 10000 });
}

async function readStatuses(page: Page, addresses: string[]): Promise<Record<string, string>> {
    return page.evaluate((addrs) => {
        const out: Record<string, string> = {};
        const items = document.querySelectorAll<HTMLElement>('.public-proxy-item');
        for (const addr of addrs) {
            let status = 'unchecked';
            for (const item of items) {
                if (item.textContent != null && item.textContent.includes(addr)) {
                    const dot = item.querySelector<HTMLElement>('.proxy-live-status');
                    if (dot) {
                        const title = dot.getAttribute('title');
                        status = title != null ? title : (dot.classList.contains('alive') ? 'Working' : 'Not working');
                    }
                    break;
                }
            }
            out[addr] = status;
        }
        return out;
    }, addresses);
}

async function waitFinalStatuses(page: Page, addresses: string[]): Promise<Record<string, string>> {
    let statuses: Record<string, string>;
    for (let i = 0; i < 240; i++) {
        statuses = await readStatuses(page, addresses);
        let ready = true;
        for (const addr of addresses) {
            const s = statuses[addr];
            if (s === 'unchecked' || s === 'Checking...') {
                ready = false;
                break;
            }
        }
        if (ready) {
            return statuses;
        }
        await new Promise((resolve): void => {
            setTimeout(resolve, 1000);
        });
    }
    return statuses;
}

async function readCheckStorage(sw: Worker): Promise<Record<string, unknown>> {
    return sw.evaluate(async (): Promise<Record<string, unknown>> => {
        const data = await chrome.storage.local.get(null);
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(data)) {
            if (key.startsWith('publicProxyCheckResults')) {
                out[key] = data[key];
            }
        }
        return out;
    });
}

test.describe('e2e check site catalog', () => {
    test.describe.configure({ timeout: 240000 });
    let context: BrowserContext;
    let popupUrl: string;
    let popup: Page | undefined;
    let sw: Worker | undefined;
    let stubs: ProxyStub[] = [];

    test.beforeAll(async () => {
        certificateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-site-catalog-tls-'));
        const openssl = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
        execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', path.join(certificateDir, 'key.pem'), '-out', path.join(certificateDir, 'cert.pem'),
            '-days', '1', '-subj', '/CN=catalog-check.invalid',
            '-addext', 'subjectAltName=DNS:catalog-check.invalid'], { stdio: 'pipe' });
        const endpoint = createEndpoint();
        await new Promise((resolve): void => {
            endpoint.listen(0, '127.0.0.1', resolve);
        });
        endpointPort = (endpoint.address() as AddressInfo).port;

        const stubALogGet: string[] = [];
        const stubALogConnect: string[] = [];
        const stubBLogGet: string[] = [];
        const stubBLogConnect: string[] = [];
        stubs = [
            await startProxyStub(stubALogConnect, stubALogGet, false, true),
            await startProxyStub(stubBLogConnect, stubBLogGet, true, false),
        ];
        const ext = await launchExtension({ ignoreCertificateErrors: true });
        context = ext.context;
        popupUrl = ext.popupUrl;
        sw = context.serviceWorkers()[0];
    });

    test.afterEach(async () => {
        for (const stub of stubs) {
            stub.getLog.length = 0;
            stub.connectLog.length = 0;
        }
        await popup?.close();
        popup = undefined;
    });

    test.afterAll(async () => {
        await closeServers(stubs);
        await context?.close();
    });

    async function runTc(key: string, site: string, customUrl: string): Promise<void> {
        const catalog = [
            { protocol: 'http', ip: '127.0.0.1', port: stubs[0].port, score: 4.8, connectionType: 'residential', country: 'US' },
            { protocol: 'http', ip: '127.0.0.1', port: stubs[1].port, score: 4.2, connectionType: 'corporate', country: 'DE' },
            { protocol: 'http', ip: '127.0.0.1', port: 1, score: 3.0, connectionType: 'mobile', country: 'GB' },
        ];
        const addresses = catalog.map((p) => p.ip + ':' + p.port);
        await seedCatalog(sw as Worker, site, customUrl, true, catalog);
        popup = await openPopup(context, popupUrl);
        await openCatalogModal(popup);
        const statuses = await waitFinalStatuses(popup, addresses);
        const ordered = addresses.map((addr) => statuses[addr]);
        const storage = await readCheckStorage(sw as Worker);
        const proxyLogs: Record<string, { get: string[]; connect: string[] }> = {};
        for (const addr of addresses) {
            const port = Number(addr.split(':').pop());
            const stub = stubs.find((s) => s.port === port);
            proxyLogs[addr] = { get: [...(stub?.getLog ?? [])], connect: [...(stub?.connectLog ?? [])] };
        }
        const measured = {
            site: site,
            statuses: ordered,
            proxyLogs: proxyLogs,
            storage: storage,
        };
        let prior: Record<string, unknown> = {};
        try {
            prior = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
        } catch {
            prior = {};
        }
        prior[key] = measured;
        ensureArtifactsDir();
        fs.writeFileSync(REPORT_PATH, JSON.stringify(prior, null, 2) + '\n');
        console.log(key, JSON.stringify(measured));
        return measured;
    }

    test('TC1: example — две первые живые, мёртвый неработает', async () => {
        const m = await runTc('tc1', 'example', '');
        const s = m as { statuses: string[] };
        expect(s.statuses).toEqual(['Working', 'Working', 'Not working']);
    });

    test('TC2: custom catalog-check.invalid — первая Working через HTTPS 200, вторая Not working, мёртвая не брала шаг 2', async () => {
        const m = await runTc('tc2', 'custom', CATALOG_URL);
        const s = m as { statuses: string[]; storage: Record<string, unknown> };
        expect(s.statuses).toEqual(['Working', 'Not working', 'Not working']);
        const customBucketKey = 'publicProxyCheckResults:custom:' + CATALOG_URL;
        const customBucket = s.storage[customBucketKey] as Record<string, unknown> | undefined;
        expect(customBucket).toBeDefined();
        const firstKey = 'http://127.0.0.1:' + stubs[0].port;
        const secondKey = 'http://127.0.0.1:' + stubs[1].port;
        const first = customBucket?.[firstKey] as { step?: number; step2Evidence?: { outcome?: string; siteOk?: boolean; status?: number; positiveControlIndex?: number } } | undefined;
        const second = customBucket?.[secondKey] as { step?: number; step2Evidence?: { outcome?: string; siteOk?: boolean; status?: number; positiveControlIndex?: number } } | undefined;
        expect(first?.step).toBe(2);
        const firstEv = first?.step2Evidence;
        expect(firstEv?.outcome).toBe('http');
        expect(firstEv?.siteOk).toBe(true);
        expect(firstEv?.status).toBe(200);
        const secondEv = second?.step2Evidence;
        expect(secondEv?.outcome).toBe('networkError');
        expect(secondEv?.positiveControlIndex).toBe(0);
        expect(secondEv?.siteOk).toBe(false);
        expect(stubs[0].connectLog).toContain('CONNECT catalog-check.invalid:443');
        expect(stubs[1].connectLog).toContain('CONNECT catalog-check.invalid:443');
    });

    test('TC3: назад на example — статусы как в TC1, мёртвый без записей в журналах', async () => {
        const m = await runTc('tc3', 'example', '');
        const s = m as { statuses: string[]; proxyLogs: Record<string, { get: string[]; connect: string[] }> };
        expect(s.statuses).toEqual(['Working', 'Working', 'Not working']);
        // Мёртвый участник (127.0.0.1:1) не попадает в журналы: шаг 1/2 не выполнялся.
        const dead = s.proxyLogs['127.0.0.1:1'];
        expect(dead.get).toEqual([]);
        expect(dead.connect).toEqual([]);
    });
});
