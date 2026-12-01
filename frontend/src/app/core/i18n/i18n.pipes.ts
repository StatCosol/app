import { Pipe, PipeTransform, inject } from '@angular/core';
import { I18nService } from './i18n.service';

/**
 * `{{ 'Apply leave' | t }}` or `{{ 'Hello {name}' | t: { name: user } }}`.
 * Impure so a language switch re-renders; the lookup is a single object read,
 * and the signal read inside also marks OnPush views dirty.
 */
@Pipe({ name: 't', standalone: true, pure: false })
export class TranslatePipe implements PipeTransform {
  private readonly i18n = inject(I18nService);
  transform(text: string | null | undefined, params?: Record<string, string | number | null | undefined>): string {
    return this.i18n.t(text, params);
  }
}

/** Locale-aware date, e.g. `{{ d | ldate: 'd MMM y' }}` (month names follow the language). */
@Pipe({ name: 'ldate', standalone: true, pure: false })
export class LocalDatePipe implements PipeTransform {
  private readonly i18n = inject(I18nService);
  transform(value: unknown, pattern = 'date'): string {
    return this.i18n.formatDate(value, pattern);
  }
}

/** Indian digit grouping: `{{ 1234567 | lnum }}` → 12,34,567; `| lnum: 2` keeps 2 decimals. */
@Pipe({ name: 'lnum', standalone: true, pure: false })
export class LocalNumberPipe implements PipeTransform {
  private readonly i18n = inject(I18nService);
  transform(value: unknown, minFraction = 0, maxFraction?: number): string {
    return this.i18n.formatNumber(value, minFraction, maxFraction ?? Math.max(minFraction, 2));
  }
}

export const I18N_PIPES = [TranslatePipe, LocalDatePipe, LocalNumberPipe] as const;
