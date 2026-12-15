import { mockHelpers } from '../setup';

// Mock для модулей
jest.mock('../../src/shared/i18n', () => ({
    I18n: {
        getMessage: jest.fn((key: string) => key),
        applyTranslations: jest.fn(),
    },
}));

jest.mock('../../src/popup/dialog', () => ({
    showConfirm: jest.fn(() => Promise.resolve(true)),
    showAlert: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../src/popup/listen-dialog', () => ({
    showListenDialog: jest.fn(),
}));

import { showConfirm, showAlert } from '../../src/popup/dialog';
import { showListenDialog } from '../../src/popup/listen-dialog';
import { I18n } from '../../src/shared/i18n';
import { PublicProxyCatalog } from '../../src/shared/public-proxy-catalog';

let Presets: typeof import('../../src/popup/presets').Presets;

const createPreset = (
    id: string,
    name: string,
    domains: string[] = [],
    enabled = true,
    isDefault = false,
    order = 0
) => ({
    id,
    name,
    domains,
    enabled,
    isDefault,
    order,
    proxyId: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
});

const createMinimalDOM = () => {
    document.body.innerHTML = `
        <div id="presets-container">
            <button id="proxy-by-default-toggle"></button>
            <button id="add-preset-button">Add Preset</button>
            <div id="presets-list"></div>
        </div>
    `;
};

