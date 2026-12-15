import { mockHelpers } from '../setup';

jest.mock('../../src/shared/i18n', () => ({
    I18n: {
        getMessage: jest.fn((key: string, substitutions?: string[]) =>
            substitutions ? `${key}:${substitutions.join(',')}` : key
        ),
        applyTranslations: jest.fn(),
    },
}));

jest.mock('../../src/popup/dialog', () => ({
    showAlert: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../src/popup/dom-utils', () => ({
    adjustContainerHeight: jest.fn(),
}));

import { showAlert } from '../../src/popup/dialog';
import { showListenDialog } from '../../src/popup/listen-dialog';

const waitTick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('listen dialog', () => {
    let tabsQueryMock: jest.Mock;
    let sendMessageMock: jest.Mock;

    beforeEach(() => {
        mockHelpers.resetAllMocks();
        document.body.innerHTML = '';
        tabsQueryMock = jest.fn().mockResolvedValue([{ id: 42, url: 'https://www.example.com/' }]);
        sendMessageMock = jest.fn().mockResolvedValue({ ok: true });
        (global as unknown as { chrome: Record<string, unknown> }).chrome.tabs = { query: tabsQueryMock };
        (chrome.runtime.sendMessage as jest.Mock).mockImplementation(sendMessageMock);
        (showAlert as jest.Mock).mockResolvedValue(undefined);
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('selects 10 minutes by default', () => {
        showListenDialog(null);

        const checked = document.querySelector('input[name="listen-duration"]:checked') as HTMLInputElement | null;
        expect(checked?.value).toBe('10');
    });

    it('Start sends listenStart with active tab id, presetId and durationMin 10', async () => {
        showListenDialog('p1');

        const startBtn = document.querySelector('.listen-start-btn') as HTMLButtonElement;
        startBtn.click();
        await waitTick();

        expect(tabsQueryMock).toHaveBeenCalledWith({ active: true, currentWindow: true });
        expect(sendMessageMock).toHaveBeenCalledWith({
            action: 'listenStart',
            tabId: 42,
            presetId: 'p1',
            durationMin: 10,
        });
    });

    it('choosing "until I stop" sends durationMin null', async () => {
        showListenDialog(null);

        const noneRadio = document.querySelector('input[name="listen-duration"][value="none"]') as HTMLInputElement;
        noneRadio.checked = true;
        const startBtn = document.querySelector('.listen-start-btn') as HTMLButtonElement;
        startBtn.click();
        await waitTick();

        expect(sendMessageMock).toHaveBeenCalledWith({
            action: 'listenStart',
            tabId: 42,
            presetId: null,
            durationMin: null,
        });
    });

    it('choosing 30 minutes sends durationMin 30', async () => {
        showListenDialog(null);

        const radio = document.querySelector('input[name="listen-duration"][value="30"]') as HTMLInputElement;
        radio.checked = true;
        (document.querySelector('.listen-start-btn') as HTMLButtonElement).click();
        await waitTick();

        expect(sendMessageMock).toHaveBeenCalledWith(expect.objectContaining({ durationMin: 30 }));
    });

    it('refusal ignoreList shows showAlert', async () => {
        sendMessageMock.mockResolvedValue({ ok: false, reason: 'ignoreList' });
        showListenDialog('p1');

        (document.querySelector('.listen-start-btn') as HTMLButtonElement).click();
        await waitTick();

        expect(showAlert).toHaveBeenCalled();
        expect(document.querySelector('.modal-overlay')).not.toBeNull();
    });

    it('success closes the dialog', async () => {
        showListenDialog('p1');

        expect(document.querySelector('.modal-overlay')).not.toBeNull();
        (document.querySelector('.listen-start-btn') as HTMLButtonElement).click();
        await waitTick();

        expect(document.querySelector('.modal-overlay')).toBeNull();
    });

    it('new preset target shows the new preset label', () => {
        showListenDialog(null);

        const target = document.querySelector('.listen-target');
        expect(target?.textContent).toBe('listenNewPreset');
    });

    it('existing preset target shows the preset name', async () => {
        mockHelpers.setLocalStorageData({
            presets: [{
                id: 'p1',
                name: 'My Preset',
                domains: [],
                enabled: true,
                isDefault: false,
                order: 0,
                proxyId: null,
                publicPool: null,
                createdAt: 1,
                updatedAt: 1,
            }],
        });

        showListenDialog('p1');
        await waitTick();

        expect(document.querySelector('.listen-target')?.textContent).toBe('My Preset');
    });
});
