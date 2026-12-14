import { IImportExportService } from '../types/storage';
import { IStorageBackend } from '../types/storage';
import { IPresetRepository } from '../types/storage';
import { IProxyRepository } from '../types/storage';
import { ISettingsRepository } from '../types/storage';
import { ExportData, ImportValidationResult, Preset, ProxyServer, ThemeType, SupportedLanguage } from '../types';
import { EXPORT_FORMAT_VERSION, PROXY_CHECK_SITE_IDS, SUPPORTED_LANGUAGES } from '../shared/constants';
import { validateCustomCheckUrl } from '../shared/check-site';

const VALID_PROXY_TYPES = ['http', 'https', 'socks4', 'socks5'];

function isValidLanguage(value: unknown): value is SupportedLanguage {
    return typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

function isValidTheme(value: unknown): value is ThemeType {
    return value === 'light' || value === 'dark';
}

export class ImportExportService implements IImportExportService {
    private storageBackend: IStorageBackend;
    private presetRepository: IPresetRepository;
    private proxyRepository: IProxyRepository;
    private settingsRepository: ISettingsRepository;

    constructor(
        storageBackend: IStorageBackend,
        presetRepository: IPresetRepository,
        proxyRepository: IProxyRepository,
        settingsRepository: ISettingsRepository
    ) {
        this.storageBackend = storageBackend;
        this.presetRepository = presetRepository;
        this.proxyRepository = proxyRepository;
        this.settingsRepository = settingsRepository;
    }

    async exportAll(): Promise<ExportData> {
        const [presets, proxies, theme, language, proxyByDefault, proxyCheckEnabled, proxyCheckSite, proxyCheckCustomUrl] = await Promise.all([
            this.presetRepository.getAll(),
            this.proxyRepository.getAll(),
            this.settingsRepository.getTheme(),
            this.settingsRepository.getLanguage(),
            this.settingsRepository.getProxyByDefault(),
            this.settingsRepository.getProxyCheckEnabled(),
            this.settingsRepository.getProxyCheckSite(),
            this.settingsRepository.getProxyCheckCustomUrl()
        ]);

        return {
            version: EXPORT_FORMAT_VERSION,
            exportedAt: new Date().toISOString(),
            extensionVersion: chrome.runtime.getManifest().version,
            data: {
                presets,
                proxies,
                theme,
                language: language || 'en',
                proxyByDefault,
                proxyCheckEnabled,
                proxyCheckSite,
                proxyCheckCustomUrl
            }
        };
    }

    validateImportData(jsonString: string): ImportValidationResult {
        const errors: string[] = [];
        const warnings: string[] = [];

        let parsed: unknown;
        try {
            parsed = JSON.parse(jsonString);
        } catch {
            return { valid: false, errors: ['invalidJson'], warnings: [] };
        }

        if (!parsed || typeof parsed !== 'object') {
            return { valid: false, errors: ['invalidStructure'], warnings: [] };
        }

        const data = parsed as Record<string, unknown>;

        if (typeof data.version !== 'number') {
            errors.push('missingVersion');
        } else if (data.version > EXPORT_FORMAT_VERSION) {
            warnings.push('newerVersion');
        }

        if (!data.data || typeof data.data !== 'object') {
            return { valid: false, errors: ['missingData'], warnings };
        }

        const innerData = data.data as Record<string, unknown>;

        if (!Array.isArray(innerData.presets)) {
            errors.push('invalidPresets');
        } else {
            for (const preset of innerData.presets) {
                if (!this.isValidPreset(preset)) {
                    errors.push('invalidPresetStructure');
                    break;
                }
            }
        }

        if (!Array.isArray(innerData.proxies)) {
            errors.push('invalidProxies');
        } else {
            for (const proxy of innerData.proxies) {
                if (!this.isValidProxy(proxy)) {
                    errors.push('invalidProxyStructure');
                    break;
                }
            }
        }

        // Настройки: раньше не проверялись вовсе и писались как есть — объект вместо
        // theme/language ломал i18n и рендер настроек. Проверяем тип, если поле есть
        // (поля опциональны — отсутствие допустимо, importAll подставит дефолты).
        if (innerData.theme !== undefined && !isValidTheme(innerData.theme)) {
            errors.push('invalidTheme');
        }
        if (innerData.language !== undefined && !isValidLanguage(innerData.language)) {
            errors.push('invalidLanguage');
        }
        if (innerData.proxyByDefault !== undefined && typeof innerData.proxyByDefault !== 'boolean') {
            errors.push('invalidProxyByDefault');
        }
        if (innerData.proxyCheckEnabled !== undefined && typeof innerData.proxyCheckEnabled !== 'boolean') {
            errors.push('invalidProxyCheckEnabled');
        }

        // Сайт проверки: незнакомый id не отменяет импорт — он заменяется на example
        // с предупреждением. Адрес своего сайта проверяется тем же правилом, что и ввод
        // в настройках; негодный адрес отбрасывается, у пользователя остаётся прежний.
        if (innerData.proxyCheckSite !== undefined) {
            const site = innerData.proxyCheckSite;
            if (typeof site !== 'string' || !(PROXY_CHECK_SITE_IDS as readonly string[]).includes(site)) {
                warnings.push('unknownCheckSite');
                innerData.proxyCheckSite = 'example';
            }
        }
        if (innerData.proxyCheckCustomUrl !== undefined) {
            const rawUrl = innerData.proxyCheckCustomUrl;
            const urlValid = typeof rawUrl === 'string'
                && (rawUrl.trim() === '' || validateCustomCheckUrl(rawUrl).ok);
            if (!urlValid) {
                warnings.push('invalidCheckSiteCustomUrl');
                delete innerData.proxyCheckCustomUrl;
            }
        }
        if (innerData.proxyCheckSite === 'custom') {
            const customUrl = innerData.proxyCheckCustomUrl;
            const customUsable = typeof customUrl === 'string'
                && customUrl.trim() !== ''
                && validateCustomCheckUrl(customUrl).ok;
            if (!customUsable) {
                innerData.proxyCheckSite = 'example';
            }
        }

        if (errors.length > 0) {
            return { valid: false, errors, warnings };
        }

        return {
            valid: true,
            errors: [],
            warnings,
            data: data as unknown as ExportData
        };
    }

    async importAll(exportData: ExportData, mode: 'replace' | 'merge'): Promise<void> {
        const { presets, proxies, theme, language, proxyByDefault, proxyCheckEnabled } = exportData.data;

        if (mode === 'replace') {
            // Настройки применяем только если они валидны (validateImportData уже
            // отсеял неверные типы; здесь дополнительно не пишем undefined при
            // отсутствии поля — сохраняем текущее значение пользователя).
            const tasks: Promise<void>[] = [
                this.presetRepository.setAll(presets),
                this.proxyRepository.setAll(proxies),
                this.settingsRepository.setProxyCheckEnabled(
                    typeof proxyCheckEnabled === 'boolean' ? proxyCheckEnabled : true
                ),
            ];
            if (isValidTheme(theme)) {
                tasks.push(this.settingsRepository.setTheme(theme));
            }
            if (isValidLanguage(language)) {
                tasks.push(this.settingsRepository.setLanguage(language));
            }
            if (typeof proxyByDefault === 'boolean') {
                tasks.push(this.settingsRepository.setProxyByDefault(proxyByDefault));
            }
            // Сайт проверки и адрес своего сайта переносятся тем же правилом, что и в
            // валидации: незнакомый id и custom без годного адреса дают example,
            // негодный адрес не записывается и прежнее значение не затирает.
            const siteValue = exportData.data.proxyCheckSite;
            if (siteValue !== undefined) {
                const site = typeof siteValue === 'string'
                    && (PROXY_CHECK_SITE_IDS as readonly string[]).includes(siteValue)
                    ? siteValue
                    : 'example';
                const rawCustomUrl = exportData.data.proxyCheckCustomUrl;
                const customUrl = typeof rawCustomUrl === 'string' && rawCustomUrl.trim() !== ''
                    ? validateCustomCheckUrl(rawCustomUrl)
                    : null;
                if (site === 'custom' && customUrl?.ok !== true) {
                    tasks.push(this.settingsRepository.setProxyCheckSite('example'));
                } else {
                    tasks.push(this.settingsRepository.setProxyCheckSite(site));
                    if (customUrl?.ok === true) {
                        tasks.push(this.settingsRepository.setProxyCheckCustomUrl(customUrl.url));
                    }
                }
            }
            await Promise.all(tasks);
        } else {
            const existingPresets = await this.presetRepository.getAll();
            const existingProxies = await this.proxyRepository.getAll();

            const existingPresetIds = new Set(existingPresets.map(p => p.id));
            const existingProxyIds = new Set(existingProxies.map(p => p.id));

            const newPresets = presets.filter(p => !existingPresetIds.has(p.id));
            const newProxies = proxies.filter(p => !existingProxyIds.has(p.id));

            await Promise.all([
                this.presetRepository.setAll([...existingPresets, ...newPresets]),
                this.proxyRepository.setAll([...existingProxies, ...newProxies])
            ]);
        }
    }

    private isValidPreset(preset: unknown): preset is Preset {
        if (!preset || typeof preset !== 'object') return false;
        const p = preset as Record<string, unknown>;
        const publicPool = p.publicPool;

        if (publicPool !== undefined && publicPool !== null) {
            if (typeof publicPool !== 'object') return false;

            const pool = publicPool as Record<string, unknown>;

            if (!Array.isArray(pool.protocols) || pool.protocols.length === 0) return false;
            if (
                !pool.protocols.every(
                    (proto: unknown) => typeof proto === 'string' && VALID_PROXY_TYPES.includes(proto as string)
                )
            )
                return false;

            if (
                pool.country !== undefined &&
                typeof pool.country !== 'string'
            )
                return false;

            if (
                pool.connectionType !== undefined &&
                typeof pool.connectionType !== 'string'
            )
                return false;

            if (
                pool.minScore !== undefined &&
                (typeof pool.minScore !== 'number' || !isFinite(pool.minScore))
            )
                return false;
        }

        return (
            typeof p.id === 'string' &&
            typeof p.name === 'string' &&
            Array.isArray(p.domains) &&
            // Каждый домен обязан быть строкой: не-строка (объект/число) доходила бы
            // до matchesDomain/toASCII в background и роняла роутинг на каждом запросе.
            p.domains.every((d) => typeof d === 'string') &&
            typeof p.enabled === 'boolean' &&
            typeof p.isDefault === 'boolean' &&
            typeof p.order === 'number' &&
            // proxyId опционален, но если задан — строка или null
            (p.proxyId === undefined || p.proxyId === null || typeof p.proxyId === 'string')
        );
    }

    private isValidProxy(proxy: unknown): proxy is ProxyServer {
        if (!proxy || typeof proxy !== 'object') return false;
        const p = proxy as Record<string, unknown>;
        return (
            typeof p.id === 'string' &&
            typeof p.type === 'string' &&
            VALID_PROXY_TYPES.includes(p.type as string) &&
            // Непустой host и порт-целое в допустимом диапазоне: раньше проходили
            // пустой host, порт 99999/-1/1.5/NaN — из них генерировался нерабочий PAC.
            typeof p.host === 'string' &&
            p.host.trim().length > 0 &&
            typeof p.port === 'number' &&
            Number.isInteger(p.port) &&
            p.port >= 1 &&
            p.port <= 65535 &&
            typeof p.isDefault === 'boolean' &&
            // Креды опциональны, но если заданы — строки
            (p.username === undefined || typeof p.username === 'string') &&
            (p.password === undefined || typeof p.password === 'string')
        );
    }
}
