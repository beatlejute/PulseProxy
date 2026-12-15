import type { CheckSiteDescriptor } from '../shared/check-site';

// Состояния прокси
export type ProxyStateType = 'connected' | 'disconnected' | 'connecting' | 'error';

// Типы прокси-серверов
export type ProxyType = 'http' | 'https' | 'socks4' | 'socks5';

// Интерфейс прокси-сервера
export interface ProxyServer {
    id: string;              // Уникальный UUID
    type: ProxyType;         // Тип прокси
    host: string;            // IP адрес или домен
    port: number;            // Порт
    username?: string;       // Логин (опционально)
    password?: string;       // Пароль (опционально)
    name?: string;           // Человекочитаемое имя (опционально)
    color?: string;          // Цветовой маркер (hex, опционально)
    isDefault: boolean;      // Прокси по умолчанию
    createdAt: number;       // Timestamp создания
    updatedAt: number;       // Timestamp обновления
}

// Темы
export type ThemeType = 'light' | 'dark';

// Поддерживаемые языки
export type SupportedLanguage = 'en' | 'ru' | 'de' | 'fr' | 'es' | 'zh' | 'ja' | 'pt' | 'fa';

// Идентификаторы вкладок
export type TabId = 'proxy' | 'presets' | 'settings';

// Интерфейс пресета
export interface Preset {
    id: string;           // Уникальный идентификатор (UUID)
    name: string;         // Название пресета
    domains: string[];    // Список доменов
    enabled: boolean;     // Активен ли пресет
    isDefault: boolean;   // Является ли пресетом по умолчанию (Custom)
    order: number;        // Порядковый номер для сортировки
    proxyId: string | null; // ID прокси или null для использования default
    publicPool?: PublicPoolConfig | null; // объект = пресет идёт через публичный пул; proxyId игнорируется
    createdAt: number;    // Timestamp создания
    updatedAt: number;    // Timestamp последнего обновления
}

// Шаблон предустановленного пресета (загружается с GitHub)
export interface PresetTemplate {
    name: string;
    domains: string[];
}

// Структура файла presets.json с GitHub
export interface PresetTemplatesResponse {
    presets: PresetTemplate[];
}

// Синхронизируемые данные (через chrome.storage.sync)
export interface SyncStorageData {
    presets: Preset[];           // Массив пресетов (заменяет domains)
    proxies: ProxyServer[];      // Массив прокси-серверов (заменяет selfProxy)
    theme: ThemeType;
    language: SupportedLanguage;
    syncEnabled: boolean;
    proxyByDefault: boolean;     // Использовать прокси по умолчанию для сайтов вне пресетов
    proxyCheckEnabled: boolean;  // Проверять прокси перед добавлением (и фоновая проверка публичных)
    proxyCheckSite: 'example' | 'youtube' | 'telegram' | 'instagram' | 'chatgpt' | 'claude' | 'discord' | 'x' | 'facebook' | 'netflix' | 'linkedin' | 'custom';
    proxyCheckCustomUrl: string;
}

// Локальные данные (только chrome.storage.local)
export interface LocalStorageData {
    targetState: ProxyStateType;
    currentState: ProxyStateType;
    publicProxiesWarningDismissed: boolean; // Предупреждение о публичных прокси закрыто крестиком
    publicProxiesFiltersCollapsed: boolean; // Блок фильтров публичных прокси свёрнут
    publicProxyCheckResults: PublicProxyCheckResults; // Кеш результатов фоновой проверки публичных прокси
    publicProxyCatalog: PublicProxyCatalogCache; // Кэш нормализованного каталога публичных прокси
    publicPoolGeoExclusions: PublicPoolGeoExclusions;
    publicPoolGeoSites: PublicPoolGeoSites;
}

// Объединённый тип данных хранилища
export interface StorageData extends SyncStorageData, LocalStorageData {}

// Ключи хранилища
export type StorageKey = keyof StorageData;
export type SyncStorageKey = keyof SyncStorageData;
export type LocalStorageKey = keyof LocalStorageData;

// Сессия режима прослушивания (хранится в chrome.storage.session)
export interface ListenSession {
    tabId: number;          // слушаемая вкладка
    presetId: string;       // пресет, куда пишем
    startedAt: number;      // timestamp запуска
    endsAt: number | null;  // timestamp остановки по таймеру; null — без таймера
    addedCount: number;     // сколько записей добавлено в пресет за сессию
}

