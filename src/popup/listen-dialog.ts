import { I18n } from '../shared/i18n';
import { ListenConfig } from '../shared/constants';
import { Storage } from '../shared/storage';
import { ModalHelper } from './modal-helper';
import { showAlert } from './dialog';

type ListenFailureReason = 'ignoreList' | 'notHttp' | 'presetMissing';

const REASON_KEYS: Record<ListenFailureReason, 'listenErrorIgnoreList' | 'listenErrorNotHttp' | 'listenErrorPresetMissing'> = {
    ignoreList: 'listenErrorIgnoreList',
    notHttp: 'listenErrorNotHttp',
    presetMissing: 'listenErrorPresetMissing',
};

interface ListenStartResponse {
    ok?: boolean;
    reason?: ListenFailureReason;
}

/**
 * Окно запуска режима прослушивания: выбор таймера (5/10/30 минут или без
 * таймера) и кнопка «Начать». presetId === null — запись в новый пресет.
 */
export function showListenDialog(presetId: string | null): void {
    const { body, footer, closeModal, build } = ModalHelper.create({
        title: I18n.getMessage('listenDialogTitle'),
        modalClass: 'listen-dialog-modal',
        column: 'presets',
    });

    const targetEl = document.createElement('div');
    targetEl.className = 'listen-target';
    targetEl.textContent = presetId === null ? I18n.getMessage('listenNewPreset') : '';
    body.appendChild(targetEl);

    if (presetId !== null) {
        void Storage.getPreset(presetId).then((preset) => {
            if (preset) {
                targetEl.textContent = preset.name;
            }
        });
    }

    const durationLabel = document.createElement('div');
    durationLabel.className = 'listen-duration-label';
    durationLabel.textContent = I18n.getMessage('listenDurationLabel');
    body.appendChild(durationLabel);

    const options = document.createElement('div');
    options.className = 'listen-duration-options';
    const radios: HTMLInputElement[] = [];

    const addRadio = (value: string, text: string, checked: boolean): void => {
        const option = document.createElement('label');
        option.className = 'listen-duration-option';

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'listen-duration';
        radio.value = value;
        radio.checked = checked;
        radios.push(radio);

        const caption = document.createElement('span');
        caption.textContent = text;

        option.appendChild(radio);
        option.appendChild(caption);
        options.appendChild(option);
    };

    ListenConfig.DURATIONS_MIN.forEach((minutes) => {
        addRadio(
            String(minutes),
            I18n.getMessage('listenDurationMinutes', [String(minutes)]),
            minutes === ListenConfig.DEFAULT_DURATION_MIN
        );
    });
    addRadio('none', I18n.getMessage('listenDurationNone'), false);

    body.appendChild(options);

    const startBtn = document.createElement('button');
    startBtn.className = 'btn btn-primary listen-start-btn';
    startBtn.textContent = I18n.getMessage('buttonListenStart');
    startBtn.addEventListener('click', async () => {
        const selected = radios.find(radio => radio.checked);
        const durationMin = !selected || selected.value === 'none'
            ? null
            : Number(selected.value);

        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const response = await chrome.runtime.sendMessage({
                action: 'listenStart',
                tabId: tab?.id,
                presetId,
                durationMin,
            }) as ListenStartResponse | undefined;

            if (response?.ok) {
                closeModal();
                return;
            }
            const reason = response?.reason ?? 'presetMissing';
            await showAlert(I18n.getMessage(REASON_KEYS[reason]), 'presets');
        } catch {
            await showAlert(I18n.getMessage('listenErrorPresetMissing'), 'presets');
        }
    });
    footer.appendChild(startBtn);

    build();
}
