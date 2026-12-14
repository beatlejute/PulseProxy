/**
 * Проверка цепочки пула после проверки на адресе пресета.
 *
 * Функциональная область: публичный пул прокси.
 * Блок: `e2e check site pool chain`.
 *
 * Три локальных HTTP-прокси-заглушки:
 *  - A: отвечает 200 на любой GET, туннелирует CONNECT;
 *  - B: отвечает 200 на любой GET, туннелирует CONNECT;
 *  - C: отвечает 200 на GET http://example.com/, но закрывает CONNECT.
 *
 * Изоляция и отчёт: временный профиль Chromium, заглушки и серверы закрываются
 * в afterAll, в репозиторий пишется только reports/check-site-pool.json.
 */

import { test, expect, BrowserContext, Worker } from '@playwright/test';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'path';
import * as fs from 'fs';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'url';
import { launchExtension } from './helpers/extension';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ARTIFACTS_DIR = path.resolve(__dirname, '../../reports');
const REPORT_PATH = path.join(ARTIFACTS_DIR, 'check-site-pool.json');
const POOL_HOST = 'pool-site.invalid';
const POOL_URL = `https://${POOL_HOST}/`;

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

async function waitForWorker<T>(
    worker: Worker,
    check: () => T | Promise<T>,
    timeoutMs: number,
    intervalMs: number
): Promise<T> {
    const start = Date.now();
    let last: T = await worker.evaluate(check);
    while (!last && Date.now() - start < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
        last = await worker.evaluate(check);
    }
    return last;
}

async function seedCatalog(sw: Worker, proxies: { protocol: string; ip: string; port: number }[]): Promise<void> {
    await sw.evaluate(async ({ proxies }) => {
        await chrome.storage.local.set({
            syncEnabled: false,
            language: 'en',
            proxies: [],
            presets: [],
            targetState: 'disconnected',
            publicProxyCatalog: { fetchedAt: Date.now(), proxies: proxies },
        });
    }, { proxies: proxies });
}