// Сообщения между popup и background
export interface ExtensionMessage {
    action: 'toggleProxy' | 'updateIcon' | 'checkProxy' | 'checkProxyBatch' | 'abortCheckBatch'
        | 'listenStart' | 'listenStop' | 'listenStatus';
    iconPath?: string;
    proxy?: { type: ProxyType; host: string; port: number; username?: string; password?: string };
    proxies?: Array<{ type: ProxyType; host: string; port: number }>;
    checkSite?: CheckSiteDescriptor;
    skipStep1?: boolean;
    tabId?: number;
    presetId?: string | null;
    durationMin?: number | null;
}

export type CheckProxyResult = 'ok' | 'error' | 'timeout';

// Результат одного прокси в батч-проверке: 'aborted' — батч отменён до завершения этого чека
export type CheckProxyBatchItemResult = CheckProxyResult | 'aborted';

export interface CheckProxyBatchStep2Evidence {
    outcome: 'http' | 'opaqueredirect' | 'networkError' | 'timeout' | 'aborted';
    classification?: 'siteSuccess' | 'httpFailure' | 'participantFailure' | 'inconclusive';
    status?: number;
    siteOk?: boolean;
    positiveControlIndex?: number;
}

// Ответ background на 'checkProxyBatch'; busy — сейчас идёт другая проверка (mutex занят)
export interface CheckProxyBatchResponse {
    busy?: boolean;
    results?: CheckProxyBatchItemResult[];
    step1Results?: CheckProxyBatchItemResult[];
    siteUnreachable?: boolean;
    siteInconclusive?: boolean;
    step2Evidence?: CheckProxyBatchStep2Evidence[];
    checkSiteKey?: string;
    checkSiteUrl?: string;
}

// Статус живости публичного прокси в UI списка
export type PublicProxyLiveStatus = 'alive' | 'dead' | 'checking' | 'unchecked';

// Закешированный результат проверки публичного прокси
export interface PublicProxyCheckResult {
    status: 'alive' | 'dead';
    checkedAt: number; // Timestamp проверки (для TTL)
    step?: 2; // Отметка результата шага 2 проверки на сайте
}

// Кеш результатов проверок: ключ — `protocol://ip:port`
export type PublicProxyCheckResults = Record<string, PublicProxyCheckResult>;

// Конфигурация прокси
export interface ProxyConfig {
    host: string;
    port: number;
}

// Изменения в storage
export interface StorageChanges {
    [key: string]: chrome.storage.StorageChange;
}

