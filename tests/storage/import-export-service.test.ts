/**
 * TDD тесты для ImportExportService
 * Тестируют функциональность импорта/экспорта данных
 */

import { mockHelpers } from '../setup';
import { ImportExportService } from '../../src/storage/import-export-service';
import { EXPORT_FORMAT_VERSION } from '../../src/shared/constants';
import type { ExportData, Preset, ProxyServer, ThemeType, SupportedLanguage } from '../../src/types';

let ImportExportServiceConstructor: typeof ImportExportService;
let MockPresetRepository: {
    getAll: jest.Mock;
    setAll: jest.Mock;
};
let MockProxyRepository: {
    getAll: jest.Mock;
    setAll: jest.Mock;
};
let MockSettingsRepository: {
    getTheme: jest.Mock;
    setTheme: jest.Mock;
    getLanguage: jest.Mock;
    setLanguage: jest.Mock;
    getProxyByDefault: jest.Mock;
    setProxyByDefault: jest.Mock;
    getProxyCheckEnabled: jest.Mock;
    setProxyCheckEnabled: jest.Mock;
    getProxyCheckSite: jest.Mock;
    setProxyCheckSite: jest.Mock;
    getProxyCheckCustomUrl: jest.Mock;
    setProxyCheckCustomUrl: jest.Mock;
    getPublicProxyAutoCheckEnabled: jest.Mock;
    setPublicProxyAutoCheckEnabled: jest.Mock;
};
let MockStorageBackend: {
    get: jest.Mock;
    set: jest.Mock;
    getMultiple: jest.Mock;
    remove: jest.Mock;
    checkSyncQuota: jest.Mock;
    getSyncBytesInUse: jest.Mock;
};