async function createPoolPreset(sw: Worker, domains: string[]): Promise<void> {
    await sw.evaluate(async ({ domains }) => {
        const preset = {
            id: 'e2e-pool-preset',
            name: 'E2E Pool Preset',
            domains: domains,
            enabled: true,
            isDefault: false,
            order: 0,
            proxyId: null,
            publicPool: { protocols: ['http'] },
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        await chrome.storage.local.set({ presets: [preset], targetState: 'connected' }, () => {});
    }, { domains: domains });
}

async function readPac(sw: Worker): Promise<string> {
    return sw.evaluate(() => new Promise<string>((resolve) => {
        chrome.proxy.settings.get({}, (details: any) => resolve(details?.value?.pacScript?.data || ''));
    }));
}

async function callFindProxyForURL(sw: Worker, pacScript: string, url: string, host: string): Promise<string> {
    return sw.evaluate(async ({ pacScript, url, host }) => {
        const fn = new Function('url', 'host', pacScript + '\nreturn FindProxyForURL(url, host);');
        return fn(url, host);
    }, { pacScript, url, host });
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

test.describe('e2e check site pool chain', () => {
    test.describe.configure({ timeout: 300000 });
    let context: BrowserContext;
    let sw: Worker | undefined;
    let stubs: ProxyStub[] = [];

    test.beforeAll(async () => {
        certificateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-site-pool-tls-'));
        const openssl = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
        execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', path.join(certificateDir, 'key.pem'), '-out', path.join(certificateDir, 'cert.pem'),
            '-days', '1', '-subj', '/CN=pool-site.invalid',
            '-addext', 'subjectAltName=DNS:pool-site.invalid'], { stdio: 'pipe' });
        const endpoint = createEndpoint();
        await new Promise((resolve): void => {
            endpoint.listen(0, '127.0.0.1', resolve);
        });
        endpointPort = (endpoint.address() as AddressInfo).port;

        const stubALogGet: string[] = [];
        const stubALogConnect: string[] = [];
        const stubBLogGet: string[] = [];
        const stubBLogConnect: string[] = [];
        const stubCLogGet: string[] = [];
        const stubCLogConnect: string[] = [];
        stubs = [
            await startProxyStub(stubALogConnect, stubALogGet, false, true),
            await startProxyStub(stubBLogConnect, stubBLogGet, false, true),
            await startProxyStub(stubCLogConnect, stubCLogGet, true, false),
        ];
        const ext = await launchExtension({ ignoreCertificateErrors: true });
        context = ext.context;
        sw = context.serviceWorkers()[0];
    });

    test.afterEach(async () => {
        for (const stub of stubs) {
            stub.getLog.length = 0;
            stub.connectLog.length = 0;
        }
    });

    test.afterAll(async () => {
        await closeServers(stubs);
        await context?.close();
    });

    async function runTc(key: string): Promise<void> {
        const catalog = [
            { protocol: 'http', ip: '127.0.0.1', port: stubs[0].port, score: 4.8, connectionType: 'residential', country: 'US' },
            { protocol: 'http', ip: '127.0.0.1', port: stubs[1].port, score: 4.2, connectionType: 'corporate', country: 'DE' },
            { protocol: 'http', ip: '127.0.0.1', port: stubs[2].port, score: 3.0, connectionType: 'mobile', country: 'GB' },
        ];
        const step2Start = Date.now();
        await seedCatalog(sw as Worker, catalog);
        await createPoolPreset(sw as Worker, [POOL_HOST]);
        const pacReady = await waitForWorker(sw as Worker,
            () => new Promise<boolean>((resolve) => {
                chrome.proxy.settings.get({}, (details: any) => {
                    const data = details?.value?.pacScript?.data || '';
                    resolve(data.includes('SOCKS5 ') || data.includes('PROXY '));
                });
            }),
            180000, 2000);
        const step2Ms = Date.now() - step2Start;
        const pac = await readPac(sw as Worker);
        const chainStr = await callFindProxyForURL(sw as Worker, pac, POOL_URL, POOL_HOST);
        const chain = chainStr.split(';').map((s) => s.trim()).filter(Boolean);
        const storage = await readCheckStorage(sw as Worker);
        const proxyLogs: Record<string, { get: string[]; connect: string[] }> = {};
        for (const stub of stubs) {
            proxyLogs[`127.0.0.1:${stub.port}`] = { get: [...stub.getLog], connect: [...stub.connectLog] };
        }
        const measured = {
            site: POOL_URL,
            chain: chain,
            proxyLogs: proxyLogs,
            step2Ms: step2Ms,
            storage: storage,
            timestamp: new Date().toISOString(),
        };
        let prior: Record<string, unknown> = {};
        try {
            prior = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
        } catch { prior = {}; }
        prior[key] = measured;
        ensureArtifactsDir();
        fs.writeFileSync(REPORT_PATH, JSON.stringify(prior, null, 2) + '\n');
        console.log(key, JSON.stringify(measured));
        return measured;
    }

    test('TC1: все три заглушки видят pool-site.invalid:443 в connect-журнале', async () => {
        const m = await runTc('tc1');
        const logs = m as { proxyLogs: Record<string, { connect: string[] }> };
        for (const addr of Object.keys(logs.proxyLogs)) {
            expect(logs.proxyLogs[addr].connect).toContain(`CONNECT ${POOL_HOST}:443`);
        }
    });

    test('TC2: PAC цепочка содержит A и B, не содержит C', async () => {
        const m = await runTc('tc2');
        const chain = (m as { chain: string }).chain;
        const aKey = `PROXY 127.0.0.1:${stubs[0].port}`;
        const bKey = `PROXY 127.0.0.1:${stubs[1].port}`;
        const cKey = `PROXY 127.0.0.1:${stubs[2].port}`;
        expect(chain).toContain(aKey);
        expect(chain).toContain(bKey);
        expect(chain).not.toContain(cKey);
    });

    test('TC3: время шага 2 записано как число', async () => {
        const m = await runTc('tc3');
        expect(typeof (m as { step2Ms: number }).step2Ms).toBe('number');
    });
});
