import { readFileSync } from 'fs';
import { join } from 'path';
import { URL as WhatwgURL } from 'node:url';
import * as checkSite from '../../src/shared/check-site';
import type { PresetTemplate } from '../../src/types/index';

// sources/presets.json читается, на диск тест не пишет.
const PRESETS_PATH = join(__dirname, '..', '..', 'sources', 'presets.json');

function readPresetTemplate(name: string): PresetTemplate {
    const data = JSON.parse(readFileSync(PRESETS_PATH, 'utf8')) as { presets: PresetTemplate[] };
    const preset = data.presets.find((p) => p.name === name);
    if (!preset) throw new Error(`preset template not found in sources/presets.json: ${name}`);
    return preset;
}

describe('presetCheckSite', () => {
    const originalURL = globalThis.URL;
    beforeAll(() => { globalThis.URL = WhatwgURL as typeof URL; });
    afterAll(() => { globalThis.URL = originalURL; });

    test('uses first plain domain and builds https://<domain>/', () => {
        expect(checkSite.presetCheckSite(['youtube.com', '*.youtube.com'])).toEqual({
            key: 'preset:youtube.com',
            siteId: 'preset',
            url: 'https://youtube.com/',
            host: 'youtube.com',
            mode: 'https-host',
            failStatuses: [],
        });
    });

    test('skips wildcard domains before the first plain one', () => {
        expect(checkSite.presetCheckSite(['*.example.com', 'example.org', '*.example.net'])?.url).toBe('https://example.org/');
    });

    test('strips wildcard prefix when only wildcard domains exist', () => {
        expect(checkSite.presetCheckSite(['*.example.com', '*.example.org'])).toEqual({
            key: 'preset:example.com',
            siteId: 'preset',
            url: 'https://example.com/',
            host: 'example.com',
            mode: 'https-host',
            failStatuses: [],
        });
    });

    test('converts IDN domain to punycode', () => {
        expect(checkSite.presetCheckSite(['\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444'])).toEqual({
            key: 'preset:xn--e1afmkfd.xn--p1ai',
            siteId: 'preset',
            url: 'https://xn--e1afmkfd.xn--p1ai/',
            host: 'xn--e1afmkfd.xn--p1ai',
            mode: 'https-host',
            failStatuses: [],
        });
    });

    test('removes trailing dot from domain', () => {
        expect(checkSite.presetCheckSite(['example.com.'])).toEqual({
            key: 'preset:example.com',
            siteId: 'preset',
            url: 'https://example.com/',
            host: 'example.com',
            mode: 'https-host',
            failStatuses: [],
        });
    });

    test('returns null for empty domain list', () => {
        expect(checkSite.presetCheckSite([])).toBeNull();
    });

    test('returns null for localhost domain', () => {
        expect(checkSite.presetCheckSite(['localhost'])).toBeNull();
    });

    test.each([
        ['YouTube', 'https://youtube.com/'],
        ['ChatGPT', 'https://openai.com/'],
        ['Claude', 'https://anthropic.com/'],
        ['Netflix', 'https://netflix.com/'],
    ])('preset template %s yields the plan example address %s', (name, url) => {
        const preset = readPresetTemplate(name);
        expect(checkSite.presetCheckSite(preset.domains)?.url).toBe(url);
    });
});