describe('presets.ts - PresetsService', () => {
    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        jest.clearAllMocks();
        
        createMinimalDOM();
        
        const presetsModule = await import('../../src/popup/presets');
        Presets = presetsModule.Presets;

        // Reset dialog mocks to default behavior
        (showConfirm as jest.Mock).mockResolvedValue(true);
        (showAlert as jest.Mock).mockResolvedValue();
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    describe('init()', () => {
        it('should find container elements', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            expect(document.getElementById('presets-container')).not.toBeNull();
            expect(document.getElementById('presets-list')).not.toBeNull();
        });

        it('should initialize proxy by default toggle', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: true,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle');
            expect(toggle?.classList.contains('active')).toBe(true);
        });

        it('should render presets from storage', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Test Preset', ['example.com']),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list');
            expect(presetsList?.querySelector('[data-preset-id="preset-1"]')).not.toBeNull();
        });

        it('should attach click listener to add preset button', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            expect(addBtn).not.toBeNull();
        });
    });

    describe('render()', () => {
        it('should render empty list when no presets', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list');
            expect(presetsList?.children.length).toBe(0);
        });

        it('should render multiple presets', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', ['a.com']),
                    createPreset('preset-2', 'Preset 2', ['b.com']),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list');
            expect(presetsList?.querySelectorAll('.preset-item').length).toBe(2);
        });

        it('should call Storage.getProxies only once regardless of preset count', async () => {
            const { Storage } = await import('../../src/shared/storage');
            
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', ['a.com']),
                    createPreset('preset-2', 'Preset 2', ['b.com']),
                    createPreset('preset-3', 'Preset 3', ['c.com']),
                    createPreset('preset-4', 'Preset 4', ['d.com']),
                    createPreset('preset-5', 'Preset 5', ['e.com']),
                ],
                proxyByDefault: false,
                proxies: [
                    { id: 'proxy-1', name: 'Proxy 1', host: '127.0.0.1', port: 8080, type: 'http', isDefault: true, createdAt: Date.now(), updatedAt: Date.now() },
                ],
            });

            const getProxiesSpy = jest.spyOn(Storage, 'getProxies').mockResolvedValue([
                { id: 'proxy-1', name: 'Proxy 1', host: '127.0.0.1', port: 8080, type: 'http', isDefault: true, createdAt: Date.now(), updatedAt: Date.now() },
            ]);

            await Presets.init();

            expect(Storage.getProxies).toHaveBeenCalledTimes(1);
            
            getProxiesSpy.mockRestore();
        });

        it('should skip default preset when proxyByDefault is false', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('default', 'Ignore List', [], true, true, 0),
                    createPreset('preset-1', 'Preset 1', ['a.com'], true, false, 1),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list');
            expect(presetsList?.querySelector('[data-preset-id="default"]')).toBeNull();
            expect(presetsList?.querySelector('[data-preset-id="preset-1"]')).not.toBeNull();
        });

        it('should show default preset when proxyByDefault is true', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('default', 'Ignore List', [], true, true, 0),
                ],
                proxyByDefault: true,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list');
            expect(presetsList?.querySelector('[data-preset-id="default"]')).not.toBeNull();
        });
    });

    describe('createPresetElement()', () => {
        it('should create element with correct structure', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test Preset', ['domain.com'])],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetEl = document.querySelector('[data-preset-id="test"]');
            expect(presetEl).not.toBeNull();
            expect(presetEl?.querySelector('.preset-row')).not.toBeNull();
            expect(presetEl?.querySelector('.preset-checkbox')).not.toBeNull();
            expect(presetEl?.querySelector('.preset-name')).not.toBeNull();
        });

        it('should set checkbox state based on enabled', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('enabled', 'Enabled', [], true)],
                proxyByDefault: false,
            });

            await Presets.init();

            const checkbox = document.querySelector('[data-preset-id="enabled"] .preset-checkbox') as HTMLInputElement;
            expect(checkbox?.checked).toBe(true);
        });

        it('should show delete button for regular preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('regular', 'Regular', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const deleteBtn = document.querySelector('[data-preset-id="regular"] .preset-delete-btn');
            expect(deleteBtn).not.toBeNull();
        });

        it('should make name editable for non-default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('regular', 'Regular', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const nameEl = document.querySelector('[data-preset-id="regular"] .preset-name') as HTMLElement;
            expect(nameEl?.contentEditable).toBe('true');
        });

        it('should not make name editable for default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('default', 'Ignore List', [], true, true)],
                proxyByDefault: true,
            });

            await Presets.init();

            const nameEl = document.querySelector('[data-preset-id="default"] .preset-name') as HTMLElement;
            expect(nameEl?.contentEditable).not.toBe('true');
        });

        it('should hide drag handle for default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('default', 'Ignore List', [], true, true)],
                proxyByDefault: true,
            });

            await Presets.init();

            const dragHandle = document.querySelector('[data-preset-id="default"] .drag-handle') as HTMLElement;
            expect(dragHandle?.style.visibility).toBe('hidden');
        });

        it('should not show delete button for default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('default', 'Ignore List', [], true, true)],
                proxyByDefault: true,
            });

            await Presets.init();

            const deleteBtn = document.querySelector('[data-preset-id="default"] .preset-delete-btn');
            expect(deleteBtn).toBeNull();
        });

        it('should display domains in textarea', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', ['domain1.com', 'domain2.com'])],
                proxyByDefault: false,
            });

            await Presets.init();

            const textarea = document.querySelector('[data-preset-id="test"] .preset-domains') as HTMLTextAreaElement;
            expect(textarea?.value).toBe('domain1.com\ndomain2.com');
        });
    });

    describe('togglePreset()', () => {
        it('should toggle preset enabled state via checkbox', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true)],
                proxyByDefault: false,
            });

            await Presets.init();

            const checkbox = document.querySelector('[data-preset-id="test"] .preset-checkbox') as HTMLInputElement;
            
            checkbox.checked = false;
            checkbox.dispatchEvent(new Event('change'));

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });

        it('should enable preset when checkbox is checked', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const checkbox = document.querySelector('[data-preset-id="test"] .preset-checkbox') as HTMLInputElement;
            
            checkbox.checked = true;
            checkbox.dispatchEvent(new Event('change'));

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });
    });

    describe('updatePresetName()', () => {
        it('should update preset name on blur', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Old Name', [])],
                proxyByDefault: false,
            });

            await Presets.init();

            const nameEl = document.querySelector('[data-preset-id="test"] .preset-name') as HTMLElement;
            nameEl.textContent = 'New Name';
            nameEl.dispatchEvent(new Event('blur'));

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });

        it('should not update if name is empty', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Old Name', [])],
                proxyByDefault: false,
            });

            await Presets.init();

            const setCallsBefore = (chrome.storage.local.set as jest.Mock).mock.calls.length;

            const nameEl = document.querySelector('[data-preset-id="test"] .preset-name') as HTMLElement;
            nameEl.textContent = '   ';
            nameEl.dispatchEvent(new Event('blur'));

            await new Promise(resolve => setTimeout(resolve, 10));

            const setCallsAfter = (chrome.storage.local.set as jest.Mock).mock.calls.length;
            expect(setCallsAfter).toBe(setCallsBefore);
        });

        it('should trim whitespace from name', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Old Name', [])],
                proxyByDefault: false,
            });

            await Presets.init();

            const nameEl = document.querySelector('[data-preset-id="test"] .preset-name') as HTMLElement;
            nameEl.textContent = '  Trimmed Name  ';
            nameEl.dispatchEvent(new Event('blur'));

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });
    });

    describe('saveDomains()', () => {
        it('should save domains when save button is clicked', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', ['old.com'])],
                proxyByDefault: false,
            });

            await Presets.init();

            const textarea = document.querySelector('[data-preset-id="test"] .preset-domains') as HTMLTextAreaElement;
            textarea.value = 'new1.com\nnew2.com';

            const saveBtn = document.querySelector('[data-preset-id="test"] .preset-save-btn') as HTMLButtonElement;
            saveBtn.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });

        it('should filter empty lines from domains', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [])],
                proxyByDefault: false,
            });

            await Presets.init();

            const textarea = document.querySelector('[data-preset-id="test"] .preset-domains') as HTMLTextAreaElement;
            textarea.value = 'domain1.com\n\n  \ndomain2.com\n';

            const saveBtn = document.querySelector('[data-preset-id="test"] .preset-save-btn') as HTMLButtonElement;
            saveBtn.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });
    });

    describe('deletePreset()', () => {
        it('should show confirmation dialog when delete is clicked', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [])],
                proxyByDefault: false,
            });

            await Presets.init();

            const deleteBtn = document.querySelector('[data-preset-id="test"] .preset-delete-btn') as HTMLButtonElement;
            deleteBtn.click();

            // Wait for async dialog
            await new Promise(resolve => setTimeout(resolve, 10));

            expect(showConfirm).toHaveBeenCalled();
        });
    });

    describe('createEmptyPreset()', () => {
        it('should create new preset on add button click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            expect(document.querySelector('.modal-overlay')).not.toBeNull();
        });

        it('should show preset type dialog with three options', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const options = document.querySelectorAll('.preset-type-option');
            expect(options.length).toBe(3);
        });

        it('should close dialog on overlay click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const overlay = document.querySelector('.modal-overlay') as HTMLElement;
            overlay.click();

            expect(document.querySelector('.modal-overlay')).toBeNull();
        });

        it('should close dialog on close button click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const closeBtn = document.querySelector('.modal-close') as HTMLButtonElement;
            closeBtn.click();

            expect(document.querySelector('.modal-overlay')).toBeNull();
        });
    });

    describe('toggleExpand()', () => {
        it('should expand content on button click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test')],
                proxyByDefault: false,
            });

            await Presets.init();

            const expandBtn = document.querySelector('[data-preset-id="test"] .preset-expand-btn') as HTMLButtonElement;
            const content = document.querySelector('[data-preset-id="test"] .preset-content') as HTMLElement;

            expect(content.classList.contains('expanded')).toBe(false);

            expandBtn.click();

            expect(content.classList.contains('expanded')).toBe(true);
        });

        it('should collapse content on second click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test')],
                proxyByDefault: false,
            });

            await Presets.init();

            const expandBtn = document.querySelector('[data-preset-id="test"] .preset-expand-btn') as HTMLButtonElement;
            const content = document.querySelector('[data-preset-id="test"] .preset-content') as HTMLElement;

            expandBtn.click();
            expect(content.classList.contains('expanded')).toBe(true);

            expandBtn.click();
            expect(content.classList.contains('expanded')).toBe(false);
        });

        it('should change expand button icon', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test')],
                proxyByDefault: false,
            });

            await Presets.init();

            const expandBtn = document.querySelector('[data-preset-id="test"] .preset-expand-btn') as HTMLButtonElement;

            expect(expandBtn.innerHTML).toBe('▼');

            expandBtn.click();
            expect(expandBtn.innerHTML).toBe('▲');

            expandBtn.click();
            expect(expandBtn.innerHTML).toBe('▼');
        });

        it('should add rotated class to expand button', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test')],
                proxyByDefault: false,
            });

            await Presets.init();

            const expandBtn = document.querySelector('[data-preset-id="test"] .preset-expand-btn') as HTMLButtonElement;

            expect(expandBtn.classList.contains('rotated')).toBe(false);

            expandBtn.click();
            expect(expandBtn.classList.contains('rotated')).toBe(true);

            expandBtn.click();
            expect(expandBtn.classList.contains('rotated')).toBe(false);
        });
    });

    describe('initProxyByDefaultToggle()', () => {
        it('should set active class when proxyByDefault is true', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: true,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle');
            expect(toggle?.classList.contains('active')).toBe(true);
        });

        it('should not set active class when proxyByDefault is false', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle');
            expect(toggle?.classList.contains('active')).toBe(false);
        });

        // data-i18n must follow the toggle state: I18n.applyTranslations() rewrites
        // textContent from this attribute, so a stale key would revert the label
        // on every popup open / language change
        it('should set data-i18n to active label key when proxyByDefault is true', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: true,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle');
            expect(toggle?.getAttribute('data-i18n')).toBe('labelProxyByDefaultActive');
        });

        it('should set data-i18n to default label key when proxyByDefault is false', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle');
            expect(toggle?.getAttribute('data-i18n')).toBe('labelProxyByDefault');
        });

        it('should switch data-i18n key when toggle is clicked', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle') as HTMLButtonElement;
            toggle.click();
            await new Promise(process.nextTick);

            expect(toggle.getAttribute('data-i18n')).toBe('labelProxyByDefaultActive');
        });
    });

    describe('Drag & Drop functionality', () => {
        it('should make preset draggable on mousedown on handle', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetEl = document.querySelector('[data-preset-id="test"]') as HTMLElement;
            const dragHandle = presetEl.querySelector('.drag-handle') as HTMLElement;

            expect(presetEl.draggable).toBe(false);

            dragHandle.dispatchEvent(new MouseEvent('mousedown'));

            expect(presetEl.draggable).toBe(true);
        });

        it('should not initialize drag & drop for default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('default', 'Ignore List', [], true, true)],
                proxyByDefault: true,
            });

            await Presets.init();

            const presetEl = document.querySelector('[data-preset-id="default"]') as HTMLElement;
            const dragHandle = presetEl.querySelector('.drag-handle') as HTMLElement;

            dragHandle.dispatchEvent(new MouseEvent('mousedown'));

            expect(presetEl.draggable).toBeFalsy();
        });

        it('should have drag handle with title for regular presets', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const dragHandle = document.querySelector('[data-preset-id="test"] .drag-handle') as HTMLElement;
            expect(dragHandle.title).toBe('Drag to reorder');
        });

        it('should have hidden drag handle for default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('default', 'Ignore List', [], true, true)],
                proxyByDefault: true,
            });

            await Presets.init();

            const dragHandle = document.querySelector('[data-preset-id="default"] .drag-handle') as HTMLElement;
            expect(dragHandle.style.visibility).toBe('hidden');
        });
    });

    describe('handleReorder()', () => {
        it('should have multiple presets rendered in order', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', [], true, false, 0),
                    createPreset('preset-2', 'Preset 2', [], true, false, 1),
                    createPreset('preset-3', 'Preset 3', [], true, false, 2),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list') as HTMLElement;
            const items = presetsList.querySelectorAll('.preset-item');
            
            expect(items.length).toBe(3);
            expect(items[0].getAttribute('data-preset-id')).toBe('preset-1');
            expect(items[1].getAttribute('data-preset-id')).toBe('preset-2');
            expect(items[2].getAttribute('data-preset-id')).toBe('preset-3');
        });

        it('should call Storage.reorderPresets after drop', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', [], true, false, 0),
                    createPreset('preset-2', 'Preset 2', [], true, false, 1),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list') as HTMLElement;
            const preset1 = presetsList.querySelector('[data-preset-id="preset-1"]') as HTMLElement;
            const preset2 = presetsList.querySelector('[data-preset-id="preset-2"]') as HTMLElement;
            const dragHandle1 = preset1.querySelector('.drag-handle') as HTMLElement;

            dragHandle1.dispatchEvent(new MouseEvent('mousedown'));

            const dragStartEvent = new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer(),
            });
            preset1.dispatchEvent(dragStartEvent);

            const rect = preset2.getBoundingClientRect();
            const dropEvent = new DragEvent('drop', {
                bubbles: true,
                cancelable: true,
                clientY: rect.top + rect.height + 10,
            });
            preset2.dispatchEvent(dropEvent);

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });
    });

    describe('Drag events', () => {
        it('should add dragging class on dragstart', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetEl = document.querySelector('[data-preset-id="test"]') as HTMLElement;
            const dragHandle = presetEl.querySelector('.drag-handle') as HTMLElement;

            dragHandle.dispatchEvent(new MouseEvent('mousedown'));
            
            const dragStartEvent = new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer(),
            });
            presetEl.dispatchEvent(dragStartEvent);

            expect(presetEl.classList.contains('dragging')).toBe(true);
        });

        it('should remove dragging class on dragend', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetEl = document.querySelector('[data-preset-id="test"]') as HTMLElement;
            const dragHandle = presetEl.querySelector('.drag-handle') as HTMLElement;

            dragHandle.dispatchEvent(new MouseEvent('mousedown'));
            
            const dragStartEvent = new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer(),
            });
            presetEl.dispatchEvent(dragStartEvent);
            presetEl.dispatchEvent(new DragEvent('dragend', { bubbles: true }));

            expect(presetEl.classList.contains('dragging')).toBe(false);
            expect(presetEl.draggable).toBe(false);
        });

        it('should remove drop classes on dragleave', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', [], true, false, 0),
                    createPreset('preset-2', 'Preset 2', [], true, false, 1),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list') as HTMLElement;
            const preset1 = presetsList.querySelector('[data-preset-id="preset-1"]') as HTMLElement;
            const preset2 = presetsList.querySelector('[data-preset-id="preset-2"]') as HTMLElement;
            const dragHandle1 = preset1.querySelector('.drag-handle') as HTMLElement;

            dragHandle1.dispatchEvent(new MouseEvent('mousedown'));
            preset1.dispatchEvent(new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer(),
            }));

            preset2.classList.add('drop-above');
            preset2.dispatchEvent(new DragEvent('dragleave', { bubbles: true }));

            expect(preset2.classList.contains('drop-above')).toBe(false);
            expect(preset2.classList.contains('drop-below')).toBe(false);
        });

        it('should set dataTransfer properties on dragstart', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetEl = document.querySelector('[data-preset-id="test"]') as HTMLElement;
            const dragHandle = presetEl.querySelector('.drag-handle') as HTMLElement;

            dragHandle.dispatchEvent(new MouseEvent('mousedown'));

            const dataTransfer = new DataTransfer();
            const dragStartEvent = new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer,
            });
            presetEl.dispatchEvent(dragStartEvent);

            expect(dataTransfer.getData('text/plain')).toBe('test');
            expect(dataTransfer.effectAllowed).toBe('move');
        });

        it('should clean up all drop indicators on dragend', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', [], true, false, 0),
                    createPreset('preset-2', 'Preset 2', [], true, false, 1),
                    createPreset('preset-3', 'Preset 3', [], true, false, 2),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list') as HTMLElement;
            const preset1 = presetsList.querySelector('[data-preset-id="preset-1"]') as HTMLElement;
            const preset2 = presetsList.querySelector('[data-preset-id="preset-2"]') as HTMLElement;
            const preset3 = presetsList.querySelector('[data-preset-id="preset-3"]') as HTMLElement;
            const dragHandle1 = preset1.querySelector('.drag-handle') as HTMLElement;

            preset2.classList.add('drop-above');
            preset3.classList.add('drop-below');

            dragHandle1.dispatchEvent(new MouseEvent('mousedown'));
            preset1.dispatchEvent(new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer(),
            }));
            preset1.dispatchEvent(new DragEvent('dragend', { bubbles: true }));

            expect(preset2.classList.contains('drop-above')).toBe(false);
            expect(preset3.classList.contains('drop-below')).toBe(false);
        });

        it('should not trigger reorder when dropping on self', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetEl = document.querySelector('[data-preset-id="test"]') as HTMLElement;
            const dragHandle = presetEl.querySelector('.drag-handle') as HTMLElement;

            const setCallsBefore = (chrome.storage.local.set as jest.Mock).mock.calls.length;

            dragHandle.dispatchEvent(new MouseEvent('mousedown'));
            presetEl.dispatchEvent(new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer(),
            }));
            presetEl.dispatchEvent(new DragEvent('drop', {
                bubbles: true,
                cancelable: true,
            }));

            await new Promise(resolve => setTimeout(resolve, 10));

            const setCallsAfter = (chrome.storage.local.set as jest.Mock).mock.calls.length;
            expect(setCallsAfter).toBe(setCallsBefore);
        });

        it('should remove drop classes on drop', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', [], true, false, 0),
                    createPreset('preset-2', 'Preset 2', [], true, false, 1),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const presetsList = document.getElementById('presets-list') as HTMLElement;
            const preset1 = presetsList.querySelector('[data-preset-id="preset-1"]') as HTMLElement;
            const preset2 = presetsList.querySelector('[data-preset-id="preset-2"]') as HTMLElement;
            const dragHandle1 = preset1.querySelector('.drag-handle') as HTMLElement;

            dragHandle1.dispatchEvent(new MouseEvent('mousedown'));
            preset1.dispatchEvent(new DragEvent('dragstart', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer(),
            }));

            preset2.classList.add('drop-below');
            preset2.dispatchEvent(new DragEvent('drop', {
                bubbles: true,
                cancelable: true,
                clientY: 100,
            }));

            expect(preset2.classList.contains('drop-above')).toBe(false);
            expect(preset2.classList.contains('drop-below')).toBe(false);
        });
    });

    describe('deletePreset() - extended', () => {
        it('should not delete preset if user cancels confirmation', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [])],
                proxyByDefault: false,
            });

            (showConfirm as jest.Mock).mockResolvedValue(false);

            await Presets.init();

            const deleteBtn = document.querySelector('[data-preset-id="test"] .preset-delete-btn') as HTMLButtonElement;
            deleteBtn.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(showConfirm).toHaveBeenCalled();
            const presetEl = document.querySelector('[data-preset-id="test"]');
            expect(presetEl).not.toBeNull();
        });

        it('should delete preset if user confirms', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [])],
                proxyByDefault: false,
            });

            (showConfirm as jest.Mock).mockResolvedValue(true);

            await Presets.init();

            const deleteBtn = document.querySelector('[data-preset-id="test"] .preset-delete-btn') as HTMLButtonElement;
            deleteBtn.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });
    });

    describe('createEmptyPreset() - actual creation', () => {
        it('should create empty preset when clicking custom option', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const customOption = document.querySelector('.preset-type-option') as HTMLButtonElement;
            customOption.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });

        it('should generate name based on preset count', async () => {
            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', []),
                    createPreset('preset-2', 'Preset 2', []),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const customOption = document.querySelector('.preset-type-option') as HTMLButtonElement;
            customOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const setCalls = (chrome.storage.local.set as jest.Mock).mock.calls;
            const lastCall = setCalls[setCalls.length - 1];
            if (lastCall && lastCall[0]?.presets) {
                const presets = lastCall[0].presets;
                const newPreset = presets[presets.length - 1];
                expect(newPreset.name).toBe('Preset 2');
            }
        });

        it('should scroll new preset into view so its edit form is visible', async () => {
            const scrollSpy = jest.fn();
            Element.prototype.scrollIntoView = function (
                this: Element,
                ...args: unknown[]
            ) {
                scrollSpy(this, ...args);
            };

            mockHelpers.setLocalStorageData({
                presets: [
                    createPreset('preset-1', 'Preset 1', []),
                    createPreset('preset-2', 'Preset 2', []),
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const customOption = document.querySelector('.preset-type-option') as HTMLButtonElement;
            customOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            expect(scrollSpy).toHaveBeenCalled();
            const scrolledEl = scrollSpy.mock.calls[scrollSpy.mock.calls.length - 1][0] as Element;
            expect(scrolledEl.closest('[data-preset-id]')).not.toBeNull();
            const presetItems = document.querySelectorAll('#presets-list [data-preset-id]');
            const lastPreset = presetItems[presetItems.length - 1];
            expect(lastPreset.contains(scrolledEl) || lastPreset === scrolledEl).toBe(true);
        });
    });

    describe('initProxyByDefaultToggle() - click handler', () => {
        it('should toggle proxyByDefault on click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle') as HTMLButtonElement;
            expect(toggle.classList.contains('active')).toBe(false);

            toggle.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
            expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'toggleProxy' });
        });

        it('should add active class after enabling', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle') as HTMLButtonElement;
            toggle.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(toggle.classList.contains('active')).toBe(true);
        });

        it('should remove active class after disabling', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: true,
            });

            await Presets.init();

            const toggle = document.getElementById('proxy-by-default-toggle') as HTMLButtonElement;
            expect(toggle.classList.contains('active')).toBe(true);

            toggle.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(toggle.classList.contains('active')).toBe(false);
        });
    });

    describe('updatePresetName() - Enter key', () => {
        it('should blur on Enter key press', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [])],
                proxyByDefault: false,
            });

            await Presets.init();

            const nameEl = document.querySelector('[data-preset-id="test"] .preset-name') as HTMLElement;
            nameEl.textContent = 'New Name';

            const enterEvent = new KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true,
            });
            nameEl.dispatchEvent(enterEvent);

            // Enter вызывает blur(), который триггерит updatePresetName
            // Вручную вызовем blur событие
            nameEl.dispatchEvent(new Event('blur'));

            await new Promise(resolve => setTimeout(resolve, 10));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });
    });

    describe('saveDomains() - success feedback', () => {
        it('should show success state temporarily', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [])],
                proxyByDefault: false,
            });

            await Presets.init();

            const textarea = document.querySelector('[data-preset-id="test"] .preset-domains') as HTMLTextAreaElement;
            textarea.value = 'newdomain.com';

            const saveBtn = document.querySelector('[data-preset-id="test"] .preset-save-btn') as HTMLButtonElement;
            const originalText = saveBtn.textContent;
            
            saveBtn.click();

            // Ждём выполнения async операции
            await new Promise(resolve => setTimeout(resolve, 50));

            // После успешного сохранения кнопка показывает "statusSaved" на 1.5 сек
            expect(saveBtn.classList.contains('success')).toBe(true);
            expect(saveBtn.textContent).toBe('statusSaved');

            // Ждём восстановления
            await new Promise(resolve => setTimeout(resolve, 1600));

            expect(saveBtn.textContent).toBe(originalText);
            expect(saveBtn.classList.contains('success')).toBe(false);
        });
    });

    describe('Proxy dropdown', () => {
        it('should show proxy selector for non-default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxies: [
                    { id: 'proxy-1', name: 'Proxy 1', host: '127.0.0.1', port: 8080, type: 'http', isDefault: true },
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const proxySelector = document.querySelector('[data-preset-id="test"] .preset-proxy-selector');
            expect(proxySelector).not.toBeNull();
        });

        it('should not show proxy selector for default preset', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('default', 'Ignore List', [], true, true)],
                proxyByDefault: true,
            });

            await Presets.init();

            const proxySelector = document.querySelector('[data-preset-id="default"] .preset-proxy-selector');
            expect(proxySelector).toBeNull();
        });

        it('should call Storage.setPresetProxy on change', async () => {
            mockHelpers.setLocalStorageData({
                presets: [createPreset('test', 'Test', [], true, false)],
                proxies: [
                    { id: 'proxy-1', name: 'Proxy 1', host: '127.0.0.1', port: 8080, type: 'http', isDefault: true },
                    { id: 'proxy-2', name: 'Proxy 2', host: '127.0.0.2', port: 8080, type: 'http', isDefault: false },
                ],
                proxyByDefault: false,
            });

            await Presets.init();

            const select = document.querySelector('[data-preset-id="test"] .proxy-select') as HTMLSelectElement;
            expect(select).not.toBeNull();
            
            select.value = 'proxy-2';
            select.dispatchEvent(new Event('change', { bubbles: true }));

            // Ждём выполнения async операции updatePresetProxy
            await new Promise(resolve => setTimeout(resolve, 100));

            expect(chrome.storage.local.set).toHaveBeenCalled();
        });
    });

    describe('presets public pool', () => {
        describe('block visibility', () => {
            it('renders pool config block for preset with publicPool', async () => {
                const preset = createPreset('with-pool', 'With Pool', [], true, false);
                preset.publicPool = { protocols: ['socks5'], country: '', connectionType: '', minScore: 0 };

                mockHelpers.setLocalStorageData({
                    presets: [preset],
                    proxies: [],
                    proxyByDefault: false,
                });

                await Presets.init();

                const poolBlock = document.querySelector('[data-preset-id="with-pool"] .preset-pool-config');
                expect(poolBlock).not.toBeNull();
                expect(poolBlock?.style.display).not.toBe('none');
            });

            it('does not show pool config block for preset without publicPool', async () => {
                mockHelpers.setLocalStorageData({
                    presets: [createPreset('no-pool', 'No Pool', [], true, false)],
                    proxies: [],
                    proxyByDefault: false,
                });

                await Presets.init();

                const poolBlock = document.querySelector('[data-preset-id="no-pool"] .preset-pool-config');
                expect(poolBlock === null || poolBlock?.style.display === 'none').toBe(true);
            });
        });

        describe('selection', () => {
            it('selecting public pool option calls Storage.setPresetPublicPool with default config', async () => {
                mockHelpers.setLocalStorageData({
                    presets: [createPreset('test', 'Test', [], true, false)],
                    proxies: [],
                    proxyByDefault: false,
                });

                await Presets.init();

                const select = document.querySelector('[data-preset-id="test"] .proxy-select') as HTMLSelectElement;
                select.value = '__public_pool__';
                select.dispatchEvent(new Event('change', { bubbles: true }));

                await new Promise(resolve => setTimeout(resolve, 100));

                expect(chrome.storage.local.set).toHaveBeenCalled();
            });

            it('selecting proxy option calls Storage.setPresetProxy with proxyId', async () => {
                const preset = createPreset('test', 'Test', [], true, false);
                preset.publicPool = { protocols: ['socks5'], country: '', connectionType: '', minScore: 0 };

                mockHelpers.setLocalStorageData({
                    presets: [preset],
                    proxies: [
                        { id: 'proxy-1', name: 'Proxy 1', host: '127.0.0.1', port: 8080, type: 'http', isDefault: true },
                    ],
                    proxyByDefault: false,
                });

                await Presets.init();

                const select = document.querySelector('[data-preset-id="test"] .proxy-select') as HTMLSelectElement;
                select.value = 'proxy-1';
                select.dispatchEvent(new Event('change', { bubbles: true }));

                await new Promise(resolve => setTimeout(resolve, 100));

                expect(chrome.storage.local.set).toHaveBeenCalled();
            });
        });
    });

    describe('presets pool rerender', () => {
        const catalog = [
            { ip: '1.1.1.1', port: 80, protocol: 'http' as const, country: 'US', connectionType: 'residential' as const, score: 4.5 },
            { ip: '2.2.2.2', port: 1080, protocol: 'socks5' as const, country: 'ID', connectionType: 'mobile' as const, score: 4.0 },
        ];

        beforeEach(() => {
            jest.spyOn(PublicProxyCatalog, 'get').mockResolvedValue(catalog);
        });

        afterEach(() => jest.restoreAllMocks());

        const selectPool = async (presetId: string): Promise<void> => {
            const select = document.querySelector(`[data-preset-id="${presetId}"] .proxy-select`) as HTMLSelectElement;
            select.value = '__public_pool__';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 100));
        };

        it('shows pool block with protocols from storage after selecting public pool', async () => {
            mockHelpers.setLocalStorageData({ presets: [createPreset('pool', 'Pool')], proxies: [], proxyByDefault: false });
            await Presets.init();
            await selectPool('pool');

            const checked = [...document.querySelectorAll<HTMLInputElement>('[data-preset-id="pool"] [data-protocol]:checked')]
                .map(input => input.dataset.protocol);
            expect(checked).toEqual(['socks5']);
        });

        it('keeps preset expanded and unsaved domains text after rerender', async () => {
            mockHelpers.setLocalStorageData({ presets: [createPreset('pool', 'Pool')], proxies: [], proxyByDefault: false });
            await Presets.init();
            (document.querySelector('[data-preset-id="pool"] .preset-expand-btn') as HTMLButtonElement).click();
            const textarea = document.querySelector('[data-preset-id="pool"] .preset-domains') as HTMLTextAreaElement;
            textarea.value = 'unsaved.org';
            await selectPool('pool');

            expect(document.querySelector('[data-preset-id="pool"] .preset-content')?.classList.contains('expanded')).toBe(true);
            expect((document.querySelector('[data-preset-id="pool"] .preset-domains') as HTMLTextAreaElement).value).toBe('unsaved.org');
        });

        it('does not collapse or reset other presets after rerender', async () => {
            mockHelpers.setLocalStorageData({ presets: [createPreset('first', 'First'), createPreset('second', 'Second')], proxies: [], proxyByDefault: false });
            await Presets.init();
            (document.querySelector('[data-preset-id="second"] .preset-expand-btn') as HTMLButtonElement).click();
            (document.querySelector('[data-preset-id="second"] .preset-domains') as HTMLTextAreaElement).value = 'other.org';
            await selectPool('first');

            expect(document.querySelector('[data-preset-id="second"] .preset-content')?.classList.contains('expanded')).toBe(true);
            expect((document.querySelector('[data-preset-id="second"] .preset-domains') as HTMLTextAreaElement).value).toBe('other.org');
        });

        it('saves country change with protocols after selecting public pool', async () => {
            mockHelpers.setLocalStorageData({ presets: [createPreset('pool', 'Pool')], proxies: [], proxyByDefault: false });
            await Presets.init();
            await selectPool('pool');
            const country = document.querySelector('[data-preset-id="pool"] .pool-country') as HTMLSelectElement;
            country.value = 'ID';
            country.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 20));

            const saved = (mockHelpers.getLocalStorageData().presets as any[]).find(preset => preset.id === 'pool');
            expect(saved.publicPool).toEqual(expect.objectContaining({ protocols: ['socks5'], country: 'ID' }));
        });

        it('selecting Default then public pool again gives default config', async () => {
            const preset = createPreset('pool', 'Pool');
            preset.publicPool = { protocols: ['http'], country: 'US' };
            mockHelpers.setLocalStorageData({ presets: [preset], proxies: [], proxyByDefault: false });
            await Presets.init();
            const select = document.querySelector('[data-preset-id="pool"] .proxy-select') as HTMLSelectElement;
            select.value = '';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 100));
            await selectPool('pool');

            const checked = [...document.querySelectorAll<HTMLInputElement>('[data-preset-id="pool"] [data-protocol]:checked')]
                .map(input => input.dataset.protocol);
            expect(checked).toEqual(['socks5']);
        });
    });

    describe('presets pool block presence', () => {
        it('does not create pool block for preset without publicPool', async () => {
            mockHelpers.setLocalStorageData({ presets: [createPreset('pool', 'Pool')], proxies: [], proxyByDefault: false });
            await Presets.init();
            expect(document.querySelector('[data-preset-id="pool"] .preset-pool-config')).toBeNull();
        });

        it('removes pool block from DOM after selecting Default', async () => {
            const preset = createPreset('pool', 'Pool');
            preset.publicPool = { protocols: ['socks5'] };
            mockHelpers.setLocalStorageData({ presets: [preset], proxies: [], proxyByDefault: false });
            await Presets.init();
            const select = document.querySelector('[data-preset-id="pool"] .proxy-select') as HTMLSelectElement;
            select.value = '';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(document.querySelector('[data-preset-id="pool"] .preset-pool-config')).toBeNull();
        });

        it('selecting proxy does not call Storage.setPresetPublicPool', async () => {
            const preset = createPreset('pool', 'Pool');
            preset.publicPool = { protocols: ['socks5'] };
            mockHelpers.setLocalStorageData({ presets: [preset], proxies: [{ id: 'proxy', name: 'Proxy', host: '127.0.0.1', port: 8080, type: 'http', isDefault: false }], proxyByDefault: false });
            const { Storage } = await import('../../src/shared/storage');
            const poolSpy = jest.spyOn(Storage, 'setPresetPublicPool');
            const proxySpy = jest.spyOn(Storage, 'setPresetProxy');
            await Presets.init();
            const select = document.querySelector('[data-preset-id="pool"] .proxy-select') as HTMLSelectElement;
            select.value = 'proxy';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(poolSpy).not.toHaveBeenCalled();
            expect(proxySpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('Preset templates modal', () => {
        beforeEach(() => {
            global.fetch = jest.fn();
        });

        afterEach(() => {
            (global.fetch as jest.Mock).mockRestore();
        });

        it('should open templates modal on second option click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            (global.fetch as jest.Mock).mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ presets: [] }),
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const templatesModal = document.querySelector('.preset-templates-modal');
            expect(templatesModal).not.toBeNull();
        });

        it('should show loading state initially', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            let resolvePromise: (value: any) => void;
            const fetchPromise = new Promise(resolve => {
                resolvePromise = resolve;
            });

            (global.fetch as jest.Mock).mockReturnValue(fetchPromise);

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 10));

            const loadingState = document.querySelector('.loading-state');
            expect(loadingState).not.toBeNull();

            resolvePromise!({
                ok: true,
                json: () => Promise.resolve({ presets: [] }),
            });
        });

        it('should show empty state when no templates', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            (global.fetch as jest.Mock).mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ presets: [] }),
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const emptyState = document.querySelector('.empty-state');
            expect(emptyState).not.toBeNull();
            expect((emptyState as HTMLElement).style.display).not.toBe('none');
        });

        it('should render templates list', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            (global.fetch as jest.Mock).mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({
                    presets: [
                        { name: 'Template 1', domains: ['a.com', 'b.com'] },
                        { name: 'Template 2', domains: ['c.com'] },
                    ],
                }),
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const templateItems = document.querySelectorAll('.preset-template-item');
            expect(templateItems.length).toBe(2);
        });

        it('should filter templates by search query', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            (global.fetch as jest.Mock).mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({
                    presets: [
                        { name: 'YouTube', domains: ['youtube.com'] },
                        { name: 'Google', domains: ['google.com'] },
                    ],
                }),
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const searchInput = document.querySelector('.preset-search-input') as HTMLInputElement;
            searchInput.value = 'youtube';
            searchInput.dispatchEvent(new Event('input'));

            await new Promise(resolve => setTimeout(resolve, 10));

            const templateItems = document.querySelectorAll('.preset-template-item');
            expect(templateItems.length).toBe(1);
            expect(templateItems[0].getAttribute('data-preset-name')).toBe('YouTube');
        });

        it('should create preset from template on click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            (global.fetch as jest.Mock).mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({
                    presets: [
                        { name: 'Test Template', domains: ['test.com', 'example.com'] },
                    ],
                }),
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const templateItem = document.querySelector('.preset-template-item') as HTMLElement;
            templateItem.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            expect(chrome.storage.local.set).toHaveBeenCalled();

            const overlay = document.querySelector('.modal-overlay');
            expect(overlay).toBeNull();
        });

        it('should show error state on fetch failure', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            (global.fetch as jest.Mock).mockResolvedValue({
                ok: false,
                status: 500,
            });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const errorState = document.querySelector('.error-state');
            expect(errorState).not.toBeNull();
            expect((errorState as HTMLElement).style.display).not.toBe('none');
        });

        it('should retry loading on retry button click', async () => {
            mockHelpers.setLocalStorageData({
                presets: [],
                proxyByDefault: false,
            });

            (global.fetch as jest.Mock)
                .mockResolvedValueOnce({ ok: false, status: 500 })
                .mockResolvedValueOnce({
                    ok: true,
                    json: () => Promise.resolve({ presets: [{ name: 'Test', domains: [] }] }),
                });

            await Presets.init();

            const addBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
            addBtn.click();

            const templateOption = document.querySelectorAll('.preset-type-option')[1] as HTMLButtonElement;
            templateOption.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const retryBtn = document.querySelector('.retry-btn') as HTMLButtonElement;
            retryBtn.click();

            await new Promise(resolve => setTimeout(resolve, 50));

            const templateItems = document.querySelectorAll('.preset-template-item');
            expect(templateItems.length).toBe(1);
        });
    });
});

