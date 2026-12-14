import { resolveCheckSite } from '../../src/shared/check-site';

describe('check site descriptors', () => {
    // Independent expectations for the check sites table.
    test.each([
        ['example', 'http://example.com/', 'example.com', 'http-marker', []],
        ['youtube', 'https://youtubei.googleapis.com/', 'youtubei.googleapis.com', 'https-host', []],
        ['telegram', 'https://api.telegram.org/', 'api.telegram.org', 'https-host', []],
        ['instagram', 'https://graph.instagram.com/', 'graph.instagram.com', 'https-host', []],
        ['chatgpt', 'https://api.openai.com/v1/models', 'api.openai.com', 'https-host', [403]],
        ['claude', 'https://api.anthropic.com/v1/models', 'api.anthropic.com', 'https-host', [403]],
        ['discord', 'https://discordapp.com/', 'discordapp.com', 'https-host', []],
        ['x', 'https://api.twitter.com/', 'api.twitter.com', 'https-host', []],
        ['facebook', 'https://graph.facebook.com/', 'graph.facebook.com', 'https-host', []],
        ['netflix', 'https://help.netflix.com/', 'help.netflix.com', 'https-host', [403]],
        ['linkedin', 'https://api.linkedin.com/v2/me', 'api.linkedin.com', 'https-host', []],
    ])('resolves %s to the plan descriptor', (siteId, url, host, mode, failStatuses) => {
        expect(resolveCheckSite(siteId as string)).toEqual({
            key: `${siteId}:${host}`, siteId, url, host, mode, failStatuses,
        });
    });

    test('resolves a valid custom address with its full normalized key', () => {
        expect(resolveCheckSite('custom', ' https://Site.COM:443/p?q=1 ')).toEqual({
            key: 'custom:https://site.com/p?q=1',
            siteId: 'custom', url: 'https://site.com/p?q=1', host: 'site.com',
            mode: 'https-host', failStatuses: [403, 451],
        });
    });

    test.each([
        'https://site.com:8443/p?q=1',
        'https://site.com/other?q=1',
        'https://site.com/p?q=2',
    ])('keeps custom port/path/query identity for %s', (url) => {
        const descriptor = resolveCheckSite('custom', url);
        expect(descriptor.key).toBe(`custom:${url}`);
        expect(descriptor.key).not.toBe(resolveCheckSite('custom', 'https://site.com/p?q=1').key);
        expect(descriptor.key).not.toBe('preset:site.com');
        expect(descriptor.host).toBe('site.com');
    });

    test('gives equivalent normalized custom URLs the same key', () => {
        expect(resolveCheckSite('custom', 'https://Site.COM.:443/p?q=1')).toEqual(
            resolveCheckSite('custom', 'https://site.com/p?q=1'),
        );
    });

    test.each(['javascript:alert(1)', 'http://site.com/', 'https://localhost/', '', undefined])(
        'falls back to example for invalid custom address %s', (url) => {
            expect(resolveCheckSite('custom', url)).toEqual({
                key: 'example:example.com', siteId: 'example',
                url: 'http://example.com/', host: 'example.com',
                mode: 'http-marker', failStatuses: [],
            });
        },
    );

    test('falls back to example for an unknown id', () => {
        expect(resolveCheckSite('unknown', 'https://site.com/')).toEqual({
            key: 'example:example.com', siteId: 'example',
            url: 'http://example.com/', host: 'example.com',
            mode: 'http-marker', failStatuses: [],
        });
    });
});
