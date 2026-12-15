import { mockHelpers } from '../setup';

let listen: typeof import('../../src/background/listen-session');
let Storage: typeof import('../../src/shared/storage').Storage;

const createPreset = (
    id = 'p1',
    domains: string[] = ['example.org'],
    extra: Record<string, unknown> = {}
) => ({
    id,
    name: 'Test',
    domains,
    enabled: true,
    isDefault: false,
    order: 0,
    proxyId: null,
    publicPool: null,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
});

const createSession = (tabId = 5, presetId = 'p1') => ({
    tabId,
    presetId,
    startedAt: 100,
    endsAt: null,
    addedCount: 0,
});

const mockTab = (id: number, url: string) => {
    (chrome.tabs.get as jest.Mock).mockResolvedValue({ id, url });
};

const request = (
    url: string,
    tabId = 5,
    type = 'xmlhttprequest'
): Promise<void> => listen.handleListenRequest({ url, tabId, type });

const flushTimers = async (): Promise<void> => {
    await jest.advanceTimersByTimeAsync(2000);
};

beforeEach(async () => {
    mockHelpers.resetAllMocks();
    jest.useRealTimers();
    (global as unknown as { chrome: Record<string, unknown> }).chrome.tabs = {
        get: jest.fn(),
    };
    jest.resetModules();
    listen = await import('../../src/background/listen-session');
    Storage = (await import('../../src/shared/storage')).Storage;
});

afterEach(() => {
    jest.useRealTimers();
});

describe('listen recording', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    it('does not record requests from another tab', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', ['example.org'])],
            listenSession: createSession(5, 'p1'),
        });
        const updateSpy = jest.spyOn(Storage, 'updatePreset');

        await request('http://cdn.listen.test/a.png', 6);
        await flushTimers();

        expect(updateSpy).not.toHaveBeenCalled();
        expect((await Storage.getPreset('p1'))?.domains).toEqual(['example.org']);
    });

    it('does not record when there is no session', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', ['example.org'])],
        });
        const updateSpy = jest.spyOn(Storage, 'updatePreset');

        await request('http://www.example.com/', 5, 'main_frame');
        await flushTimers();

        expect(updateSpy).not.toHaveBeenCalled();
    });

    it('records main_frame host exactly', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', [])],
            listenSession: createSession(5, 'p1'),
        });

        await request('https://www.example.com/', 5, 'main_frame');
        await flushTimers();

        expect((await Storage.getPreset('p1'))?.domains).toEqual(['www.example.com']);
    });

    it('records subrequest host as a registered-domain mask', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', [])],
            listenSession: createSession(5, 'p1'),
        });

        await request('http://cdn1.static.listen.test/a.png', 5);
        await flushTimers();

        expect((await Storage.getPreset('p1'))?.domains).toEqual(['*.listen.test']);
    });

    it('three requests of same host within FLUSH_DELAY_MS give one entry and one updatePreset call', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', [])],
            listenSession: createSession(5, 'p1'),
        });
        const updateSpy = jest.spyOn(Storage, 'updatePreset');

        await request('http://cdn1.static.listen.test/1.png', 5);
        await request('http://cdn2.static.listen.test/2.png', 5);
        await request('http://cdn3.static.listen.test/3.png', 5);
        expect(updateSpy).not.toHaveBeenCalled();

        await flushTimers();

        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect((await Storage.getPreset('p1'))?.domains).toEqual(['*.listen.test']);
    });

    it('skips host already covered by a mask in the preset', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', ['*.listen.test'])],
            listenSession: createSession(5, 'p1'),
        });
        const updateSpy = jest.spyOn(Storage, 'updatePreset');

        await request('http://cdn.listen.test/a.png', 5);
        await flushTimers();

        expect(updateSpy).not.toHaveBeenCalled();
        expect((await Storage.getPreset('p1'))?.domains).toEqual(['*.listen.test']);
    });

    it('addedCount grows by the number of added entries', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', [])],
            listenSession: createSession(5, 'p1'),
        });

        await request('https://www.example.com/', 5, 'main_frame');
        await request('http://cdn1.static.listen.test/a.png', 5);
        await flushTimers();

        expect((await Storage.getListenSession())?.addedCount).toBe(2);
        expect(await listen.getListenStatus()).toMatchObject({ active: true, addedCount: 2 });
    });

    it('does not record chrome-extension and data URLs', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', [])],
            listenSession: createSession(5, 'p1'),
        });
        const updateSpy = jest.spyOn(Storage, 'updatePreset');

        await request('chrome-extension://abcdef/popup.html', 5);
        await request('data:text/plain,hello', 5);
        await flushTimers();

        expect(updateSpy).not.toHaveBeenCalled();
        expect((await Storage.getPreset('p1'))?.domains).toEqual([]);
    });

    it('clears session when target preset no longer exists', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', [])],
            listenSession: createSession(5, 'p1'),
        });
        // Пресет удалён до срабатывания записи
        mockHelpers.setLocalStorageData({ presets: [createPreset('p2', [])] });

        await request('http://www.example.com/', 5, 'main_frame');
        await flushTimers();

        expect(await Storage.getListenSession()).toBeNull();
        expect(await listen.getListenStatus()).toEqual({ active: false });
    });
});