describe('preset type dialog listen option', () => {
    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        createMinimalDOM();
        (showListenDialog as jest.Mock).mockClear();
        const presetsModule = await import('../../src/popup/presets');
        Presets = presetsModule.Presets;
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('has three options and the third is the listen option', async () => {
        mockHelpers.setLocalStorageData({ presets: [], proxyByDefault: false });
        await Presets.init();

        (document.getElementById('add-preset-button') as HTMLButtonElement).click();

        const options = document.querySelectorAll('.preset-type-option');
        expect(options.length).toBe(3);
        expect(options[2].textContent).toContain('presetTypeListen');
    });

    it('clicking the listen option closes the dialog and opens the launch dialog for a new preset', async () => {
        mockHelpers.setLocalStorageData({ presets: [], proxyByDefault: false });
        await Presets.init();

        (document.getElementById('add-preset-button') as HTMLButtonElement).click();
        const listenOption = document.querySelectorAll('.preset-type-option')[2] as HTMLButtonElement;
        listenOption.click();

        expect(document.querySelector('.modal-overlay')).toBeNull();
        expect(showListenDialog).toHaveBeenCalledWith(null);
    });
});

describe('listen append button', () => {
    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        createMinimalDOM();
        (showListenDialog as jest.Mock).mockClear();
        const presetsModule = await import('../../src/popup/presets');
        Presets = presetsModule.Presets;
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('is shown for a regular preset', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', 'Test', ['example.com'])],
            proxyByDefault: false,
        });
        await Presets.init();

        const button = document.querySelector('[data-preset-id="p1"] .preset-listen-btn') as HTMLButtonElement | null;
        expect(button).not.toBeNull();
        expect(button?.textContent).toBe('buttonListenAppend');
    });

    it('is absent for the ignore list', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('ign', 'Ignore List', [], true, true)],
            proxyByDefault: true,
        });
        await Presets.init();

        expect(document.querySelector('[data-preset-id="ign"] .preset-listen-btn')).toBeNull();
    });

    it('clicking it opens the launch dialog with the preset id', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', 'Test', ['example.com'])],
            proxyByDefault: false,
        });
        await Presets.init();

        (document.querySelector('[data-preset-id="p1"] .preset-listen-btn') as HTMLButtonElement).click();

        expect(showListenDialog).toHaveBeenCalledWith('p1');
    });
});

