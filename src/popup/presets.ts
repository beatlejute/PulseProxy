import { Storage } from '../shared/storage';
import { I18n } from '../shared/i18n';
import { ListenConfig } from '../shared/constants';
import { Preset, PresetTemplate, ProxyServer } from '../types';
import { adjustContainerHeight } from './dom-utils';
import { showAlert, showConfirm } from './dialog';
import { showPresetTypeDialog, showPresetTemplatesModal } from './preset-dialogs';
import { showListenDialog } from './listen-dialog';
import { isPageView } from './view-mode';
import { Tabs } from './tabs';
import { PresetDragController } from './preset-drag';
import { createProxyDropdown, PresetProxySelection } from './preset-proxy-dropdown';
import { createPublicPoolConfigBlock } from './preset-public-pool-config';

interface ListenStatusState {
    active: boolean;
    presetId?: string;
    presetName?: string;
    addedCount?: number;
    endsAt?: number | null;
}

class PresetsService {
    private container: HTMLElement | null = null;
    private presetsListEl: HTMLElement | null = null;
    private addPresetBtn: HTMLButtonElement | null = null;
    private proxyByDefaultToggle: HTMLButtonElement | null = null;
    private proxyByDefault: boolean = false;
    private listenStatusEl: HTMLElement | null = null;
    private listenStatusTextEl: HTMLElement | null = null;
    private listenStopBtn: HTMLButtonElement | null = null;
    private listenPollTimer: ReturnType<typeof setInterval> | null = null;
    private listenPageHideHandler: (() => void) | null = null;
    private recordingPresetId: string | null = null;
    private recordingAddedCount: number = -1;
    private readonly dragController = new PresetDragController();

    async init(): Promise<void> {
        this.stopListenStatusPolling();
        this.container = document.getElementById('presets-container');
        this.presetsListEl = document.getElementById('presets-list');
        this.addPresetBtn = document.getElementById('add-preset-button') as HTMLButtonElement;
        this.proxyByDefaultToggle = document.getElementById('proxy-by-default-toggle') as HTMLButtonElement;
        this.listenStatusEl = document.getElementById('listen-status');
        this.listenStatusTextEl = document.getElementById('listen-status-text');
        this.listenStopBtn = document.getElementById('listen-stop-button') as HTMLButtonElement | null;
        this.recordingPresetId = null;
        this.recordingAddedCount = -1;

        if (this.addPresetBtn) {
            this.addPresetBtn.addEventListener('click', () => this.addNewPreset());
        }
        if (this.listenStopBtn) {
            this.listenStopBtn.addEventListener('click', () => {
                void this.stopListeningFromStatus();
            });
        }

        await this.refreshListenStatus();
        this.startListenStatusPolling();

        await this.initProxyByDefaultToggle();
        await this.render();
    }

    private async initProxyByDefaultToggle(): Promise<void> {
        if (!this.proxyByDefaultToggle) return;

        this.proxyByDefault = await Storage.getProxyByDefault();
        this.updateToggleState();

        this.proxyByDefaultToggle.addEventListener('click', async () => {
            const enabled = !this.proxyByDefault;

            try {
                await Storage.setProxyByDefault(enabled);
                this.proxyByDefault = enabled;
                this.updateToggleState();
                console.log('Presets: Proxy by default', enabled ? 'enabled' : 'disabled');

                await this.render();

                chrome.runtime.sendMessage({ action: 'toggleProxy' });
            } catch (error) {
                console.error('Presets: Failed to change proxy by default:', error);
            }
        });
    }

    private updateToggleState(): void {
        if (!this.proxyByDefaultToggle) return;

        // data-i18n must match the state-specific key: I18n.applyTranslations()
        // rewrites textContent from this attribute (on popup init and language
        // change), so a stale key would revert the label
        const labelKey = this.proxyByDefault ? 'labelProxyByDefaultActive' : 'labelProxyByDefault';
        this.proxyByDefaultToggle.classList.toggle('active', this.proxyByDefault);
        this.proxyByDefaultToggle.setAttribute('data-i18n', labelKey);
        this.proxyByDefaultToggle.textContent = I18n.getMessage(labelKey);
    }

    async render(): Promise<void> {
        if (!this.presetsListEl) return;

        const recordingId = this.recordingPresetId;
        document.querySelector('.container')?.classList.toggle('listen-recording', recordingId !== null);

        const presets = await Storage.getPresets();
        const proxies = await Storage.getProxies();
        console.log('Presets: Rendering presets:', presets);

        // DocumentFragment для batch DOM-обновлений (устраняет layout thrashing)
        const fragment = document.createDocumentFragment();

        for (const preset of presets) {
            if (recordingId !== null && preset.id !== recordingId) continue;
            if (preset.isDefault && !this.proxyByDefault) {
                console.log('Presets: Skipping Ignore List preset (proxyByDefault is false)');
                continue;
            }

            console.log('Presets: Creating element for preset:', preset.id, 'name:', preset.name);
            const presetEl = await this.createPresetElement(preset, proxies, recordingId !== null && preset.id === recordingId);
            fragment.appendChild(presetEl);
        }

        this.presetsListEl.replaceChildren(fragment);
    }