// Ключи локализации
export type I18nKey =
    | 'extensionName'
    | 'extensionDescription'
    | 'buttonConnect'
    | 'buttonConnected'
    | 'buttonConnecting'
    | 'buttonError'
    | 'labelDomains'
    | 'labelProxy'
    | 'buttonSaveDomains'
    | 'buttonSaveProxy'
    | 'statusSaved'
    | 'labelLanguage'
    | 'placeholderDomain'
    | 'placeholderProxy'
    | 'labelSync'
    | 'syncEnableConfirm'
    | 'syncDisableConfirm'
    | 'syncEnabledStats'
    | 'syncEnabled'
    | 'syncDisabled'
    | 'labelPresets'
    | 'buttonAddPreset'
    | 'presetNamePlaceholder'
    | 'presetDefault'
    | 'buttonDeletePreset'
    | 'confirmDeletePreset'
    | 'tabProxy'
    | 'tabPresets'
    | 'tabSettings'
    | 'buttonOpenInTab'
    | 'tourStepCounter'
    | 'tourStepAddProxyTitle'
    | 'tourStepAddProxyText'
    | 'tourStepModeTitle'
    | 'tourStepModeText'
    | 'tourChoiceAllSites'
    | 'tourChoiceSelectedSites'
    | 'tourStepPresetsTitle'
    | 'tourStepPresetsText'
    | 'tourStepConnectTitle'
    | 'tourStepConnectText'
    | 'tourStepPinTitle'
    | 'tourStepPinText'
    | 'tourNext'
    | 'tourDone'
    | 'tourSkip'
    | 'buttonAddProxy'
    | 'labelProxyType'
    | 'labelProxyHost'
    | 'labelProxyPort'
    | 'labelProxyUsername'
    | 'labelProxyPassword'
    | 'labelProxyName'
    | 'labelSelectProxy'
    | 'proxyDefault'
    | 'proxyNone'
    | 'buttonSetDefault'
    | 'confirmDeleteProxy'
    | 'proxyTypeHttp'
    | 'proxyTypeHttps'
    | 'proxyTypeSocks4'
    | 'proxyTypeSocks5'
    | 'buttonSaveProxyServer'
    | 'buttonCancelProxy'
    | 'buttonEditProxy'
    | 'buttonDeleteProxy'
    | 'editProxy'
    | 'addProxy'
    | 'proxyValidationError'
    | 'deleteProxyConfirm'
    | 'proxyServersTitle'
    | 'defaultProxy'
    | 'setDefault'
    | 'proxyName'
    | 'proxyColor'
    | 'proxyType'
    | 'proxyHost'
    | 'proxyPort'
    | 'proxyAuth'
    | 'proxyUsername'
    | 'proxyPassword'
    | 'cancel'
    | 'continue'
    | 'save'
    | 'noProxiesConfigured'
    | 'labelProxyByDefault'
    | 'labelProxyByDefaultActive'
    | 'ignoreListName'
    | 'placeholderIgnoreList'
    | 'labelImportExport'
    | 'buttonExport'
    | 'buttonImport'
    | 'exportError'
    | 'importValidationError'
    | 'importConfirm'
    | 'importSuccess'
    | 'invalidJson'
    | 'invalidStructure'
    | 'missingVersion'
    | 'newerVersion'
    | 'newerVersionConfirm'
    | 'missingData'
    | 'invalidPresets'
    | 'invalidPresetStructure'
    | 'invalidProxies'
    | 'invalidProxyStructure'
    | 'presetTypeDialogTitle'
    | 'presetTypeCreateOwn'
    | 'presetTypeSelectPreset'
    | 'presetListTitle'
    | 'presetSearchPlaceholder'
    | 'presetListLoading'
    | 'presetListError'
    | 'presetListEmpty'
    | 'presetListRetry'
    | 'alertTitle'
    | 'confirmTitle'
    | 'ok'
    | 'presetDomainsCount'
    | 'proxyTypeDialogTitle'
    | 'proxyTypeAddOwn'
    | 'proxyTypeSelectPublic'
    | 'publicProxiesTitle'
    | 'filterProtocol'
    | 'filterConnectionType'
    | 'filterCountry'
    | 'filterMinScore'
    | 'filterAll'
    | 'connectionTypeResidential'
    | 'connectionTypeCorporate'
    | 'connectionTypeMobile'
    | 'publicProxySearchPlaceholder'
    | 'publicProxiesLoading'
    | 'publicProxiesError'
    | 'publicProxiesEmpty'
    | 'publicProxiesRetry'
    | 'publicProxiesWarning'
    | 'publicProxiesRecommendation'
    | 'publicProxiesShowFilters'
    | 'publicProxiesHideFilters'
    | 'checkProxy'
    | 'checkProxyChecking'
    | 'checkProxyOk'
    | 'checkProxyError'
    | 'checkProxyTimeout'
    | 'proxyCheckFailedTitle'
    | 'saveAnyway'
    | 'labelProxyCheck'
    | 'publicProxyStatusAlive'
    | 'publicProxyStatusDead'
    | 'publicProxyCheckNow'
     | 'labelVersion'
     | 'ariaProxyOn'
     | 'ariaProxyOff'
     | 'ariaProxyConnecting'
     | 'ariaProxyError'
    | 'labelTheme'
    | 'promoLink'
    | 'proxyErrorTitle'
    | 'proxyFormRecommendation'
    | 'publicProxySearchHint'
    | 'welcomeTitle'
    | 'welcomeSubtitle'
    | 'welcomeStep1Title'
    | 'welcomeStep1Desc'
    | 'welcomeStep2Title'
    | 'welcomeStep2Desc'
    | 'welcomeStep3Title'
    | 'welcomeStep3Desc'
    | 'welcomeGetStarted'
    | 'welcomeChooseTitle'
    | 'welcomeOptionWizard'
    | 'welcomeOptionWizardDesc'
    | 'welcomeOptionSync'
    | 'welcomeOptionSyncDesc'
    | 'welcomeOptionImport'
    | 'welcomeOptionImportDesc'
    | 'welcomeOptionSkip'
    | 'welcomeSyncError'
    | 'presetProxyPublicPool'
    | 'publicPoolHint'
    | 'publicPoolProtocols'
    | 'publicPoolStatus'
    | 'publicPoolEmpty'
    | 'publicPoolHttpHint'
    | 'publicPoolGeoRemoved'
    | 'publicPoolGeoRestore'
    | 'geoBlockedTitle'
    | 'labelCheckSite'
    | 'checkSiteCustom'
    | 'checkSiteCustomPlaceholder'
    | 'checkSiteCustomHint'
    | 'checkSiteInvalid'
    | 'presetTypeListen'
    | 'buttonListenAppend'
    | 'listenDialogTitle'
    | 'listenDurationLabel'
    | 'listenDurationMinutes'
    | 'listenDurationNone'
    | 'buttonListenStart'
    | 'listenStatusText'
    | 'buttonListenStop'
    | 'listenTitle'
    | 'listenUnavailablePageView'
    | 'listenNewPreset'
    | 'listenErrorIgnoreList'
    | 'listenErrorNotHttp'
    | 'listenErrorPresetMissing';