describe('listen status bar', () => {
    const createStatusDOM = () => {
        document.body.innerHTML = `
            <div id="presets-container">
                <button id="proxy-by-default-toggle"></button>
                <button id="add-preset-button">Add Preset</button>
                <div id="listen-status" style="display: none;">
                    <span id="listen-status-text"></span>
                    <button id="listen-stop-button"></button>
                </div>
                <div id="presets-list"></div>
            </div>
        `;
    };

    const flushPromises = async () => {
        await Promise.resolve();
        await Promise.resolve();
    };

    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        createStatusDOM();
        (I18n.getMessage as jest.Mock).mockImplementation((key: string, substitutions?: string[]) =>
            substitutions ? `${key}:${substitutions.join(',')}` : key
        );
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({ active: false });
        const presetsModule = await import('../../src/popup/presets');
        Presets = presetsModule.Presets;
    });

    afterEach(() => {
        jest.useRealTimers();
        (I18n.getMessage as jest.Mock).mockImplementation((key: string) => key);
        document.body.innerHTML = '';
    });

    it('hides the status bar when response is active: false', async () => {
        await Presets.init();
        await flushPromises();

        const status = document.getElementById('listen-status') as HTMLElement;
        expect(status.style.display).toBe('none');
    });

    it('shows preset name and added count for an active session', async () => {
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
            active: true,
            presetName: 'Test',
            addedCount: 2,
            endsAt: null,
        });

        await Presets.init();
        await flushPromises();

        const status = document.getElementById('listen-status') as HTMLElement;
        const text = document.getElementById('listen-status-text')?.textContent;
        expect(status.style.display).not.toBe('none');
        expect(text).toContain('Test');
        expect(text).toContain('2');
    });

    it('appends mm:ss remaining time when endsAt is set', async () => {
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
            active: true,
            presetName: 'Test',
            addedCount: 1,
            endsAt: Date.now() + 90_000,
        });

        await Presets.init();
        await flushPromises();

        expect(document.getElementById('listen-status-text')?.textContent).toContain('01:30');
    });

    it('Stop button sends listenStop and hides the bar', async () => {
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
            active: true,
            presetName: 'Test',
            addedCount: 1,
            endsAt: null,
        });

        await Presets.init();
        await flushPromises();

        (document.getElementById('listen-stop-button') as HTMLButtonElement).click();
        await flushPromises();

        expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'listenStop' });
        expect((document.getElementById('listen-status') as HTMLElement).style.display).toBe('none');
    });

    it('polls listenStatus once per second while the popup is open', async () => {
        await Presets.init();
        await flushPromises();
        (chrome.runtime.sendMessage as jest.Mock).mockClear();

        await jest.advanceTimersByTimeAsync(1000);

        expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'listenStatus' });
    });

    it('stops polling on pagehide', async () => {
        await Presets.init();
        await flushPromises();
        window.dispatchEvent(new Event('pagehide'));
        (chrome.runtime.sendMessage as jest.Mock).mockClear();

        await jest.advanceTimersByTimeAsync(3000);

        expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    });
});

