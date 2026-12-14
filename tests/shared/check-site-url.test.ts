import { URL as WhatwgURL } from 'node:url';
import * as checkSite from '../../src/shared/check-site';

describe('custom check URL', () => {
    const originalURL = globalThis.URL;
    beforeAll(() => { globalThis.URL = WhatwgURL as typeof URL; });
    afterAll(() => { globalThis.URL = originalURL; });

    test.each([
        ['', 'empty'],
        ['   ', 'empty'],
        ['https://site.com/' + 'a'.repeat(2048), 'tooLong'],
        ['https://', 'invalid'],
        ['javascript:alert(1)', 'invalid'],
        ['http://example.com/', 'notHttps'],
        ['ftp://example.com/', 'notHttps'],
        ['https://user:pw@site.com/', 'credentials'],
        ['https://user@site.com/', 'credentials'],
        ['https://:pw@site.com/', 'credentials'],
        ['https://[::1]/', 'ipv6'],
        ['https://exa"mple.com/', 'host'],
        [`https://${'a'.repeat(250)}.com/`, 'host'],
        ['https://localhost./', 'local'],
        ['https://loopback/', 'local'],
        ['https://nas/', 'local'],
        ['https://sub.localhost/', 'local'],
        ['https://printer.local/', 'local'],
        ['https://0x7f.1/', 'local'],
        ['https://2130706433/', 'local'],
        ['https://0.1.2.3/', 'local'],
        ['https://10.1.2.3/', 'local'],
        ['https://100.64.0.1/', 'local'],
        ['https://100.127.255.255/', 'local'],
        ['https://127.0.0.1/', 'local'],
        ['https://169.254.0.1/', 'local'],
        ['https://172.16.0.1/', 'local'],
        ['https://172.31.255.255/', 'local'],
        ['https://192.168.1.1/', 'local'],
    ])('rejects %s with %s', (input, code) => {
        expect(checkSite.validateCustomCheckUrl(input)).toEqual({ ok: false, code });
    });

    test.each([
        ['www.youtube.com', 'https://www.youtube.com/', 'www.youtube.com'],
        ['youtube.com:443', 'https://youtube.com/', 'youtube.com'],
        ['https://\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444/', 'https://xn--e1afmkfd.xn--p1ai/', 'xn--e1afmkfd.xn--p1ai'],
        ['https://Site.COM:443/p?q=1', 'https://site.com/p?q=1', 'site.com'],
        [' https://site.com./ ', 'https://site.com/', 'site.com'],
        ['https://site.com:8443/p?q=1#frag', 'https://site.com:8443/p?q=1#frag', 'site.com'],
        ['https://site.com/:443/file?port=:443#port:443', 'https://site.com/:443/file?port=:443#port:443', 'site.com'],
        ['https://site.com/?url=https://other.com:443/', 'https://site.com/?url=https://other.com:443/', 'site.com'],
        ['https://8.8.8.8/', 'https://8.8.8.8/', '8.8.8.8'],
        ['https://100.63.255.255/', 'https://100.63.255.255/', '100.63.255.255'],
        ['https://100.128.0.0/', 'https://100.128.0.0/', '100.128.0.0'],
        ['https://172.15.255.255/', 'https://172.15.255.255/', '172.15.255.255'],
        ['https://172.32.0.0/', 'https://172.32.0.0/', '172.32.0.0'],
    ])('normalizes %s without changing path/query', (input, url, host) => {
        expect(checkSite.validateCustomCheckUrl(input)).toEqual({ ok: true, url, host });
    });

    test('accepts exactly 2048 trimmed characters', () => {
        const input = 'https://site.com/' + 'a'.repeat(2048 - 'https://site.com/'.length);
        expect(checkSite.validateCustomCheckUrl(input)).toEqual({ ok: true, url: input, host: 'site.com' });
    });

    test('exports reusable host rules 7-9, including normalization and whitelist', () => {
        const validateHost = checkSite.validateCheckHost;
        expect(validateHost('site.com.')).toEqual({ ok: true, host: 'site.com' });
        expect(validateHost('exa"mple.com')).toEqual({ ok: false, code: 'host' });
        expect(validateHost('a'.repeat(254))).toEqual({ ok: false, code: 'host' });
        expect(validateHost('localhost.')).toEqual({ ok: false, code: 'local' });
        expect(validateHost('100.64.0.1')).toEqual({ ok: false, code: 'local' });
    });
});