describe('listen commands', () => {
    it('start with existing preset stores session with its presetId', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'https://www.example.com/');

        const result = await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });

        expect(result).toEqual({ ok: true, presetId: 'p1' });
        expect(await Storage.getListenSession()).toMatchObject({
            tabId: 5,
            presetId: 'p1',
            addedCount: 0,
            endsAt: null,
        });
    });

    it('start with presetId null creates a preset named after the page host', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p0', ['example.org'])] });
        mockTab(5, 'https://www.example.com/page');

        const result = await listen.startListening({ tabId: 5, presetId: null, durationMin: null });

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const created = await Storage.getPreset(result.presetId);
        expect(created?.name).toBe('www.example.com');
        expect(created?.domains).toEqual(['www.example.com']);
        expect(created?.enabled).toBe(true);
        expect(created?.order).toBe(1);
        expect(created?.proxyId).toBeNull();
        expect(created?.publicPool).toBeNull();
    });

    it('start on ignore list returns ignoreList refusal', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('ign', [], { isDefault: true, name: 'Ignore List' })],
        });
        mockTab(5, 'https://www.example.com/');

        const result = await listen.startListening({ tabId: 5, presetId: 'ign', durationMin: null });

        expect(result).toEqual({ ok: false, reason: 'ignoreList' });
    });

    it('start on chrome:// tab returns notHttp refusal', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'chrome://extensions/');

        const result = await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });

        expect(result).toEqual({ ok: false, reason: 'notHttp' });
    });

    it('start while another session is active replaces it and flushes old entries', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', []), createPreset('p2', [])],
        });
        mockTab(5, 'https://www.example.com/');
        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });
        await request('https://old.example.com/', 5, 'main_frame');

        mockTab(6, 'https://second.example.org/');
        const result = await listen.startListening({ tabId: 6, presetId: 'p2', durationMin: null });

        expect(result).toEqual({ ok: true, presetId: 'p2' });
        expect((await Storage.getPreset('p1'))?.domains).toEqual(['old.example.com']);
        expect(await Storage.getListenSession()).toMatchObject({
            tabId: 6,
            presetId: 'p2',
        });
    });

    it('durationMin 10 creates listen-stop alarm with delayInMinutes 10', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'https://www.example.com/');

        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: 10 });

        expect(chrome.alarms.create).toHaveBeenCalledWith('listen-stop', { delayInMinutes: 10 });
    });

    it('durationMin null does not create a timer', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'https://www.example.com/');

        const result = await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });
        const session = await Storage.getListenSession();

        expect(result.ok).toBe(true);
        expect(chrome.alarms.create).not.toHaveBeenCalled();
        expect(session?.endsAt).toBeNull();
    });

    it('stop removes session and timer', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'https://www.example.com/');
        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: 10 });

        await listen.stopListening();

        expect(await Storage.getListenSession()).toBeNull();
        expect(chrome.alarms.clear).toHaveBeenCalledWith('listen-stop');
    });

    it('getListenStatus returns preset name and addedCount', async () => {
        jest.useFakeTimers();
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', [], { name: 'Test' })],
        });
        mockTab(5, 'https://www.example.com/');
        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });
        await request('https://www.example.com/', 5, 'main_frame');
        await request('http://cdn1.static.listen.test/a.png', 5);
        await flushTimers();

        const status = await listen.getListenStatus();

        expect(status).toMatchObject({
            active: true,
            tabId: 5,
            presetId: 'p1',
            presetName: 'Test',
            addedCount: 2,
        });
    });
});

describe('listen tab close', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    it('closing the listened tab stops session and records pending hosts', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1', [])] });
        mockTab(5, 'https://www.example.com/');
        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });
        await request('https://www.example.com/', 5, 'main_frame');

        await listen.handleListenTabRemoved(5);

        expect(await Storage.getListenSession()).toBeNull();
        expect((await Storage.getPreset('p1'))?.domains).toEqual(['www.example.com']);
    });

    it('closing another tab keeps the session', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'https://www.example.com/');
        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });

        await listen.handleListenTabRemoved(99);

        expect(await Storage.getListenSession()).toMatchObject({ tabId: 5, presetId: 'p1' });
    });
});

describe('listen timer', () => {
    it('listen-stop alarm stops the session', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'https://www.example.com/');
        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });

        const handled = await listen.handleListenAlarm('listen-stop');

        expect(handled).toBe(true);
        expect(await Storage.getListenSession()).toBeNull();
        expect(await listen.getListenStatus()).toEqual({ active: false });
    });

    it('another alarm does not touch the session', async () => {
        mockHelpers.setLocalStorageData({ presets: [createPreset('p1')] });
        mockTab(5, 'https://www.example.com/');
        await listen.startListening({ tabId: 5, presetId: 'p1', durationMin: null });

        const handled = await listen.handleListenAlarm('public_pool_check');

        expect(handled).toBe(false);
        expect(await Storage.getListenSession()).toMatchObject({ tabId: 5, presetId: 'p1' });
    });
});
