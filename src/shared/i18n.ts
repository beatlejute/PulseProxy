import { Storage } from './storage';
import { SupportedLanguage, I18nKey } from '../types';
import { SUPPORTED_LANGUAGES, DEFAULT_LANGUAGE } from './constants';

interface MessageEntry {
    message: string;
    description?: string;
    placeholders?: Record<string, { content: string; example?: string }>;
}

type MessagesData = Record<string, MessageEntry>;

// Языки с письмом справа налево: для них документ получает dir="rtl"
const RTL_LANGUAGES: SupportedLanguage[] = ['fa'];

class I18nService {
    private currentLanguage: SupportedLanguage = DEFAULT_LANGUAGE;
    private messages: MessagesData = {};
    private fallbackMessages: MessagesData = {};

    async init(): Promise<void> {
        // Загрузить сохранённый язык или определить по браузеру
        const savedLang = await Storage.getLanguage();
        this.currentLanguage = savedLang || this.detectBrowserLanguage();
        // Загрузить fallback сообщения на английском
        await this.loadMessages(DEFAULT_LANGUAGE, true);
        // Загрузить переводы для текущего языка
        if (this.currentLanguage !== DEFAULT_LANGUAGE) {
            await this.loadMessages(this.currentLanguage);
        } else {
            // Повторный init() со сменой языка на DEFAULT_LANGUAGE: без сброса
            // getMessage продолжил бы отдавать каталог прежнего языка.
            this.messages = this.fallbackMessages;
        }
        this.applyDocumentDirection();
    }

    // Направление письма текущего языка на всех страницах расширения
    private applyDocumentDirection(): void {
        if (typeof document === 'undefined' || !document.documentElement) return;
        document.documentElement.lang = this.currentLanguage;
        document.documentElement.dir = RTL_LANGUAGES.includes(this.currentLanguage) ? 'rtl' : 'ltr';
    }

    private detectBrowserLanguage(): SupportedLanguage {
        const browserLang = chrome.i18n.getUILanguage().split('-')[0];
        return SUPPORTED_LANGUAGES.includes(browserLang as SupportedLanguage)
            ? (browserLang as SupportedLanguage)
            : DEFAULT_LANGUAGE;
    }

    private async loadMessages(lang: SupportedLanguage, isFallback: boolean = false): Promise<void> {
        try {
            const url = chrome.runtime.getURL(`_locales/${lang}/messages.json`);
            const response = await fetch(url);
            const messages = await response.json();

            if (isFallback) {
                this.fallbackMessages = messages;
                console.log(`I18n: Loaded fallback messages for language: ${lang}`);
            } else {
                this.messages = messages;
                console.log(`I18n: Loaded messages for language: ${lang}`);
            }
        } catch (error) {
            console.error(`I18n: Failed to load messages for ${lang}:`, error);
            if (!isFallback && lang !== DEFAULT_LANGUAGE) {
                await this.loadMessages(DEFAULT_LANGUAGE, true);
            }
        }
    }

    async setLanguage(lang: SupportedLanguage): Promise<void> {
        this.currentLanguage = lang;
        await Storage.setLanguage(lang);
        if (lang !== DEFAULT_LANGUAGE) {
            await this.loadMessages(lang);
        } else {
            this.messages = this.fallbackMessages;
            console.log(`I18n: Set language to: ${lang}`);
        }
        this.applyDocumentDirection();
    }

    getMessage(key: I18nKey, substitutions?: string[]): string {
        // Используем загруженные переводы или fallback на английский
        let entry = this.messages[key];
        if (!entry?.message) {
            entry = this.fallbackMessages[key];
        }
        if (!entry?.message) return key;
        
        let message = entry.message;

        // Поддержка placeholders ($1, $2, ... и именованных типа $COUNT$)
        if (substitutions && substitutions.length > 0) {
            // Именованные плейсхолдеры каталога: $NAME$ → подстановка по content ($1, $2, ...)
            if (entry.placeholders) {
                for (const [name, placeholder] of Object.entries(entry.placeholders)) {
                    const match = /^\$(\d+)$/.exec(placeholder.content.trim());
                    if (!match) continue;
                    const value = substitutions[Number(match[1]) - 1] ?? '';
                    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    message = message.replace(new RegExp(`\\$${escapedName}\\$`, 'gi'), () => value);
                }
            }
            substitutions.forEach((sub, index) => {
                // Заменяем $1, $2, и т.д.
                message = message.replace(new RegExp(`\\$${index + 1}`, 'g'), sub);
            });
            // Также заменяем именованные placeholders если они совпадают с первой подстановкой
            if (substitutions[0]) {
                message = message.replace(/\$COUNT\$/g, substitutions[0]);
            }
        }
        
        return message;
    }

    applyTranslations(): void {
        // Обработка data-i18n атрибутов для текста
        document.querySelectorAll('[data-i18n]').forEach((el) => {
            const key = el.getAttribute('data-i18n') as I18nKey;
            el.textContent = this.getMessage(key);
        });

        // Обработка data-i18n-placeholder атрибутов для placeholder
        document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
            const key = el.getAttribute('data-i18n-placeholder') as I18nKey;
            (el as HTMLInputElement).placeholder = this.getMessage(key);
        });

        // Обработка data-i18n-title атрибутов: title + aria-label (кнопки-иконки без текста)
        document.querySelectorAll('[data-i18n-title]').forEach((el) => {
            const key = el.getAttribute('data-i18n-title') as I18nKey;
            const message = this.getMessage(key);
            el.setAttribute('title', message);
            el.setAttribute('aria-label', message);
        });
    }

    getCurrentLanguage(): SupportedLanguage {
        return this.currentLanguage;
    }
}

export const I18n = new I18nService();