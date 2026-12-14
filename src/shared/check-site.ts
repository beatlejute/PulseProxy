export type CheckResult =
  | { ok: true; url: string; host: string }
  | { ok: false; code: string };

const MAX_LENGTH = 2048;

export function isLocalHost(host: string): boolean {
  // Rule 8: host without dot (nas, loopback), localhost, ends with .localhost or .local
  if (host === 'localhost' || host === 'loopback') return true;
  if (!host.includes('.')) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local')) return true;

  // Rule 9: IPv4 literal from private/link-local ranges
  const parts = host.split('.');
  if (parts.length === 4) {
    const nums = parts.map((p) => parseInt(p, 10));
    if (nums.every((n) => !isNaN(n) && n >= 0 && n <= 255)) {
      const [a, b, c, d] = nums;
      if (a === 0) return true; // 0.0.0.0/8
      if (a === 10) return true; // 10.0.0.0/8
      if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
      if (a === 127) return true; // 127.0.0.0/8
      if (a === 169 && b === 254) return true; // 169.254.0.0/16
      if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
      if (a === 192 && b === 168) return true; // 192.168.0.0/16
    }
  }
  return false;
}

// Rules 7-9 accept an ASCII hostname after URL parsing or preset normalization.
export function validateCheckHost(host: string):
  | { ok: true; host: string }
  | { ok: false; code: 'host' | 'local' } {
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!/^[a-z0-9.-]+$/.test(host) || host.length > 253) {
    return { ok: false, code: 'host' };
  }
  if (isLocalHost(host)) return { ok: false, code: 'local' };
  return { ok: true, host };
}

export function validateCustomCheckUrl(input: string): CheckResult {
  // 1. Trim spaces; empty or too long
  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: false, code: 'empty' };
  if (trimmed.length > MAX_LENGTH) return { ok: false, code: 'tooLong' };

  // 2. If no ://, prepend https:// (before parsing)
  let withProto = trimmed;
  if (!withProto.includes('://')) {
    withProto = 'https://' + withProto;
  }

  // 3. new URL throws -> invalid
  let parsed: URL;
  try {
    parsed = new URL(withProto);
  } catch {
    return { ok: false, code: 'invalid' };
  }

  // 4. protocol !== https:
  if (parsed.protocol !== 'https:') return { ok: false, code: 'notHttps' };

  // 5. credentials
  if (parsed.username || parsed.password) return { ok: false, code: 'credentials' };

  // 6. IPv6 in brackets
  if (parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')) {
    return { ok: false, code: 'ipv6' };
  }

  // 7-9 run after URL canonicalizes IDN, case and numeric IPv4 (0x7f.1).
  const checkedHost = validateCheckHost(parsed.hostname);
  if (!checkedHost.ok) return checkedHost;

  // 10. URL already removes the default port; change only the hostname,
  // preserving non-default ports, path, query and fragment verbatim in href.
  parsed.hostname = checkedHost.host;
  return { ok: true, url: parsed.href, host: checkedHost.host };
}

// Таблица сайтов проверки общей настройки.
// Поля: id, название, адрес, режим, провал по статусу. Ответ сайта зависит от точки
// выхода, поэтому данные колонок замера в описатель не входят — он несёт только правило успеха.
export interface CheckSiteEntry {
  id: string;
  name: string;
  url: string;
  mode: 'http-marker' | 'https-host';
  failStatuses: number[];
}

export const CHECK_SITES: CheckSiteEntry[] = [
  { id: 'example', name: 'example.com', url: 'http://example.com/', mode: 'http-marker', failStatuses: [] },
  { id: 'youtube', name: 'YouTube', url: 'https://youtubei.googleapis.com/', mode: 'https-host', failStatuses: [] },
  { id: 'telegram', name: 'Telegram', url: 'https://api.telegram.org/', mode: 'https-host', failStatuses: [] },
  { id: 'instagram', name: 'Instagram', url: 'https://graph.instagram.com/', mode: 'https-host', failStatuses: [] },
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://api.openai.com/v1/models', mode: 'https-host', failStatuses: [403] },
  { id: 'claude', name: 'Claude', url: 'https://api.anthropic.com/v1/models', mode: 'https-host', failStatuses: [403] },
  { id: 'discord', name: 'Discord', url: 'https://discordapp.com/', mode: 'https-host', failStatuses: [] },
  { id: 'x', name: 'X', url: 'https://api.twitter.com/', mode: 'https-host', failStatuses: [] },
  { id: 'facebook', name: 'Facebook', url: 'https://graph.facebook.com/', mode: 'https-host', failStatuses: [] },
  { id: 'netflix', name: 'Netflix', url: 'https://help.netflix.com/', mode: 'https-host', failStatuses: [403] },
  { id: 'linkedin', name: 'LinkedIn', url: 'https://api.linkedin.com/v2/me', mode: 'https-host', failStatuses: [] },
  { id: 'custom', name: 'Свой адрес', url: '', mode: 'https-host', failStatuses: [403, 451] },
];

// Описатель сайта — результат разрешения настройки или пресета.
export type CheckSiteDescriptor = {
  key: string;
  siteId: string;
  url: string;
  host: string;
  mode: 'http-marker' | 'https-host';
  failStatuses: number[];
};

// Fallback для неизвестного id и custom с негодным адресом (детали задачи, пункт 4).
const EXAMPLE_DESCRIPTOR: CheckSiteDescriptor = {
  key: 'example:example.com',
  siteId: 'example',
  url: 'http://example.com/',
  host: 'example.com',
  mode: 'http-marker',
  failStatuses: [],
};

function descriptorFromEntry(entry: CheckSiteEntry): CheckSiteDescriptor {
  const host = new URL(entry.url).hostname;
  return {
    key: `${entry.id}:${host}`,
    siteId: entry.id,
    url: entry.url,
    host,
    mode: entry.mode,
    failStatuses: entry.failStatuses,
  };
}

// Вход: id из proxyCheckSite и строка proxyCheckCustomUrl. Выход: CheckSiteDescriptor.
// Неизвестный id и custom с негодным адресом — описатель example.
export function resolveCheckSite(siteId: string, customUrl?: string): CheckSiteDescriptor {
  if (siteId === 'custom') {
    if (customUrl) {
      const validated = validateCustomCheckUrl(customUrl);
      if (validated.ok) {
        return {
          key: `custom:${validated.url}`,
          siteId: 'custom',
          url: validated.url,
          host: validated.host,
          mode: 'https-host',
          failStatuses: [403, 451],
        };
      }
    }
    return EXAMPLE_DESCRIPTOR;
  }
  const entry = CHECK_SITES.find((s) => s.id === siteId);
  if (!entry) return EXAMPLE_DESCRIPTOR;
  return descriptorFromEntry(entry);
}

export function presetCheckSite(domains: string[]): CheckSiteDescriptor | null {
  if (!Array.isArray(domains) || domains.length === 0) return null;
  let domain: string | undefined = domains.find((d) => typeof d === 'string' && !d.startsWith('*.'));
  if (!domain) {
    domain = domains[0];
    if (typeof domain === 'string' && domain.startsWith('*.')) {
      domain = domain.slice(2);
    }
  }
  if (!domain || domain.length === 0) return null;
  try {
    const parsed = new URL('https://' + domain);
    const validated = validateCheckHost(parsed.hostname);
    if (!validated.ok) return null;
    return {
      key: `preset:${validated.host}`,
      siteId: 'preset',
      url: `https://${validated.host}/`,
      host: validated.host,
      mode: 'https-host',
      failStatuses: [],
    };
  } catch {
    return null;
  }
}
