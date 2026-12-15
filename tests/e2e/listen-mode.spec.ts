/**
 * Listen mode — запись хостов вкладки в пресет (PLAN-024).
 *
 * TC1–TC3: запись хостов через listenStart/listenStop (reports/listen-commands.json)
 * TC4–TC5: остановка закрытием вкладки и таймером (reports/listen-stop.json)
 * TC6–TC7: бейдж ● на слушаемой вкладке и возврат прежнего (reports/listen-badge.json)
 * TC8–TC9: диалог запуска и новый пресет (reports/listen-new-preset.json, listen-dialog.png)
 * TC10–TC11: кнопка «Дописать с вкладки» (reports/listen-append.json, listen-append.png)
 * TC12–TC14: строка статуса и режим страницы (reports/listen-status.json, listen-status-*.png)
 */

import { test, expect, BrowserContext, Page } from '@playwright/test';
import { launchExtension } from './helpers/extension';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const REPORTS = path.join(ROOT, 'reports');

const SITE_HTML = '<html><body>listen site<img src="http://cdn1.static.listen.test/a.png"></body></html>';
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
);

const readCatalog = (lang: string): Record<string, { message: string }> =>
    JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', lang, 'messages.json'), 'utf-8'));

const enCatalog = readCatalog('en');

const REPORT_FILES = [
    'listen-commands.json',
    'listen-stop.json',
    'listen-badge.json',
    'listen-new-preset.json',
    'listen-append.json',
    'listen-status.json',
];

function writeReport(file: string, key: string, value: unknown): void {
    const full = path.join(REPORTS, file);
    let data: Record<string, unknown> = {};
    try {
        data = JSON.parse(fs.readFileSync(full, 'utf-8'));
    } catch {
        data = {};
    }
    data[key] = value;
    fs.writeFileSync(full, JSON.stringify(data, null, 2) + '\n');
}

function makePreset(id: string, name: string, domains: string[], extra: Record<string, unknown> = {}) {
    return {
        id,
        name,
        domains,
        enabled: true,
        isDefault: false,
        order: 0,
        proxyId: null,
        publicPool: null,
        createdAt: 1,
        updatedAt: 1,
        ...extra,
    };
}

async function routeHosts(context: BrowserContext): Promise<void> {
    await context.route('http://site.listen.test/**', route =>
        route.fulfill({ status: 200, contentType: 'text/html', body: SITE_HTML })
    );
    await context.route('http://cdn1.static.listen.test/**', route =>
        route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
    );
    await context.route('http://outsider.example/**', route =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>outsider</body></html>' })
    );
}

interface ExtFixture {
    context: BrowserContext;
    extensionId: string;
    popupUrl: string;
    sw: import('@playwright/test').Worker;
}

async function withExtension(fn: (ext: ExtFixture) => Promise<void>): Promise<void> {
    const { context, extensionId, popupUrl } = await launchExtension();
    try {
        await routeHosts(context);
        let sw = context.serviceWorkers()[0];
        if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
        await fn({ context, extensionId, popupUrl, sw });
    } finally {
        await context.close();
    }
}

async function openPopup(context: BrowserContext, popupUrl: string, suffix = ''): Promise<Page> {
    const page = await context.newPage();
    await page.goto(popupUrl + suffix);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(600);
    return page;
}

async function openSite(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    await page.goto('http://site.listen.test/');
    await page.waitForLoadState('load');
    return page;
}

async function sendMessage(page: Page, message: Record<string, unknown>): Promise<unknown> {
    return page.evaluate((msg) => chrome.runtime.sendMessage(msg as never), message);
}

async function getStatus(page: Page): Promise<Record<string, unknown>> {
    return (await sendMessage(page, { action: 'listenStatus' })) as Record<string, unknown>;
}

async function getPresets(page: Page): Promise<Array<Record<string, unknown>>> {
    return page.evaluate(() => new Promise((resolve) => {
        chrome.storage.local.get('presets', (result) => {
            resolve((result.presets as Array<Record<string, unknown>>) || []);
        });
    }));
}

async function setStorage(page: Page, data: Record<string, unknown>): Promise<void> {
    await page.evaluate((items) => new Promise<void>((resolve) => {
        chrome.storage.local.set(items, resolve);
    }), data);
}

async function findTabId(page: Page, urlPrefix: string): Promise<number> {
    return page.evaluate(async (prefix) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find(tab => (tab.url || '').startsWith(prefix))?.id ?? -1;
    }, urlPrefix);
}

