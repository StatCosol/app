import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { page } from 'vitest/browser';
import { ActionTooltipService } from './action-tooltip.service';

describe.each(['client', 'branch', 'crm', 'auditor', 'contractor', 'payroll', 'cco'])('%s action descriptions', role => {
  it.each([390, 768, 1440])('escapes clipped cards and stays onscreen at %s px', async width => {
    await page.viewport(width, 900);
    const service = TestBed.inject(ActionTooltipService);
    service.start();
    const host = document.createElement(`app-${role}-layout`);
    host.className = 'workspace-ui';
    host.innerHTML = `<div style="position:fixed;top:0;right:0;width:80px;height:50px;overflow:hidden;transform:translateZ(0)">
      <button class="compact-action" data-action-label="Download the complete monthly attendance report" aria-describedby="existing-help">↓</button>
      </div><div style="position:fixed;top:0;left:0;right:0;height:12px;z-index:999999;background:red"></div>`;
    document.body.append(host);
    try {
      const button = host.querySelector('button')!;
      button.focus();
      const tip = document.getElementById('statco-action-description')!;
      expect(tip.hidden).toBe(false);
      expect(tip.textContent).toContain('monthly attendance');
      expect(tip.matches(':popover-open')).toBe(true);
      const rect = tip.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(8);
      expect(rect.right).toBeLessThanOrEqual(width - 8);
      expect(rect.top).toBeGreaterThanOrEqual(8);
      expect(rect.bottom).toBeLessThanOrEqual(892);
      expect(button.getAttribute('aria-describedby')).toContain('existing-help');
      expect(button.getAttribute('aria-describedby')).toContain(tip.id);
      expect(getComputedStyle(button, '::after').display).toBe('none');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(tip.hidden).toBe(true);
      expect(button.getAttribute('aria-describedby')).toBe('existing-help');
      button.dispatchEvent(new PointerEvent('pointerover', { pointerType: 'mouse', bubbles: true }));
      expect(tip.hidden).toBe(false);
      host.dispatchEvent(new Event('scroll'));
      expect(tip.hidden).toBe(true);
    } finally {
      service.ngOnDestroy();
      host.remove();
      TestBed.resetTestingModule();
    }
  });
});

it('supports shared icon buttons inside dialogs and removes stale descriptions', async () => {
  const service = TestBed.inject(ActionTooltipService);
  service.start();
  const dialog = document.createElement('dialog');
  dialog.innerHTML = '<button class="ui-icon-action" aria-label="Review document">✓</button>';
  document.body.append(dialog);
  try {
    dialog.showModal();
    const button = dialog.querySelector('button')!;
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const tip = document.getElementById('statco-action-description')!;
    expect(tip.textContent).toBe('Review document');
    expect(tip.matches(':popover-open')).toBe(true);
    button.remove();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(tip.hidden).toBe(true);
  } finally {
    service.ngOnDestroy();
    dialog.remove();
    TestBed.resetTestingModule();
  }
});