    private async createPresetElement(
        preset: Preset,
        proxies: ProxyServer[],
        isRecordingView = false
    ): Promise<HTMLElement> {
        const presetEl = document.createElement('div');
        presetEl.className = `preset-item${isRecordingView ? ' preset-item--recording' : ''}`;
        presetEl.setAttribute('data-preset-id', preset.id);

        const dragHandle = document.createElement('div');
        dragHandle.className = 'drag-handle';
        if (preset.isDefault) {
            dragHandle.style.visibility = 'hidden';
            dragHandle.style.cursor = 'default';
        } else {
            dragHandle.title = 'Drag to reorder';
        }

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'preset-checkbox';
        checkbox.checked = preset.enabled;
        checkbox.addEventListener('change', () => this.togglePreset(preset.id, checkbox.checked));

        const header = document.createElement('div');
        header.className = 'preset-header';

        const nameContainer = document.createElement('div');
        nameContainer.className = 'preset-name-container';

        const nameEl = document.createElement('span');
        nameEl.className = 'preset-name';
        if (preset.isDefault) {
            nameEl.textContent = I18n.getMessage('ignoreListName');
        } else {
            nameEl.textContent = preset.name || 'Preset';
        }
        console.log('Presets: nameEl.textContent =', nameEl.textContent);

        if (preset.isDefault || isRecordingView) {
            nameContainer.appendChild(nameEl);
        } else {
            nameEl.contentEditable = 'true';
            nameEl.addEventListener('blur', () => this.updatePresetName(preset.id, nameEl.textContent || ''));
            nameEl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    nameEl.blur();
                }
            });
            nameContainer.appendChild(nameEl);
        }

        const expandBtn = document.createElement('button');
        expandBtn.className = 'preset-expand-btn';
        expandBtn.textContent = '▼';
        expandBtn.addEventListener('click', () => this.toggleExpand(presetEl, expandBtn));

        header.appendChild(nameContainer);
        if (!isRecordingView) {
            header.appendChild(expandBtn);
        }

        const content = document.createElement('div');
        content.className = `preset-content${isRecordingView ? ' expanded' : ''}`;

        const textarea = document.createElement('textarea');
        textarea.className = 'preset-domains';
        textarea.value = preset.domains.join('\n');
        textarea.readOnly = isRecordingView;
        textarea.placeholder = preset.isDefault
            ? I18n.getMessage('placeholderIgnoreList')
            : I18n.getMessage('placeholderDomain');

        let buttonsRow: HTMLDivElement | null = null;
        if (!isRecordingView) {
            buttonsRow = document.createElement('div');
            buttonsRow.className = 'preset-buttons';

            const saveBtn = document.createElement('button');
            saveBtn.className = 'save-button preset-save-btn';
            saveBtn.textContent = I18n.getMessage('buttonSaveDomains');
            saveBtn.addEventListener('click', () => this.saveDomains(preset.id, textarea, saveBtn));

            buttonsRow.appendChild(saveBtn);

            if (!preset.isDefault) {
                const listenBtn = document.createElement('button');
                listenBtn.className = 'secondary-button preset-listen-btn';
                listenBtn.textContent = I18n.getMessage('buttonListenAppend');
                if (isPageView()) {
                    listenBtn.disabled = true;
                    listenBtn.title = I18n.getMessage('listenUnavailablePageView');
                } else {
                    listenBtn.addEventListener('click', () => showListenDialog(preset.id));
                }
                buttonsRow.appendChild(listenBtn);

                const deleteBtn = document.createElement('button');
                deleteBtn.className = 'delete-button preset-delete-btn';
                deleteBtn.textContent = '🗑️';
                deleteBtn.title = I18n.getMessage('buttonDeletePreset');
                deleteBtn.addEventListener('click', () => this.deletePreset(preset.id));
                buttonsRow.appendChild(deleteBtn);
            }
        }

        if (!preset.isDefault && !isRecordingView) {
            const proxySelector = await createProxyDropdown(preset, proxies, async (selection: PresetProxySelection) => {
                if (selection.publicPool !== null) {
                    await Storage.setPresetPublicPool(preset.id, selection.publicPool);
                } else {
                    await Storage.setPresetProxy(preset.id, selection.proxyId);
                }

                if (!presetEl.parentElement) return;

                const freshPreset = (await Storage.getPresets()).find(item => item.id === preset.id);
                if (!freshPreset) return;

                const freshProxies = await Storage.getProxies();
                const replacement = await this.createPresetElement(freshPreset, freshProxies);
                const oldContent = presetEl.querySelector('.preset-content');
                const newContent = replacement.querySelector('.preset-content');
                const oldTextarea = oldContent?.querySelector('.preset-domains') as HTMLTextAreaElement | null;
                const newTextarea = newContent?.querySelector('.preset-domains') as HTMLTextAreaElement | null;

                if (oldContent?.classList.contains('expanded')) {
                    newContent?.classList.add('expanded');
                    const newExpandButton = replacement.querySelector('.preset-expand-btn');
                    newExpandButton?.classList.add('rotated');
                    if (newExpandButton) newExpandButton.textContent = '▲';
                }
                if (oldTextarea && newTextarea) newTextarea.value = oldTextarea.value;

                presetEl.replaceWith(replacement);
            });
            content.appendChild(proxySelector);

            if (preset.publicPool) {
                const poolConfigBlock = await createPublicPoolConfigBlock(preset, async (config) => {
                    await Storage.setPresetPublicPool(preset.id, config);
                });
                content.appendChild(poolConfigBlock);
            }
        }

        content.appendChild(textarea);
        if (buttonsRow) {
            content.appendChild(buttonsRow);
        }

        const row = document.createElement('div');
        row.className = 'preset-row';
        if (!isRecordingView) {
            row.appendChild(dragHandle);
            row.appendChild(checkbox);
        }
        row.appendChild(header);

        presetEl.appendChild(row);
        presetEl.appendChild(content);

        if (!preset.isDefault && !isRecordingView) {
            this.dragController.init(presetEl, preset.id);
        }

        return presetEl;
    }

    private toggleExpand(presetEl: HTMLElement, expandBtn: HTMLButtonElement): void {
        const content = presetEl.querySelector('.preset-content');
        if (content) {
            const isExpanded = content.classList.contains('expanded');
            content.classList.toggle('expanded', !isExpanded);
            expandBtn.textContent = isExpanded ? '▼' : '▲';
            expandBtn.classList.toggle('rotated', !isExpanded);
        }
    }

    private async togglePreset(id: string, enabled: boolean): Promise<void> {
        await Storage.setPresetEnabled(id, enabled);
        console.log('Presets: Toggled preset', id, 'to', enabled);
    }

    private async updatePresetName(id: string, name: string): Promise<void> {
        const trimmedName = name.trim();
        if (!trimmedName) return;

        await Storage.updatePreset(id, { name: trimmedName });
        console.log('Presets: Updated preset name', id, 'to', trimmedName);
    }

    private async saveDomains(id: string, textarea: HTMLTextAreaElement, saveBtn: HTMLButtonElement): Promise<void> {
        const domainsText = textarea.value.trim();
        const domains = domainsText
            .split('\n')
            .map(d => d.trim())
            .filter(d => d.length > 0);

        await Storage.updatePreset(id, { domains });
        console.log('Presets: Saved domains for preset', id, domains);

        const originalText = saveBtn.textContent;
        saveBtn.textContent = I18n.getMessage('statusSaved');
        saveBtn.classList.add('success');

        setTimeout(() => {
            saveBtn.textContent = originalText;
            saveBtn.classList.remove('success');
        }, 1500);
    }

    private addNewPreset(): void {
        showPresetTypeDialog(
            () => this.createEmptyPreset(),
            () => showPresetTemplatesModal(async (template) => {
                await this.createPresetFromTemplate(template);
            }),
            () => showListenDialog(null)
        );
    }

    private startListenStatusPolling(): void {
        if (!this.listenStatusEl || this.listenPollTimer !== null) return;
        this.listenPollTimer = setInterval(() => {
            void this.refreshListenStatus();
        }, ListenConfig.STATUS_POLL_MS);
        this.listenPageHideHandler = () => this.stopListenStatusPolling();
        window.addEventListener('pagehide', this.listenPageHideHandler);
    }

    private stopListenStatusPolling(): void {
        if (this.listenPollTimer !== null) {
            clearInterval(this.listenPollTimer);
            this.listenPollTimer = null;
        }
        if (this.listenPageHideHandler) {
            window.removeEventListener('pagehide', this.listenPageHideHandler);
            this.listenPageHideHandler = null;
        }
    }

    private async refreshListenStatus(): Promise<void> {
        if (!this.listenStatusEl) return;

        let status: ListenStatusState | undefined;
        try {
            status = await chrome.runtime.sendMessage({ action: 'listenStatus' }) as ListenStatusState | undefined;
        } catch {
            return;
        }
        if (!status || !status.active) {
            this.listenStatusEl.style.display = 'none';
            await this.clearRecordingView();
            return;
        }

        let text = I18n.getMessage('listenStatusText', [
            status.presetName ?? '',
            String(status.addedCount ?? 0),
        ]);
        if (typeof status.endsAt === 'number') {
            const totalSeconds = Math.max(0, Math.ceil((status.endsAt - Date.now()) / 1000));
            const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
            const seconds = String(totalSeconds % 60).padStart(2, '0');
            text = `${text} ${minutes}:${seconds}`;
        }

        if (this.listenStatusTextEl) {
            this.listenStatusTextEl.textContent = text;
        }
        if (this.listenStopBtn) {
            this.listenStopBtn.textContent = I18n.getMessage('buttonListenStop');
        }
        this.listenStatusEl.style.display = '';

        const presetId = status.presetId ?? null;
        if (presetId === null) return;
        const addedCount = status.addedCount ?? 0;
        const recordingChanged = this.recordingPresetId !== presetId;
        this.recordingPresetId = presetId;
        document.querySelector('.container')?.classList.add('listen-recording');
        if (this.listenStatusEl) {
            Tabs.openTab('presets');
        }
        if (recordingChanged) {
            this.recordingAddedCount = addedCount;
            await this.render();
        } else if (this.recordingAddedCount !== addedCount) {
            this.recordingAddedCount = addedCount;
            await this.updateRecordingDomains(presetId);
        }
    }

    private async clearRecordingView(): Promise<void> {
        const wasRecording = this.recordingPresetId !== null;
        this.recordingPresetId = null;
        this.recordingAddedCount = -1;
        document.querySelector('.container')?.classList.remove('listen-recording');
        if (wasRecording) {
            await this.render();
        }
    }

    private async updateRecordingDomains(presetId: string): Promise<void> {
        const preset = await Storage.getPreset(presetId);
        if (!preset) return;
        const textarea = this.presetsListEl?.querySelector('.preset-item--recording .preset-domains') as HTMLTextAreaElement | null;
        if (textarea) {
            textarea.value = preset.domains.join('\n');
        }
    }

    private async stopListeningFromStatus(): Promise<void> {
        try {
            await chrome.runtime.sendMessage({ action: 'listenStop' });
        } catch {
            // Сессия могла уже остановиться
        }
        if (this.listenStatusEl) {
            this.listenStatusEl.style.display = 'none';
        }
        await this.clearRecordingView();
    }

    private async createEmptyPreset(): Promise<void> {
        const presets = await Storage.getPresets();
        const newName = `Preset ${presets.length}`;

        const newPreset = await Storage.addPreset({
            name: newName,
            domains: [],
            enabled: true,
            isDefault: false,
            order: presets.length,
            proxyId: null,
            publicPool: null,
        });

        console.log('Presets: Added new preset', newPreset);
        await this.render();

        this.expandAndFocusPreset(newPreset.id);
    }

    private expandAndFocusPreset(presetId: string): void {
        const newEl = this.presetsListEl?.querySelector(`[data-preset-id="${presetId}"]`);
        if (newEl) {
            const content = newEl.querySelector('.preset-content');
            const expandBtn = newEl.querySelector('.preset-expand-btn') as HTMLButtonElement;
            if (content && expandBtn) {
                content.classList.add('expanded');
                expandBtn.textContent = '▲';
                expandBtn.classList.add('rotated');
            }
            const nameEl = newEl.querySelector('.preset-name') as HTMLElement;
            if (nameEl) {
                nameEl.focus();
                const range = document.createRange();
                range.selectNodeContents(nameEl);
                const selection = window.getSelection();
                selection?.removeAllRanges();
                selection?.addRange(range);
            }
            newEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    private async createPresetFromTemplate(template: PresetTemplate): Promise<void> {
        const presets = await Storage.getPresets();

        const newPreset = await Storage.addPreset({
            name: template.name,
            domains: [...template.domains],
            enabled: true,
            isDefault: false,
            order: presets.length,
            proxyId: null,
            publicPool: null,
        });

        console.log('Presets: Created preset from template', template.name, newPreset);
        await this.render();

        this.expandAndFocusPreset(newPreset.id);
    }

    private async updatePresetProxy(presetId: string, proxyId: string | null): Promise<void> {
        await Storage.setPresetProxy(presetId, proxyId);
        console.log('Presets: Updated proxy for preset', presetId, 'to', proxyId);
    }

    private async deletePreset(id: string): Promise<void> {
        const confirmMessage = I18n.getMessage('confirmDeletePreset');
        const confirmed = await showConfirm(confirmMessage, { column: 'presets' });
        if (!confirmed) return;

        try {
            await Storage.deletePreset(id);
            console.log('Presets: Deleted preset', id);
            await this.render();
        } catch (error) {
            console.error('Presets: Failed to delete preset:', error);
            await showAlert(error instanceof Error ? error.message : 'Failed to delete preset', 'presets');
        }
    }
}

export const Presets = new PresetsService();