async function waitForInactive(page: Page, timeoutMs: number): Promise<{ active: boolean; waitedMs: number }> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const status = await getStatus(page);
        if (status.active === false) {
            return { active: false, waitedMs: Date.now() - started };
        }
        await page.waitForTimeout(300);
    }
    const status = await getStatus(page);
    return { active: status.active !== false, waitedMs: Date.now() - started };
}

test.beforeAll(() => {
    for (const file of REPORT_FILES) {
        fs.writeFileSync(path.join(REPORTS, file), '{}\n');
    }
});

test.describe('listen mode', () => {
    test('TC1: new preset records page host exactly and resource host as a mask', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');

            const start = await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: null, durationMin: null,
            });
            expect(start).toMatchObject({ ok: true });

            await site.reload();
            await site.waitForTimeout(2600);
            const status = await getStatus(popup);
            await sendMessage(popup, { action: 'listenStop' });
            await popup.waitForTimeout(300);

            const presets = await getPresets(popup);
            const created = presets.find(p => p.name === 'site.listen.test');
            expect(created).toBeTruthy();
            const domains = created?.domains as string[];
            expect(domains).toEqual(['site.listen.test', '*.listen.test']);

            writeReport('listen-commands.json', 'tc1', {
                domains,
                addedCount: status.addedCount,
            });
        });
    });

    test('TC2: existing preset with the page host appends only the mask', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, {
                presets: [makePreset('p-existing', 'Existing', ['site.listen.test'])],
            });
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');

            const start = await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: 'p-existing', durationMin: null,
            });
            expect(start).toMatchObject({ ok: true, presetId: 'p-existing' });

            await site.reload();
            await site.waitForTimeout(2600);
            const status = await getStatus(popup);
            await sendMessage(popup, { action: 'listenStop' });
            await popup.waitForTimeout(300);

            const presets = await getPresets(popup);
            const preset = presets.find(p => p.id === 'p-existing');
            const domains = preset?.domains as string[];
            expect(domains).toEqual(['site.listen.test', '*.listen.test']);
            expect(status.addedCount).toBe(1);

            writeReport('listen-commands.json', 'tc2', {
                domains,
                addedCount: status.addedCount,
            });
        });
    });

    test('TC3: requests of another tab are not recorded', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, {
                presets: [makePreset('p-existing', 'Existing', [])],
            });
            const site = await openSite(context);
            const outsider = await context.newPage();
            await outsider.goto('http://outsider.example/');
            await outsider.waitForLoadState('load');
            const tabId = await findTabId(popup, 'http://site.listen.test/');

            await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: 'p-existing', durationMin: null,
            });
            await site.reload();
            await site.waitForTimeout(2600);
            await outsider.reload();
            await outsider.waitForTimeout(2600);
            const status = await getStatus(popup);
            await sendMessage(popup, { action: 'listenStop' });
            await popup.waitForTimeout(300);

            const presets = await getPresets(popup);
            const preset = presets.find(p => p.id === 'p-existing');
            const domains = preset?.domains as string[];
            expect(domains).toEqual(['site.listen.test', '*.listen.test']);

            writeReport('listen-commands.json', 'tc3', {
                domains,
                addedCount: status.addedCount,
            });
        });
    });

    test('TC4: closing the listened tab stops recording', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');
            await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: null, durationMin: null,
            });

            await site.close();
            const result = await waitForInactive(popup, 5000);
            expect(result.active).toBe(false);

            writeReport('listen-stop.json', 'tc4', result);
        });
    });

    test('TC5: listen-stop alarm stops recording', async () => {
        test.setTimeout(70000);
        await withExtension(async ({ context, popupUrl, sw }) => {
            const popup = await openPopup(context, popupUrl);
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');
            await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: null, durationMin: null,
            });

            await sw.evaluate(() => chrome.alarms.create('listen-stop', { delayInMinutes: 0.5 }));
            const result = await waitForInactive(popup, 50000);
            expect(result.active).toBe(false);

            writeReport('listen-stop.json', 'tc5', result);
        });
    });

    test('TC6: listened tab shows badge ● with listenTitle after reload', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, { language: 'en' });
            await popup.reload();
            await popup.waitForTimeout(500);
            await setStorage(popup, { presets: [makePreset('p-badge', 'Badge', [])] });
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');
            await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: 'p-badge', durationMin: null,
            });

            await site.reload();
            await site.waitForTimeout(1200);

            const badge = await popup.evaluate(async (id) => ({
                badgeText: await chrome.action.getBadgeText({ tabId: id }),
                badgeColor: await chrome.action.getBadgeBackgroundColor({ tabId: id }),
                title: await chrome.action.getTitle({ tabId: id }),
            }), tabId);

            expect(badge.badgeText).toBe('●');
            expect(badge.badgeColor).toEqual([229, 57, 53, 255]);
            expect(badge.title).toBe(enCatalog.listenTitle.message);

            writeReport('listen-badge.json', 'tc6', badge);
        });
    });

    test('TC7: after stop the tab badge and title are restored', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, { language: 'en', presets: [makePreset('p-badge', 'Badge', [])] });
            await popup.reload();
            await popup.waitForTimeout(500);
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');
            await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: 'p-badge', durationMin: null,
            });
            await site.reload();
            await site.waitForTimeout(800);

            await sendMessage(popup, { action: 'listenStop' });
            await popup.waitForTimeout(600);

            const badge = await popup.evaluate(async (id) => ({
                badgeText: await chrome.action.getBadgeText({ tabId: id }),
                badgeColor: await chrome.action.getBadgeBackgroundColor({ tabId: id }),
                title: await chrome.action.getTitle({ tabId: id }),
            }), tabId);

            expect(badge.badgeText).not.toBe('●');
            expect(badge.title).toBe(enCatalog.extensionName.message);

            writeReport('listen-badge.json', 'tc7', badge);
        });
    });

    test('TC8: dialog records a new preset with default 10-minute timer', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const themeLight = await openPopup(context, popupUrl);
            await setStorage(themeLight, { language: 'en' });
            await themeLight.reload();
            await themeLight.waitForTimeout(500);
            const popup = themeLight;
            const site = await openSite(context);

            await popup.click('[data-tab="presets"]');
            await popup.click('#add-preset-button');
            const options = popup.locator('.preset-type-option');
            await expect(options).toHaveCount(3);
            await options.nth(2).click();

            const modal = popup.locator('.listen-dialog-modal');
            await expect(modal).toBeVisible();
            const defaultDuration = await popup.evaluate(() => {
                const checked = document.querySelector('input[name="listen-duration"]:checked') as HTMLInputElement | null;
                return checked?.value ?? '';
            });
            expect(defaultDuration).toBe('10');
            await popup.screenshot({ path: path.join(REPORTS, 'listen-dialog.png') });

            await site.bringToFront();
            await popup.evaluate(() => {
                (document.querySelector('.listen-start-btn') as HTMLButtonElement).click();
            });
            await popup.waitForTimeout(400);

            await site.reload();
            await site.waitForTimeout(2600);
            await sendMessage(popup, { action: 'listenStop' });
            await popup.waitForTimeout(300);

            const presets = await getPresets(popup);
            const created = presets.find(p => p.name === 'site.listen.test');
            expect(created).toBeTruthy();
            const domains = created?.domains as string[];
            expect(domains).toEqual(['site.listen.test', '*.listen.test']);

            writeReport('listen-new-preset.json', 'tc8', {
                name: created?.name,
                domains,
                defaultDuration,
            });
        });
    });

    test('TC9: "until I stop" starts a session with endsAt null', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, { language: 'en' });
            await popup.reload();
            await popup.waitForTimeout(500);
            const site = await openSite(context);

            await popup.click('[data-tab="presets"]');
            await popup.click('#add-preset-button');
            await popup.locator('.preset-type-option').nth(2).click();
            await expect(popup.locator('.listen-dialog-modal')).toBeVisible();

            await popup.evaluate(() => {
                const none = document.querySelector('input[name="listen-duration"][value="none"]') as HTMLInputElement;
                none.checked = true;
            });
            await site.bringToFront();
            await popup.evaluate(() => {
                (document.querySelector('.listen-start-btn') as HTMLButtonElement).click();
            });
            await popup.waitForTimeout(500);

            const status = await getStatus(popup);
            expect(status.active).toBe(true);
            expect(status.endsAt).toBeNull();

            await sendMessage(popup, { action: 'listenStop' });
            writeReport('listen-new-preset.json', 'tc9', { endsAt: status.endsAt });
        });
    });

    test('TC10: append from tab keeps existing domains and appends page host and mask', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, {
                language: 'en',
                presets: [makePreset('p-test', 'Test', ['example.org'])],
            });
            await popup.reload();
            await popup.waitForTimeout(500);
            const site = await openSite(context);

            await popup.click('[data-tab="presets"]');
            await popup.click('[data-preset-id="p-test"] .preset-expand-btn');
            const appendBtn = popup.locator('[data-preset-id="p-test"] .preset-listen-btn');
            await expect(appendBtn).toBeVisible();
            await popup.screenshot({ path: path.join(REPORTS, 'listen-append.png') });

            await appendBtn.click();
            await expect(popup.locator('.listen-dialog-modal')).toBeVisible();
            await site.bringToFront();
            await popup.evaluate(() => {
                (document.querySelector('.listen-start-btn') as HTMLButtonElement).click();
            });
            await popup.waitForTimeout(400);

            await site.reload();
            await site.waitForTimeout(2600);
            await sendMessage(popup, { action: 'listenStop' });
            await popup.waitForTimeout(300);

            const presets = await getPresets(popup);
            const preset = presets.find(p => p.id === 'p-test');
            const domains = preset?.domains as string[];
            expect(domains).toEqual(['example.org', 'site.listen.test', '*.listen.test']);

            writeReport('listen-append.json', 'tc10', { domains });
        });
    });

    test('TC11: ignore list has no append-from-tab button', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, {
                language: 'en',
                proxyByDefault: true,
                presets: [makePreset('ign', 'Ignore List', [], { isDefault: true })],
            });
            await popup.reload();
            await popup.waitForTimeout(500);
            await popup.click('[data-tab="presets"]');
            await popup.click('[data-preset-id="ign"] .preset-expand-btn');

            const hasButton = await popup.locator('[data-preset-id="ign"] .preset-listen-btn').count() > 0;
            expect(hasButton).toBe(false);

            writeReport('listen-append.json', 'tc11', { hasButton });
        });
    });

    test('TC12: status bar shows preset name, remaining time and new count', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, {
                language: 'en',
                theme: 'light',
                presets: [makePreset('p-test', 'Test', ['example.org'])],
            });
            await popup.reload();
            await popup.waitForTimeout(500);
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');

            await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: 'p-test', durationMin: 10,
            });
            await site.reload();
            await site.waitForTimeout(2600);

            await popup.reload();
            await popup.waitForTimeout(600);
            await popup.waitForTimeout(1200);

            const text = await popup.locator('#listen-status-text').textContent() ?? '';
            expect(text).toContain('Test');
            expect(text).toMatch(/0[89]:\d\d|10:00/);
            expect(text).not.toContain('0 new');

            await popup.screenshot({ path: path.join(REPORTS, 'listen-status-light.png') });

            await setStorage(popup, { theme: 'dark' });
            await popup.reload();
            await popup.waitForTimeout(600);
            await popup.waitForTimeout(1200);
            await popup.screenshot({ path: path.join(REPORTS, 'listen-status-dark.png') });

            writeReport('listen-status.json', 'tc12', { text });
        });
    });

    test('TC13: Stop button in the status bar stops the session and hides the bar', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl);
            await setStorage(popup, {
                language: 'en',
                presets: [makePreset('p-test', 'Test', ['example.org'])],
            });
            await popup.reload();
            await popup.waitForTimeout(500);
            const site = await openSite(context);
            const tabId = await findTabId(popup, 'http://site.listen.test/');
            await sendMessage(popup, {
                action: 'listenStart', tabId, presetId: 'p-test', durationMin: 10,
            });

            await popup.reload();
            await popup.waitForTimeout(600);
            await popup.waitForTimeout(1200);
            await popup.click('#listen-stop-button');
            await popup.waitForTimeout(400);

            const status = await getStatus(popup);
            const visible = await popup.locator('#listen-status').isVisible();
            expect(status).toEqual({ active: false });
            expect(visible).toBe(false);

            writeReport('listen-status.json', 'tc13', { visible });
        });
    });

    test('TC14: page view disables the append-from-tab button', async () => {
        await withExtension(async ({ context, popupUrl }) => {
            const popup = await openPopup(context, popupUrl, '?view=page');
            await setStorage(popup, {
                language: 'en',
                presets: [makePreset('p-test', 'Test', ['example.org'])],
            });
            await popup.reload();
            await popup.waitForTimeout(700);

            const disabled = await popup.locator('[data-preset-id="p-test"] .preset-listen-btn').isDisabled();
            expect(disabled).toBe(true);

            writeReport('listen-status.json', 'tc14', { disabled });
        });
    });
});
