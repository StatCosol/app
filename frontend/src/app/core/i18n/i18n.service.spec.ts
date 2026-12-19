import { TestBed } from '@angular/core/testing';
import { I18nService, LANGUAGE_STORAGE_KEY, readStoredLanguage } from './i18n.service';
import { LanguageSwitcherComponent } from './language-switcher.component';

describe('I18nService', () => {
  beforeEach(() => {
    try { localStorage.removeItem(LANGUAGE_STORAGE_KEY); } catch { /* ignore */ }
    document.documentElement.lang = 'en';
  });

  it('defaults to English and returns the English text', () => {
    const i18n = TestBed.inject(I18nService);
    expect(i18n.lang()).toBe('en');
    expect(i18n.t('Leave Balances')).toBe('Leave Balances');
    expect(i18n.t('Welcome, {name}', { name: 'Ravi' })).toBe('Welcome, Ravi');
  });

  it('switches language, persists the choice and sets <html lang>', async () => {
    const i18n = TestBed.inject(I18nService);
    await i18n.use('hi');
    expect(i18n.lang()).toBe('hi');
    expect(i18n.t('Leave Balances')).toBe('छुट्टी शेष');
    expect(i18n.t('Welcome, {name}', { name: 'Ravi' })).toBe('स्वागत है, Ravi');
    expect(readStoredLanguage()).toBe('hi');
    expect(document.documentElement.lang).toBe('hi');
  });

  it('restores the saved language on the next start', async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'te');
    const i18n = TestBed.inject(I18nService);
    await new Promise((r) => setTimeout(r, 50));
    await i18n.use('te', false);
    expect(i18n.lang()).toBe('te');
    expect(i18n.t('Payslips')).toBe('పేస్లిప్‌లు');
  });

  it('ignores an unknown stored value', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'xx');
    expect(readStoredLanguage()).toBeNull();
    expect(TestBed.inject(I18nService).lang()).toBe('en');
  });

  it('formats numbers with Indian digit grouping', () => {
    const i18n = TestBed.inject(I18nService);
    expect(i18n.formatNumber(1234567)).toBe('12,34,567');
    expect(i18n.formatCurrency(1234567.5)).toContain('12,34,567.50');
  });

  it('switcher writes the choice through the service', async () => {
    const fixture = TestBed.createComponent(LanguageSwitcherComponent);
    fixture.detectChanges();
    const select: HTMLSelectElement = fixture.nativeElement.querySelector('select');
    expect(select.options.length).toBe(5);
    select.value = 'ta';
    select.dispatchEvent(new Event('change'));
    // The lazy catalogue import can take longer under a full browser-suite load.
    await vi.waitFor(() => expect(TestBed.inject(I18nService).lang()).toBe('ta'));
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ta');
  });
});