// Структура экспортируемых данных
export interface ExportData {
    version: number;                    // Версия формата для совместимости
    exportedAt: string;                 // ISO timestamp экспорта
    extensionVersion: string;           // Версия расширения
    data: {
        presets: Preset[];              // Все пресеты
        proxies: ProxyServer[];         // Все прокси-серверы
        theme: ThemeType;               // Тема оформления
        language: SupportedLanguage;    // Язык интерфейса
        proxyByDefault: boolean;        // Настройка прокси по умолчанию
        proxyCheckEnabled: boolean;     // Проверка прокси перед добавлением
        // Настройка сайта проверки — необязательна (EXPORT_FORMAT_VERSION не повышается,
        // прецедент — proxyCheckEnabled; поля чужого/старого файла могут отсутствовать).
        proxyCheckSite?: string;        // id сайта проверки; допустимые id — PROXY_CHECK_SITE_IDS
        proxyCheckCustomUrl?: string;   // Адрес своего сайта проверки
    };
}

// Результат валидации импорта
export interface ImportValidationResult {
    valid: boolean;
    errors: string[];
    warnings: string[];
    data?: ExportData;
}

// Публичный прокси из JSON (CDN)
export interface PublicProxy {
    ip: string;      // "41.223.119.156:3128"
    score: number;   // 3.6 - рейтинг
    type: string;    // "Mobile" | "Residential" | "Corporate"
    country: string; // "ZM" - ISO 3166-1 alpha-2 код страны
}

// Структура ответа от CDN
export interface PublicProxiesResponse {
    http: PublicProxy[];
    https: PublicProxy[];
    socks4: PublicProxy[];
    socks5: PublicProxy[];
}

// Нормализованный прокси для отображения
export interface NormalizedPublicProxy {
    protocol: ProxyType;    // http, https, socks4, socks5
    ip: string;             // IP адрес
    port: number;           // Порт
    score: number;          // Рейтинг
    connectionType: string; // residential, corporate, mobile (lowercase)
    country: string;        // Код страны ISO
}

// Настройки публичного пула пресета
export interface PublicPoolConfig {
    protocols: ProxyType[];
    country?: string;
    connectionType?: string;
    minScore?: number;
}

// Кэш каталога в chrome.storage.local
export interface PublicProxyCatalogCache {
    fetchedAt: number;
    proxies: NormalizedPublicProxy[];
}

// Состояние фильтров публичных прокси
export interface PublicProxyFilters {
    protocol?: ProxyType | '';
    connectionType?: string;
    country?: string;
    minScore?: number;
}

// Исключения публичного пула по гео-блоку. Срока у исключения нет:
// запись снимает очистка по каталогу или сброс пресета.
export interface PublicPoolGeoExclusions {
    [presetId: string]: {
        // ключ участника пула protocol://ip:port (строит poolMemberKey, shared/public-pool.ts) → время исключения, мс
        [memberKey: string]: number;
    };
}

// Состояние сайта пресета: серия блокировок подряд и время остановки замен
export interface PublicPoolGeoSite {
    streak: number;            // блокировок подряд на этом сайте
    stoppedAt: number | null;  // время остановки замен; null — замены идут
}

// Состояние сайта для вызывающего кода: остановка уже сверена со сроком
export interface PublicPoolGeoSiteState {
    streak: number;   // блокировок подряд на этом сайте
    stopped: boolean; // замены для сайта остановлены (now - stoppedAt < SITE_STOP_MS)
}

export interface PublicPoolGeoSites {
    [presetId: string]: {
        // ключ poolKey(правила пресета): "*.example.com" и "example.com" дают "example.com"
        [ruleKey: string]: PublicPoolGeoSite;
    };
}
