import { toListenEntry, isCoveredBy } from '../../src/shared/listen-hosts';

describe('listen-hosts.ts - toListenEntry()', () => {
    it('subdomain of googlevideo.com turns into a registered-domain mask', () => {
        expect(toListenEntry('rr3---sn-abc.googlevideo.com', false)).toBe('*.googlevideo.com');
    });

    it('multi-label public suffix bbc.co.uk is kept whole in the mask', () => {
        expect(toListenEntry('static.bbc.co.uk', false)).toBe('*.bbc.co.uk');
    });

    it('host equal to its registered domain stays exact', () => {
        expect(toListenEntry('example.com', false)).toBe('example.com');
    });

    it('subdomain of listen.test becomes a mask', () => {
        expect(toListenEntry('cdn1.static.listen.test', false)).toBe('*.listen.test');
    });

    it('punycode host keeps its registered domain in the mask', () => {
        expect(toListenEntry('img.xn--e1afmkfd.xn--p1ai', false)).toBe('*.xn--e1afmkfd.xn--p1ai');
    });

    it('IPv4 address is not recorded', () => {
        expect(toListenEntry('192.168.1.10', false)).toBeNull();
    });

    it('IPv4 address is not recorded even for main frame', () => {
        expect(toListenEntry('192.168.1.10', true)).toBeNull();
    });

    it('bracketed IPv6 address is not recorded', () => {
        expect(toListenEntry('[::1]', false)).toBeNull();
    });

    it('localhost is not recorded', () => {
        expect(toListenEntry('localhost', false)).toBeNull();
    });

    it('single-label host is not recorded', () => {
        expect(toListenEntry('intranet', false)).toBeNull();
    });

    it('main frame host keeps subdomain exact', () => {
        expect(toListenEntry('www.example.com', true)).toBe('www.example.com');
    });

    it('uppercase host is normalized to lowercase', () => {
        expect(toListenEntry('CDN1.STATIC.LISTEN.TEST', false)).toBe('*.listen.test');
    });
});

describe('listen-hosts.ts - isCoveredBy()', () => {
    it('exact entry is covered by an identical preset entry', () => {
        expect(isCoveredBy('example.com', ['example.com'])).toBe(true);
    });

    it('host is covered by a wildcard mask in the preset', () => {
        expect(isCoveredBy('cdn.listen.test', ['*.listen.test'])).toBe(true);
    });

    it('mask is covered by a wider preset mask', () => {
        expect(isCoveredBy('*.cdn.example.com', ['*.example.com'])).toBe(true);
    });

    it('mask is not covered by an exact entry of the same domain', () => {
        expect(isCoveredBy('*.example.com', ['example.com'])).toBe(false);
    });

    it('a different host is not covered', () => {
        expect(isCoveredBy('other.org', ['example.com', '*.listen.test'])).toBe(false);
    });

    it('cyrillic preset entry covers its punycode host', () => {
        expect(isCoveredBy('xn--e1afmkfd.xn--p1ai', ['пример.рф'])).toBe(true);
    });

    it('cyrillic preset mask covers punycode subdomain domain', () => {
        expect(isCoveredBy('*.xn--e1afmkfd.xn--p1ai', ['*.пример.рф'])).toBe(true);
    });
});
