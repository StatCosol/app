import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { page, userEvent } from 'vitest/browser';
import { ActionTooltipService } from './action-tooltip.service';

it.each(['data-action-label', 'aria-label', 'title'])('refreshes a focused toggle when %s changes', async attribute => {
  await page.viewport(390, 900);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const service = TestBed.inject(ActionTooltipService);
  service.start();
  const button = document.createElement('button');
  button.textContent = 'Raise Ticket';
  button.className = 'compact-action';
  button.style.cssText = 'position:fixed;right:0;top:0';
  button.setAttribute(attribute, 'Raise Ticket');
  button.setAttribute('aria-describedby', 'existing-help');
  button.addEventListener('click', () => button.setAttribute(attribute, 'Hide Form — close the ticket entry form'));
  document.body.append(button);
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  try {
    button.focus();
    const tip = document.getElementById('statco-action-description')!;
    expect(tip.textContent).toBe('Raise Ticket');
    // Keyboard activation leaves focus on the same control.
    await userEvent.keyboard('{Enter}');
    await flush();
    expect(button.getAttribute(attribute)).toBe('Hide Form — close the ticket entry form');
    expect(document.activeElement).toBe(button);
    expect(tip.textContent).toBe('Hide Form — close the ticket entry form');
    expect(tip.hidden).toBe(false);
    expect(tip.getBoundingClientRect().right).toBeLessThanOrEqual(382);
    expect(button.getAttribute('aria-describedby')).toBe('existing-help statco-action-description');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    button.setAttribute(attribute, 'Raise Ticket');
    await flush();
    expect(tip.hidden).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe('existing-help');
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    button.removeAttribute(attribute);
    await flush();
    expect(tip.hidden).toBe(true);
  } finally {
    service.ngOnDestroy();
    button.remove();
    TestBed.resetTestingModule();
  }
});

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