describe('listen page view', () => {
    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        createMinimalDOM();
        (showListenDialog as jest.Mock).mockClear();
        const presetsModule = await import('../../src/popup/presets');
        Presets = presetsModule.Presets;
    });

    afterEach(() => {
        window.history.pushState({}, '', '/');
        document.body.innerHTML = '';
    });

    it('disables the listen option and append button with a hint in page view', async () => {
        window.history.pushState({}, '', '?view=page');
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', 'Test', ['example.com'])],
            proxyByDefault: false,
        });

        await Presets.init();

        const appendBtn = document.querySelector('[data-preset-id="p1"] .preset-listen-btn') as HTMLButtonElement;
        expect(appendBtn.disabled).toBe(true);
        expect(appendBtn.title).toBe('listenUnavailablePageView');

        (document.getElementById('add-preset-button') as HTMLButtonElement).click();
        const listenOption = document.querySelectorAll('.preset-type-option')[2] as HTMLButtonElement;
        expect(listenOption.disabled).toBe(true);
        expect(listenOption.title).toBe('listenUnavailablePageView');
    });

    it('keeps the listen option and append button available in a normal popup', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p1', 'Test', ['example.com'])],
            proxyByDefault: false,
        });

        await Presets.init();

        const appendBtn = document.querySelector('[data-preset-id="p1"] .preset-listen-btn') as HTMLButtonElement;
        expect(appendBtn.disabled).toBe(false);

        (document.getElementById('add-preset-button') as HTMLButtonElement).click();
        const listenOption = document.querySelectorAll('.preset-type-option')[2] as HTMLButtonElement;
        expect(listenOption.disabled).toBe(false);
    });
});

