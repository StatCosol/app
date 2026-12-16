import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { I18nService, LangCode, isLangCode } from './i18n.service';

/**
 * Compact language picker. A native <select> is used on purpose: on phones it
 * opens the OS picker, which renders every script with the system font.
 */
@Component({
  selector: 'app-language-switcher',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label class="lang-switch" [class.lang-switch--dark]="tone === 'dark'" [class.lang-switch--compact]="compact" (click)="$event.stopPropagation()">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
        <path stroke-linecap="round" stroke-linejoin="round" d="M10.5 21l5.25-11.25L21 21m-9-3h7.5M3 5.621a48.474 48.474 0 016-.371m0 0c1.12 0 2.233.038 3.334.114M9 5.25V3m3.334 2.364C11.176 10.658 7.69 15.08 3 17.502m9.334-12.138c.896.061 1.785.147 2.666.257m-4.589 8.495a18.023 18.023 0 01-3.827-5.802"/>
      </svg>
      <span class="sr-only">Language / भाषा</span>
      <select [value]="i18n.lang()" (change)="choose($any($event.target).value)" aria-label="Language / भाषा">
        @for (l of i18n.languages; track l.code) {
          <option [value]="l.code" [attr.lang]="l.code">{{ l.nativeName }}</option>
        }
      </select>
    </label>
  `,
  styles: [`
    :host { display: flex; flex-shrink: 0; }
    .lang-switch { margin: 0; display: inline-flex; align-items: center; gap: 4px; padding: 4px 6px; border: 1px solid #e2e8f0;
      border-radius: 10px; background: #fff; color: #334155; cursor: pointer; min-height: 36px; }
    .lang-switch svg { width: 16px; height: 16px; flex-shrink: 0; color: #4f46e5; }
    .lang-switch select { border: 0; background: transparent; font: inherit; font-size: 13px; font-weight: 600;
      color: inherit; padding: 2px 2px; cursor: pointer; max-width: 92px; appearance: auto; }
    .lang-switch select:focus { outline: none; }
    .lang-switch:focus-within { box-shadow: 0 0 0 2px #a5b4fc; }
    .lang-switch--dark { background: rgba(255,255,255,.08); border-color: rgba(255,255,255,.2); color: #fff; }
    .lang-switch--dark svg { color: #c7d2fe; }
    .lang-switch--dark option { color: #0f172a; }
    /* Crowded headers: only the icon shows; the select still covers it and opens the picker. */
    @media (max-width: 1279.98px) {
      .lang-switch--compact { position: relative; justify-content: center; width: 44px; height: 44px; padding: 0; }
      .lang-switch--compact svg { width: 20px; height: 20px; }
      .lang-switch--compact select { position: absolute; inset: 0; width: 100%; height: 100%; max-width: none; opacity: 0; }
    }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); border: 0; }
  `],
})
export class LanguageSwitcherComponent {
  readonly i18n = inject(I18nService);
  @Input() tone: 'light' | 'dark' = 'light';
  /** Icon only below desktop width, for headers with many controls. */
  @Input() compact = false;

  choose(code: string): void {
    if (isLangCode(code)) void this.i18n.use(code as LangCode);
  }
}