describe('ImportExportService', () => {
    beforeEach(async () => {
        mockHelpers.resetAllMocks();
        jest.resetModules();

        const module = await import('../../src/storage/import-export-service');
        ImportExportServiceConstructor = module.ImportExportService;

        MockPresetRepository = {
            getAll: jest.fn(),
            setAll: jest.fn(),
        };

        MockProxyRepository = {
            getAll: jest.fn(),
            setAll: jest.fn(),
        };

        MockSettingsRepository = {
            getTheme: jest.fn().mockResolvedValue('dark'),
            setTheme: jest.fn().mockResolvedValue(undefined),
            getLanguage: jest.fn().mockResolvedValue('en'),
            setLanguage: jest.fn().mockResolvedValue(undefined),
            getProxyByDefault: jest.fn().mockResolvedValue(false),
            setProxyByDefault: jest.fn().mockResolvedValue(undefined),
            getProxyCheckEnabled: jest.fn().mockResolvedValue(true),
            setProxyCheckEnabled: jest.fn().mockResolvedValue(undefined),
            getProxyCheckSite: jest.fn().mockResolvedValue('example'),
            setProxyCheckSite: jest.fn().mockResolvedValue(undefined),
            getProxyCheckCustomUrl: jest.fn().mockResolvedValue(''),
            setProxyCheckCustomUrl: jest.fn().mockResolvedValue(undefined),
            getPublicProxyAutoCheckEnabled: jest.fn().mockResolvedValue(true),
            setPublicProxyAutoCheckEnabled: jest.fn().mockResolvedValue(undefined),
        };

        MockStorageBackend = {
            get: jest.fn().mockResolvedValue({}),
            set: jest.fn().mockResolvedValue(undefined),
            getMultiple: jest.fn().mockResolvedValue({}),
            remove: jest.fn().mockResolvedValue(undefined),
            checkSyncQuota: jest.fn().mockResolvedValue(undefined),
            getSyncBytesInUse: jest.fn().mockResolvedValue(0),
        };

        const mockChrome = {
            runtime: {
                getManifest: jest.fn().mockReturnValue({ version: '1.0.0' }),
            },
        };
        (global as unknown as Record<string, unknown>).chrome = mockChrome;
    });

    const createMockPreset = (overrides?: Partial<Preset>): Preset => ({
        id: 'preset-1',
        name: 'Test Preset',
        domains: ['example.com'],
        enabled: true,
        isDefault: false,
        order: 0,
        proxyId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...overrides,
    });

    const createMockProxy = (overrides?: Partial<ProxyServer>): ProxyServer => ({
        id: 'proxy-1',
        type: 'http',
        host: 'proxy.example.com',
        port: 8080,
        isDefault: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...overrides,
    });

    const createValidExportData = (): ExportData => ({
        version: EXPORT_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        extensionVersion: '1.0.0',
        data: {
            presets: [createMockPreset()],
            proxies: [createMockProxy()],
            theme: 'dark' as ThemeType,
            language: 'en' as SupportedLanguage,
            proxyByDefault: false,
            proxyCheckEnabled: true,
        },
    });

    describe('exportAll()', () => {
        it('should export all data with correct structure', async () => {
            const presets = [createMockPreset({ id: 'preset-1', name: 'Custom Preset' })];
            const proxies = [createMockProxy({ id: 'proxy-1', host: 'test.com', port: 8080 })];

            MockPresetRepository.getAll.mockResolvedValue(presets);
            MockProxyRepository.getAll.mockResolvedValue(proxies);

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = await service.exportAll();

            expect(result.version).toBe(EXPORT_FORMAT_VERSION);
            expect(result.data.presets).toEqual(presets);
            expect(result.data.proxies).toEqual(proxies);
            expect(result.extensionVersion).toBe('1.0.0');
            expect(result.exportedAt).toBeDefined();
        });

        it('should export empty arrays when no data exists', async () => {
            MockPresetRepository.getAll.mockResolvedValue([]);
            MockProxyRepository.getAll.mockResolvedValue([]);

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = await service.exportAll();

            expect(result.data.presets).toHaveLength(0);
            expect(result.data.proxies).toHaveLength(0);
        });

        it('should use default language when not set', async () => {
            MockPresetRepository.getAll.mockResolvedValue([]);
            MockProxyRepository.getAll.mockResolvedValue([]);
            MockSettingsRepository.getLanguage.mockResolvedValue(null);

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = await service.exportAll();

            expect(result.data.language).toBe('en');
        });
    });

    describe('validateImportData()', () => {
        it('should validate correct JSON data', () => {
            const validData = createValidExportData();
            const jsonString = JSON.stringify(validData);

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(jsonString);

            expect(result.valid).toBe(true);
            expect(result.errors).toHaveLength(0);
            expect(result.data).toEqual(validData);
        });

        it('should reject invalid JSON', () => {
            const invalidJson = '{ invalid json }';

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(invalidJson);

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidJson');
        });

        it('should reject empty string', () => {
            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData('');

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidJson');
        });

        it('should reject non-object JSON', () => {
            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData('"just a string"');

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidStructure');
        });

        it('should reject data without version', () => {
            const invalidData = {
                exportedAt: new Date().toISOString(),
                extensionVersion: '1.0.0',
                data: {
                    presets: [],
                    proxies: [],
                    theme: 'dark',
                    language: 'en',
                    proxyByDefault: false,
                },
            };

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(invalidData));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('missingVersion');
        });

        it('should warn about newer version', () => {
            const dataWithNewerVersion = {
                version: EXPORT_FORMAT_VERSION + 1,
                exportedAt: new Date().toISOString(),
                extensionVersion: '1.0.0',
                data: {
                    presets: [],
                    proxies: [],
                    theme: 'dark',
                    language: 'en',
                    proxyByDefault: false,
                },
            };

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(dataWithNewerVersion));

            expect(result.valid).toBe(true);
            expect(result.warnings).toContain('newerVersion');
        });

        it('should reject data without data field', () => {
            const invalidData = {
                version: EXPORT_FORMAT_VERSION,
                exportedAt: new Date().toISOString(),
                extensionVersion: '1.0.0',
            };

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(invalidData));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('missingData');
        });

        it('should reject invalid presets structure', () => {
            const invalidData = {
                version: EXPORT_FORMAT_VERSION,
                exportedAt: new Date().toISOString(),
                extensionVersion: '1.0.0',
                data: {
                    presets: [{ id: 'invalid' }],
                    proxies: [],
                    theme: 'dark',
                    language: 'en',
                    proxyByDefault: false,
                },
            };

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(invalidData));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidPresetStructure');
        });

        it('should reject invalid proxies structure', () => {
            const invalidData = {
                version: EXPORT_FORMAT_VERSION,
                exportedAt: new Date().toISOString(),
                extensionVersion: '1.0.0',
                data: {
                    presets: [],
                    proxies: [{ id: 'invalid' }],
                    theme: 'dark',
                    language: 'en',
                    proxyByDefault: false,
                },
            };

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(invalidData));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidProxyStructure');
        });

        it('should accept valid presets and proxies', () => {
            const validData = {
                version: EXPORT_FORMAT_VERSION,
                exportedAt: new Date().toISOString(),
                extensionVersion: '1.0.0',
                data: {
                    presets: [
                        {
                            id: 'preset-1',
                            name: 'Test',
                            domains: ['example.com'],
                            enabled: true,
                            isDefault: false,
                            order: 0,
                            proxyId: null,
                            createdAt: Date.now(),
                            updatedAt: Date.now(),
                        },
                    ],
                    proxies: [
                        {
                            id: 'proxy-1',
                            type: 'http',
                            host: 'test.com',
                            port: 8080,
                            isDefault: true,
                            createdAt: Date.now(),
                            updatedAt: Date.now(),
                        },
                    ],
                    theme: 'dark',
                    language: 'en',
                    proxyByDefault: false,
                },
            };

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(validData));

            expect(result.valid).toBe(true);
            expect(result.errors).toHaveLength(0);
        });

        it('should handle empty arrays for presets and proxies', () => {
            const validData = createValidExportData();
            validData.data.presets = [];
            validData.data.proxies = [];

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(validData));

            expect(result.valid).toBe(true);
            expect(result.errors).toHaveLength(0);
        });
    });

    describe('importAll()', () => {
        it('should replace all data in replace mode', async () => {
            const exportData = createValidExportData();
            exportData.data.presets = [createMockPreset({ id: 'new-preset' })];
            exportData.data.proxies = [createMockProxy({ id: 'new-proxy' })];
            exportData.data.theme = 'light';
            exportData.data.language = 'ru';

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            await service.importAll(exportData, 'replace');

            expect(MockPresetRepository.setAll).toHaveBeenCalledWith(exportData.data.presets);
            expect(MockProxyRepository.setAll).toHaveBeenCalledWith(exportData.data.proxies);
            expect(MockSettingsRepository.setTheme).toHaveBeenCalledWith('light');
            expect(MockSettingsRepository.setLanguage).toHaveBeenCalledWith('ru');
            expect(MockSettingsRepository.setProxyByDefault).toHaveBeenCalledWith(false);
        });

        it('should merge data in merge mode', async () => {
            const existingPresets = [createMockPreset({ id: 'existing-preset' })];
            const existingProxies = [createMockProxy({ id: 'existing-proxy' })];
            const newPresets = [createMockPreset({ id: 'new-preset' })];
            const newProxies = [createMockProxy({ id: 'new-proxy' })];

            MockPresetRepository.getAll.mockResolvedValue(existingPresets);
            MockProxyRepository.getAll.mockResolvedValue(existingProxies);

            const exportData = createValidExportData();
            exportData.data.presets = newPresets;
            exportData.data.proxies = newProxies;

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            await service.importAll(exportData, 'merge');

            expect(MockPresetRepository.setAll).toHaveBeenCalledWith([
                ...existingPresets,
                ...newPresets,
            ]);
            expect(MockProxyRepository.setAll).toHaveBeenCalledWith([
                ...existingProxies,
                ...newProxies,
            ]);
        });

        it('should filter out duplicates in merge mode', async () => {
            const existingPresets = [createMockPreset({ id: 'preset-1' })];
            const existingProxies = [createMockProxy({ id: 'proxy-1' })];

            MockPresetRepository.getAll.mockResolvedValue(existingPresets);
            MockProxyRepository.getAll.mockResolvedValue(existingProxies);

            const exportData = createValidExportData();
            exportData.data.presets = [createMockPreset({ id: 'preset-1' })];
            exportData.data.proxies = [createMockProxy({ id: 'proxy-1' })];

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            await service.importAll(exportData, 'merge');

            expect(MockPresetRepository.setAll).toHaveBeenCalledWith(existingPresets);
            expect(MockProxyRepository.setAll).toHaveBeenCalledWith(existingProxies);
        });

        it('should handle empty import in merge mode', async () => {
            MockPresetRepository.getAll.mockResolvedValue([]);
            MockProxyRepository.getAll.mockResolvedValue([]);

            const exportData = createValidExportData();
            exportData.data.presets = [];
            exportData.data.proxies = [];

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            await service.importAll(exportData, 'merge');

            expect(MockPresetRepository.setAll).toHaveBeenCalledWith([]);
            expect(MockProxyRepository.setAll).toHaveBeenCalledWith([]);
        });
    });

    describe('edge cases', () => {
        it('should handle large preset array validation', () => {
            const largePresets = Array.from({ length: 1000 }, (_, i) =>
                createMockPreset({ id: `preset-${i}`, name: `Preset ${i}` })
            );

            const data = createValidExportData();
            data.data.presets = largePresets;

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(true);
            expect(result.data?.data.presets).toHaveLength(1000);
        });

        it('should handle unexpected fields in import data', () => {
            const dataWithExtraFields = {
                version: EXPORT_FORMAT_VERSION,
                exportedAt: new Date().toISOString(),
                extensionVersion: '1.0.0',
                extraField: 'should be ignored',
                data: {
                    presets: [createMockPreset()],
                    proxies: [createMockProxy()],
                    theme: 'dark',
                    language: 'en',
                    proxyByDefault: false,
                    extraData: 'also ignored',
                },
            };

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(dataWithExtraFields));

            expect(result.valid).toBe(true);
        });

        it('should handle unicode in preset and proxy names', () => {
            const dataWithUnicode = createValidExportData();
            dataWithUnicode.data.presets = [
                createMockPreset({ id: 'preset-1', name: 'Тестовый пресет' }),
            ];
            dataWithUnicode.data.proxies = [
                createMockProxy({ id: 'proxy-1', name: 'Прокси сервер' }),
            ];

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(dataWithUnicode));

            expect(result.valid).toBe(true);
            expect(result.data?.data.presets[0].name).toBe('Тестовый пресет');
        });

        it('should handle all supported proxy types', () => {
            const dataWithAllProxyTypes = createValidExportData();
            dataWithAllProxyTypes.data.proxies = [
                createMockProxy({ id: 'proxy-1', type: 'http' }),
                createMockProxy({ id: 'proxy-2', type: 'https' }),
                createMockProxy({ id: 'proxy-3', type: 'socks4' }),
                createMockProxy({ id: 'proxy-4', type: 'socks5' }),
            ];

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(dataWithAllProxyTypes));

            expect(result.valid).toBe(true);
        });

        it('should reject invalid proxy type', () => {
            const dataWithInvalidProxyType = createValidExportData();
            dataWithInvalidProxyType.data.proxies = [
                createMockProxy({ id: 'proxy-1', type: 'invalid' as any }),
            ];

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            const result = service.validateImportData(JSON.stringify(dataWithInvalidProxyType));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidProxyStructure');
        });

        // --- adversarial / битые пейлоады (глубокая валидация) ---

        const makeService = () => new ImportExportServiceConstructor(
            MockStorageBackend as any,
            MockPresetRepository as any,
            MockProxyRepository as any,
            MockSettingsRepository as any
        );

        it('should reject a preset whose domains contain a non-string element', () => {
            const data = createValidExportData();
            (data.data.presets[0] as any).domains = [{ evil: 1 }];

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidPresetStructure');
        });

        it.each([
            ['out of range high', 99999],
            ['negative', -1],
            ['non-integer', 1.5],
        ])('should reject a proxy with an invalid port (%s)', (_label, port) => {
            const data = createValidExportData();
            (data.data.proxies[0] as any).port = port;

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidProxyStructure');
        });

        it('should reject a proxy with an empty host', () => {
            const data = createValidExportData();
            data.data.proxies[0].host = '   ';

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidProxyStructure');
        });

        it('should reject a non-object theme', () => {
            const data = createValidExportData();
            (data.data as any).theme = { malicious: true };

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidTheme');
        });

        it('should reject an unsupported language value', () => {
            const data = createValidExportData();
            (data.data as any).language = 'xx';

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidLanguage');
        });

        it('should accept a file that omits optional settings', () => {
            const data = createValidExportData();
            delete (data.data as any).theme;
            delete (data.data as any).proxyByDefault;
            delete (data.data as any).proxyCheckEnabled;

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(true);
        });
    });

    describe('isValidPreset publicPool', () => {
        const makeService = () => new ImportExportServiceConstructor(
            MockStorageBackend as any,
            MockPresetRepository as any,
            MockProxyRepository as any,
            MockSettingsRepository as any
        );

        it('accepts preset with valid publicPool config', () => {
            const data = createValidExportData();
            (data.data.presets[0] as any).publicPool = {
                protocols: ['socks5'],
                country: 'DE',
                connectionType: 'residential',
                minScore: 4
            };

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(true);
        });

        it('accepts preset without publicPool field (optional)', () => {
            const data = createValidExportData();
            delete (data.data.presets[0] as any).publicPool;

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(true);
        });

        it('accepts preset with publicPool null', () => {
            const data = createValidExportData();
            (data.data.presets[0] as any).publicPool = null;

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(true);
        });

        it('rejects preset with publicPool.protocols empty array', () => {
            const data = createValidExportData();
            (data.data.presets[0] as any).publicPool = {
                protocols: []
            };

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidPresetStructure');
        });

        it('rejects preset with publicPool.protocols containing invalid value', () => {
            const data = createValidExportData();
            (data.data.presets[0] as any).publicPool = {
                protocols: ['ftp']
            };

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidPresetStructure');
        });

        it('rejects preset with publicPool.minScore not a finite number', () => {
            const data = createValidExportData();
            (data.data.presets[0] as any).publicPool = {
                protocols: ['http'],
                minScore: '4.5'
            };

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidPresetStructure');
        });

        it('rejects preset with publicPool.minScore as null', () => {
            const data = createValidExportData();
            (data.data.presets[0] as any).publicPool = {
                protocols: ['https'],
                minScore: null
            };

            const result = makeService().validateImportData(JSON.stringify(data));

            expect(result.valid).toBe(false);
            expect(result.errors).toContain('invalidPresetStructure');
        });
    });

    describe('importAll() — defensive settings handling', () => {
        it('does not write theme/language when the imported file omits them', async () => {
            const exportData = createValidExportData();
            delete (exportData.data as any).theme;
            delete (exportData.data as any).language;

            const service = new ImportExportServiceConstructor(
                MockStorageBackend as any,
                MockPresetRepository as any,
                MockProxyRepository as any,
                MockSettingsRepository as any
            );

            await service.importAll(exportData, 'replace');

            // Отсутствующие настройки не перезаписываются undefined'ом
            expect(MockSettingsRepository.setTheme).not.toHaveBeenCalled();
            expect(MockSettingsRepository.setLanguage).not.toHaveBeenCalled();
            // Данные всё равно применены
            expect(MockPresetRepository.setAll).toHaveBeenCalled();
            expect(MockProxyRepository.setAll).toHaveBeenCalled();
        });
    });

    describe('check site import export', () => {
        const makeService = () => new ImportExportServiceConstructor(
            MockStorageBackend as any,
            MockPresetRepository as any,
            MockProxyRepository as any,
            MockSettingsRepository as any
        );

        it('exports both proxyCheckSite and proxyCheckCustomUrl', async () => {
            MockSettingsRepository.getProxyCheckSite.mockResolvedValue('chatgpt');
            MockSettingsRepository.getProxyCheckCustomUrl.mockResolvedValue('https://check.example.com/health');

            const result = await makeService().exportAll();

            expect(result.data.proxyCheckSite).toBe('chatgpt');
            expect(result.data.proxyCheckCustomUrl).toBe('https://check.example.com/health');
        });

        it('replace import with chatgpt writes chatgpt', async () => {
            const exportData = createValidExportData();
            (exportData.data as any).proxyCheckSite = 'chatgpt';

            await makeService().importAll(exportData, 'replace');

            expect(MockSettingsRepository.setProxyCheckSite).toHaveBeenCalledWith('chatgpt');
        });

        it('unknown site id warns and falls back to example, presets still imported', async () => {
            const exportData = createValidExportData();
            (exportData.data as any).proxyCheckSite = 'unknown-site';

            const validation = makeService().validateImportData(JSON.stringify(exportData));

            expect(validation.valid).toBe(true);
            expect(validation.warnings).toContain('unknownCheckSite');

            await makeService().importAll(validation.data as ExportData, 'replace');

            expect(MockSettingsRepository.setProxyCheckSite).toHaveBeenCalledWith('example');
            expect(MockPresetRepository.setAll).toHaveBeenCalledWith(exportData.data.presets);
        });

        it('custom site without address falls back to example', async () => {
            const exportData = createValidExportData();
            (exportData.data as any).proxyCheckSite = 'custom';
            delete (exportData.data as any).proxyCheckCustomUrl;

            await makeService().importAll(exportData, 'replace');

            expect(MockSettingsRepository.setProxyCheckSite).toHaveBeenCalledWith('example');
            expect(MockSettingsRepository.setProxyCheckCustomUrl).not.toHaveBeenCalled();
        });

        it('invalid custom url warns and keeps current address', async () => {
            const exportData = createValidExportData();
            (exportData.data as any).proxyCheckSite = 'youtube';
            (exportData.data as any).proxyCheckCustomUrl = 'http://insecure.example.com/';

            const validation = makeService().validateImportData(JSON.stringify(exportData));

            expect(validation.valid).toBe(true);
            expect(validation.warnings).toContain('invalidCheckSiteCustomUrl');

            await makeService().importAll(validation.data as ExportData, 'replace');

            expect(MockSettingsRepository.setProxyCheckSite).toHaveBeenCalledWith('youtube');
            expect(MockSettingsRepository.setProxyCheckCustomUrl).not.toHaveBeenCalled();
        });

        it('missing fields keep current settings untouched', async () => {
            const exportData = createValidExportData();
            delete (exportData.data as any).proxyCheckSite;
            delete (exportData.data as any).proxyCheckCustomUrl;

            await makeService().importAll(exportData, 'replace');

            expect(MockSettingsRepository.setProxyCheckSite).not.toHaveBeenCalled();
            expect(MockSettingsRepository.setProxyCheckCustomUrl).not.toHaveBeenCalled();
        });

        it('merge mode does not change the check site setting', async () => {
            const exportData = createValidExportData();
            (exportData.data as any).proxyCheckSite = 'chatgpt';
            (exportData.data as any).proxyCheckCustomUrl = 'https://check.example.com/health';
            MockPresetRepository.getAll.mockResolvedValue([]);
            MockProxyRepository.getAll.mockResolvedValue([]);

            await makeService().importAll(exportData, 'merge');

            expect(MockSettingsRepository.setProxyCheckSite).not.toHaveBeenCalled();
            expect(MockSettingsRepository.setProxyCheckCustomUrl).not.toHaveBeenCalled();
        });
    });
});