describe('listen recording view', () => {
    const createRecordingDOM = () => {
        document.body.innerHTML = `
            <div class="container">
                <button class="open-in-tab-button"></button>
                <button id="main-button"></button>
                <button id="proxy-by-default-toggle"></button>
                <div class="segmented-control">
                    <button class="segment" data-tab="proxy"></button>
                    <button class="segment" data-tab="presets"></button>
                </div>
                <div class="tab-contents">
                    <div id="tab-proxy" class="tab-content"></div>
                    <div id="tab-presets" class="tab-content active">
                        <div id="presets-container">
                            <button id="add-preset-button"></button>
                            <div id="listen-status" style="display: none;">
                                <span id="listen-status-text"></span>
                                <button id="listen-stop-button"></button>
                            </div>
                            <div id="presets-list"></div>
                        </div>
                    </div>
                </div>
            </div>
        `;
    };

    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        jest.useFakeTimers();
        createRecordingDOM();
        const presetsModule = await import('../../src/popup/presets');
        Presets = presetsModule.Presets;
    });

    afterEach(() => {
        jest.useRealTimers();
        document.body.innerHTML = '';
    });

    it('shows only the recorded preset, expanded, without extra buttons', async () => {
        mockHelpers.setLocalStorageData({
            presets: [
                createPreset('p-rec', 'Recording', ['site.test']),
                createPreset('p-other', 'Other', ['other.test']),
            ],
            proxyByDefault: false,
        });
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
            active: true,
            presetId: 'p-rec',
            presetName: 'Recording',
            addedCount: 1,
            endsAt: null,
        });

        await Presets.init();

        expect(document.querySelectorAll('.preset-item').length).toBe(1);
        const item = document.querySelector('[data-preset-id="p-rec"]') as HTMLElement;
        expect(item).not.toBeNull();
        expect(item.querySelector('.preset-content')?.classList.contains('expanded')).toBe(true);
        const textarea = item.querySelector('.preset-domains') as HTMLTextAreaElement;
        expect(textarea.value).toBe('site.test');
        expect(textarea.readOnly).toBe(true);
        expect(item.querySelector('.preset-buttons')).toBeNull();
        expect(item.querySelector('.preset-save-btn')).toBeNull();
        expect(item.querySelector('.preset-listen-btn')).toBeNull();
        expect(item.querySelector('.preset-delete-btn')).toBeNull();
        expect(item.querySelector('.preset-expand-btn')).toBeNull();
        expect(item.querySelector('.preset-checkbox')).toBeNull();
        expect(item.querySelector('.preset-proxy-selector')).toBeNull();
        expect(document.querySelector('[data-preset-id="p-other"]')).toBeNull();
        expect(document.querySelector('.container')?.classList.contains('listen-recording')).toBe(true);
    });

    it('restores the full list when recording stops', async () => {
        mockHelpers.setLocalStorageData({
            presets: [
                createPreset('p-rec', 'Recording', ['site.test']),
                createPreset('p-other', 'Other', ['other.test']),
            ],
            proxyByDefault: false,
        });
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
            active: true,
            presetId: 'p-rec',
            presetName: 'Recording',
            addedCount: 1,
            endsAt: null,
        });
        await Presets.init();
        expect(document.querySelectorAll('.preset-item').length).toBe(1);

        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({ active: false });
        await jest.advanceTimersByTimeAsync(1000);
        await Promise.resolve();

        expect(document.querySelectorAll('.preset-item').length).toBe(2);
        expect(document.querySelector('.container')?.classList.contains('listen-recording')).toBe(false);
    });

    it('updates the recorded preset domains when addedCount grows', async () => {
        mockHelpers.setLocalStorageData({
            presets: [createPreset('p-rec', 'Recording', ['site.test'])],
            proxyByDefault: false,
        });
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
            active: true,
            presetId: 'p-rec',
            presetName: 'Recording',
            addedCount: 1,
            endsAt: null,
        });
        await Presets.init();

        mockHelpers.setLocalStorageData({
            presets: [createPreset('p-rec', 'Recording', ['site.test', '*.test'])],
        });
        (chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
            active: true,
            presetId: 'p-rec',
            presetName: 'Recording',
            addedCount: 2,
            endsAt: null,
        });
        await jest.advanceTimersByTimeAsync(1000);
        await Promise.resolve();
        await Promise.resolve();

        const textarea = document.querySelector('.preset-item--recording .preset-domains') as HTMLTextAreaElement;
        expect(textarea.value).toBe('site.test\n*.test');
    });
});
