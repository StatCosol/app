import { Injectable, computed, inject, signal } from '@angular/core';

/**
 * Runtime translation for ESS and the contractor/branch daily screens.
 *
 * Why not Angular's built-in @angular/localize: it compiles one bundle per
 * language and needs a separate deployment path per locale. Staff switch
 * language on a shared phone at runtime, so we keep one build and load a small
 * JSON catalogue (lazy chunk, cached as a static asset) when a language is
 * picked.
 *
 * Catalogues are keyed by the English text itself (gettext style): templates
 * stay readable, English needs no catalogue, and a missing translation falls
 * back to the real English sentence instead of a raw key.
 */
export type LangCode = 'en' | 'hi' | 'te' | 'ta' | 'kn';

export interface LanguageOption {
  code: LangCode;
  /** Name in the language itself, so a reader can find their own language. */
  nativeName: string;
  englishName: string;
}

export const LANGUAGES: readonly LanguageOption[] = [
  { code: 'en', nativeName: 'English', englishName: 'English' },
  { code: 'hi', nativeName: 'हिन्दी', englishName: 'Hindi' },
  { code: 'te', nativeName: 'తెలుగు', englishName: 'Telugu' },
  { code: 'ta', nativeName: 'தமிழ்', englishName: 'Tamil' },
  { code: 'kn', nativeName: 'ಕನ್ನಡ', englishName: 'Kannada' },
];

export const LANGUAGE_STORAGE_KEY = 'statco:lang';

type Catalogue = Record<string, string>;
type Params = Record<string, string | number | null | undefined>;

const LOADERS: Record<Exclude<LangCode, 'en'>, () => Promise<{ default: Catalogue }>> = {
  hi: () => import('./catalogues/hi.json'),
  te: () => import('./catalogues/te.json'),
  ta: () => import('./catalogues/ta.json'),
  kn: () => import('./catalogues/kn.json'),
};

export function isLangCode(value: unknown): value is LangCode {
  return typeof value === 'string' && LANGUAGES.some((l) => l.code === value);
}

export function readStoredLanguage(): LangCode | null {
  try {
    const value = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLangCode(value) ? value : null;
  } catch {
    return null;
  }
}

function storeLanguage(code: LangCode): void {
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, code);
  } catch {
    /* private mode / storage disabled: choice lasts for this page only */
  }
}

function interpolate(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === null || value === undefined ? match : String(value);
  });
}

/** Map an Angular DatePipe-style pattern to Intl options (only those ESS uses). */
const DATE_PRESETS: Record<string, Intl.DateTimeFormatOptions> = {
  date: { day: 'numeric', month: 'short', year: 'numeric' },
  'd MMM y': { day: 'numeric', month: 'short', year: 'numeric' },
  mediumDate: { day: 'numeric', month: 'short', year: 'numeric' },
  longDate: { day: 'numeric', month: 'long', year: 'numeric' },
  'EEE, d MMM y': { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' },
  'EEEE, d MMM y': { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' },
  'dd MMM yyyy, HH:mm': { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false },
  'dd MMM, HH:mm': { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false },
  'MMM y': { month: 'short', year: 'numeric' },
  'MMMM y': { month: 'long', year: 'numeric' },
  time: { hour: '2-digit', minute: '2-digit', hour12: true },
  weekday: { weekday: 'long' },
};

@Injectable({ providedIn: 'root' })
export class I18nService {
  readonly languages = LANGUAGES;
  private readonly current = signal<LangCode>('en');
  private readonly catalogue = signal<Catalogue>({});
  private loadToken = 0;

  /** Active language. Reading it inside a template keeps the view in sync. */
  readonly lang = this.current.asReadonly();
  /** BCP-47 locale for Intl: Indian digit grouping, Latin digits (as on payslips). */
  readonly locale = computed(() => `${this.current()}-IN-u-nu-latn`);

  constructor() {
    const saved = readStoredLanguage();
    if (saved && saved !== 'en') void this.use(saved, false);
  }

  async use(code: LangCode, persist = true): Promise<void> {
    if (!isLangCode(code)) return;
    if (persist) storeLanguage(code);
    const token = ++this.loadToken;
    let entries: Catalogue = {};
    if (code !== 'en') {
      try {
        entries = (await LOADERS[code]()).default ?? {};
      } catch {
        // Catalogue chunk unreachable (offline, first visit): stay readable in English.
        entries = {};
      }
    }
    if (token !== this.loadToken) return; // a newer choice won the race
    this.catalogue.set(entries);
    this.current.set(code);
    try {
      document.documentElement.lang = code;
    } catch {
      /* non-browser test environment */
    }
  }

  /** Translate an English UI string. Unknown strings come back as English. */
  t(text: string | null | undefined, params?: Params): string {
    if (text === null || text === undefined || text === '') return '';
    const translated = this.catalogue()[text];
    return interpolate(translated || text, params);
  }

  formatNumber(value: unknown, minFraction = 0, maxFraction = 2): string {
    const n = typeof value === 'number' ? value : Number(value);
    if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return '';
    return new Intl.NumberFormat(this.locale(), {
      minimumFractionDigits: minFraction,
      maximumFractionDigits: Math.max(minFraction, maxFraction),
    }).format(n);
  }

  /** Rupee amount with Indian grouping, e.g. ₹12,34,567.00 */
  formatCurrency(value: unknown, fractionDigits = 2): string {
    const n = typeof value === 'number' ? value : Number(value);
    if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return '';
    return new Intl.NumberFormat(this.locale(), {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(n);
  }

  formatDate(value: unknown, pattern = 'date'): string {
    if (value === null || value === undefined || value === '') return '';
    const d = value instanceof Date ? value : new Date(value as string | number);
    if (Number.isNaN(d.getTime())) return '';
    const options = DATE_PRESETS[pattern] ?? DATE_PRESETS['date'];
    return new Intl.DateTimeFormat(this.locale(), options).format(d);
  }
}

/**
 * Marks an English string for the catalogues without translating it yet
 * (e.g. menu labels built in a constructor and translated in the template
 * with `| t`). The coverage test collects every markT('...') call.
 */
export function markT<T extends string>(text: T): T {
  return text;
}

let detachedInstance: I18nService | undefined;

/**
 * inject(I18nService) that also works when a component is constructed by hand
 * (plain `new Component(...)` in regression specs): falls back to one detached
 * English-only instance instead of throwing NG0203.
 */
export function injectI18n(): I18nService {
  try {
    return inject(I18nService);
  } catch {
    return (detachedInstance ??= new I18nService());
  }
}
