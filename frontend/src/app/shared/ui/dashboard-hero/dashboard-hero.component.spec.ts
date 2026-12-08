import { describe, expect, it } from 'vitest';
import { DashboardHeroComponent } from './dashboard-hero.component';

describe('DashboardHeroComponent', () => {
  it('clamps ring values, formats display, and picks severity stroke colors', () => {
    const component = new DashboardHeroComponent();
    component.eyebrow = 'Executive Command · Live';
    component.title = 'CEO Dashboard';
    component.ringValue = 115;
    component.ringLabel = '30d Compliance';
    component.metrics = [
      { label: 'Clients', value: 24, tone: 'sky' },
      { label: 'Overdue', value: 3, tone: 'red' },
    ];

    expect(component.clampedRing).toBe(100);
    expect(component.ringDisplay).toBe('100%');
    expect(component.ringStrokeColor).toBe('#34d399');
    expect(component.ringDashOffset).toBeCloseTo(0, 4);

    component.ringValue = 62;
    expect(component.ringStrokeColor).toBe('#fbbf24');

    component.ringValue = 30;
    expect(component.ringStrokeColor).toBe('#f87171');
  });

  it('handles null, negative, and explicit ring tones safely', () => {
    const component = new DashboardHeroComponent();
    component.ringValue = null;
    expect(component.clampedRing).toBe(0);
    expect(component.ringDashOffset).toBeCloseTo(component.ringCircumference, 4);

    component.ringValue = -10;
    expect(component.clampedRing).toBe(0);

    component.ringTone = 'sky';
    component.dotTone = 'amber';
    expect(component.ringStrokeColor).toBe('#38bdf8');
    expect(component.dotClass).toBe('hero-dot--amber');
  });
});
