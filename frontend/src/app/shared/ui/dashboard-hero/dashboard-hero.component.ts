import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';

export interface HeroMetric {
  label: string;
  value: string | number;
  tone?: 'default' | 'emerald' | 'amber' | 'red' | 'sky';
}

@Component({
  selector: 'ui-dashboard-hero',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule],
  template: `
    <section class="hero-shell">
      <div class="hero-glow hero-glow--left" aria-hidden="true"></div>
      <div class="hero-glow hero-glow--right" aria-hidden="true"></div>

      <div class="hero-main">
        <div class="hero-copy">
          @if (eyebrow) {
            <div class="hero-eyebrow">
              @if (liveDot) {
                <span class="hero-dot" [ngClass]="dotClass" aria-hidden="true"></span>
              }
              <span>{{ eyebrow }}</span>
            </div>
          }
          <h1 class="hero-title">{{ title }}</h1>
          @if (subtitle) {
            <p class="hero-subtitle">{{ subtitle }}</p>
          }
        </div>

        <div class="hero-side">
          @if (ringValue !== null && ringValue !== undefined) {
            <div class="hero-ring-card" [attr.aria-label]="ringLabel + ': ' + clampedRing + '%'">
              <svg class="hero-ring-svg" viewBox="0 0 64 64" width="60" height="60" aria-hidden="true">
                <circle cx="32" cy="32" r="26" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="6"></circle>
                <circle
                  cx="32"
                  cy="32"
                  r="26"
                  fill="none"
                  [attr.stroke]="ringStrokeColor"
                  stroke-width="6"
                  stroke-linecap="round"
                  [attr.stroke-dasharray]="ringCircumference"
                  [attr.stroke-dashoffset]="ringDashOffset"
                  transform="rotate(-90 32 32)">
                </circle>
              </svg>
              <div class="hero-ring-meta">
                <strong class="hero-ring-value">{{ ringDisplay }}</strong>
                <span class="hero-ring-label">{{ ringLabel }}</span>
              </div>
            </div>
          }

          <div class="hero-actions">
            <ng-content select="[slot=actions]"></ng-content>
          </div>
        </div>
      </div>

      @if (metrics.length) {
        <div class="hero-metrics">
          @for (m of metrics; track m.label) {
            <div class="hero-metric" [ngClass]="'tone-' + (m.tone || 'default')">
              <span class="hero-metric-label">{{ m.label }}</span>
              <strong class="hero-metric-value">{{ m.value }}</strong>
            </div>
          }
        </div>
      }
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
      }

      .hero-shell {
        position: relative;
        overflow: hidden;
        border-radius: 20px;
        padding: 1.5rem 1.75rem;
        background: linear-gradient(135deg, #071734 0%, #0a1f44 52%, #15386e 100%);
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow:
          0 16px 36px -14px rgba(10, 31, 68, 0.42),
          0 4px 12px -4px rgba(10, 31, 68, 0.2);
        color: #ffffff;
      }

      .hero-glow {
        position: absolute;
        border-radius: 9999px;
        pointer-events: none;
        filter: blur(48px);
        opacity: 0.35;
      }

      .hero-glow--left {
        width: 240px;
        height: 240px;
        top: -110px;
        left: -60px;
        background: #2563eb;
      }

      .hero-glow--right {
        width: 260px;
        height: 260px;
        right: -70px;
        bottom: -130px;
        background: #10b981;
      }

      .hero-main {
        position: relative;
        z-index: 1;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 1.25rem;
      }

      .hero-copy {
        flex: 1 1 320px;
        min-width: 0;
      }

      .hero-eyebrow {
        display: inline-flex;
        align-items: center;
        gap: 0.45rem;
        padding: 0.24rem 0.7rem;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.1);
        border: 1px solid rgba(255, 255, 255, 0.16);
        font-size: 0.7rem;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: #cbd5e1;
        margin-bottom: 0.65rem;
      }

      .hero-dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        display: inline-block;
      }

      .hero-dot--emerald {
        background: #34d399;
        box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.25);
      }

      .hero-dot--amber {
        background: #fbbf24;
        box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.25);
      }

      .hero-dot--sky {
        background: #38bdf8;
        box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.25);
      }

      .hero-title {
        margin: 0;
        font-size: clamp(1.4rem, 2.2vw, 1.85rem);
        font-weight: 800;
        line-height: 1.2;
        letter-spacing: -0.02em;
        color: #ffffff;
      }

      .hero-subtitle {
        margin: 0.4rem 0 0;
        font-size: 0.875rem;
        line-height: 1.5;
        color: rgba(226, 232, 240, 0.85);
        max-width: 640px;
      }

      .hero-side {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.85rem;
      }

      .hero-ring-card {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.55rem 0.9rem;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.09);
        border: 1px solid rgba(255, 255, 255, 0.16);
        backdrop-filter: blur(8px);
      }

      .hero-ring-svg {
        flex-shrink: 0;
      }

      .hero-ring-meta {
        display: flex;
        flex-direction: column;
      }

      .hero-ring-value {
        font-size: 1.25rem;
        font-weight: 800;
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
        color: #ffffff;
      }

      .hero-ring-label {
        font-size: 0.7rem;
        font-weight: 600;
        color: rgba(226, 232, 240, 0.82);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        margin-top: 0.15rem;
      }

      .hero-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }

      .hero-metrics {
        position: relative;
        z-index: 1;
        margin-top: 1.15rem;
        padding-top: 1rem;
        border-top: 1px solid rgba(255, 255, 255, 0.12);
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
        gap: 0.65rem;
      }

      .hero-metric {
        padding: 0.55rem 0.8rem;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.07);
        border: 1px solid rgba(255, 255, 255, 0.1);
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
      }

      .hero-metric-label {
        font-size: 0.68rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: rgba(203, 213, 225, 0.86);
      }

      .hero-metric-value {
        font-size: 1.05rem;
        font-weight: 800;
        font-variant-numeric: tabular-nums;
        color: #ffffff;
      }

      .hero-metric.tone-emerald .hero-metric-value {
        color: #6ee7b7;
      }

      .hero-metric.tone-amber .hero-metric-value {
        color: #fcd34d;
      }

      .hero-metric.tone-red .hero-metric-value {
        color: #fca5a5;
      }

      .hero-metric.tone-sky .hero-metric-value {
        color: #7dd3fc;
      }

      @media (max-width: 640px) {
        .hero-shell {
          padding: 1.15rem 1.15rem;
          border-radius: 16px;
        }
        .hero-metrics {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
    `,
  ],
})
export class DashboardHeroComponent {
  @Input() eyebrow = '';
  @Input() title = '';
  @Input() subtitle = '';
  @Input() liveDot = true;
  @Input() dotTone: 'emerald' | 'amber' | 'sky' = 'emerald';
  @Input() ringValue: number | null = null;
  @Input() ringLabel = '';
  @Input() ringSuffix = '%';
  @Input() ringTone: 'auto' | 'emerald' | 'amber' | 'red' | 'sky' = 'auto';
  @Input() metrics: HeroMetric[] = [];

  readonly ringCircumference = 2 * Math.PI * 26;

  get clampedRing(): number {
    const raw = Number(this.ringValue ?? 0);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.min(100, raw));
  }

  get ringDisplay(): string {
    const rounded = Math.round(this.clampedRing);
    return `${rounded}${this.ringSuffix}`;
  }

  get ringDashOffset(): number {
    return this.ringCircumference * (1 - this.clampedRing / 100);
  }

  get ringStrokeColor(): string {
    if (this.ringTone === 'emerald') return '#34d399';
    if (this.ringTone === 'amber') return '#fbbf24';
    if (this.ringTone === 'red') return '#f87171';
    if (this.ringTone === 'sky') return '#38bdf8';
    if (this.clampedRing >= 80) return '#34d399';
    if (this.clampedRing >= 55) return '#fbbf24';
    return '#f87171';
  }

  get dotClass(): string {
    return `hero-dot--${this.dotTone}`;
  }
}
