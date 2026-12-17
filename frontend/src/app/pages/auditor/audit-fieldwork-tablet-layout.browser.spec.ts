import '@angular/compiler';
import { Component, Input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { page } from 'vitest/browser';
import { AuditFieldworkComponent } from '../../shared/audit-fieldwork/audit-fieldwork.component';

/** Puts the evidence panel in the space the audit workspace gives it beside the sidebar. */
@Component({
  standalone: true,
  imports: [AuditFieldworkComponent],
  template: `<div [style.width.px]="width"><app-audit-fieldwork auditId="audit-1" [auditor]="true" /></div>`,
})
class Host {
  @Input() width = 736;
}

const point = {
  id: 'p1',
  itemLabel: 'Register of employment',
  kind: 'DOCUMENT',
  status: 'NON_COMPLIED',
  remarks: 'Signatures missing',
  automatedRemarks: null,
  automationReviewed: false,
  revision: 1,
  reviewedAt: null,
  reviewedByName: null,
  mappedEvidenceToken: '',
  evidence: [],
  history: [],
};

async function mount(width: number) {
  TestBed.configureTestingModule({ imports: [Host], providers: [provideHttpClient(), provideHttpClientTesting()] });
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.width = width;
  fixture.detectChanges();
  TestBed.inject(HttpTestingController)
    .expectOne((r) => r.url.endsWith('/api/v1/audit-fieldwork/audit-1'))
    .flush({ audit: { id: 'audit-1', code: 'AUD-1', status: 'IN_PROGRESS' }, canEdit: true, availablePoints: 1, items: [point] });
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const select = root.querySelector('.review-footer select') as HTMLSelectElement;
  const style = getComputedStyle(select);
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = style.font;
  const needed = ctx.measureText(select.selectedOptions[0].text).width;
  const room = select.clientWidth - parseFloat(style.paddingLeft) - Math.max(parseFloat(style.paddingRight), 20);
  return { root, select, needed, room, layout: getComputedStyle(root.querySelector('.fw-layout')!).gridTemplateColumns };
}

describe('Evidence decision on a tablet held sideways', () => {
  beforeEach(async () => page.viewport(1024, 768));
  afterEach(() => TestBed.resetTestingModule());

  it('shows the whole chosen decision in the ~736px the workspace leaves beside the sidebar', async () => {
    const t = await mount(736);
    expect(t.select.selectedOptions[0].text).toBe('Correction needed / non-complied');
    expect(t.room).toBeGreaterThanOrEqual(t.needed);
    // Same arrangement as a tablet held upright: narrow point list, not the desktop 310px one.
    expect(t.layout.startsWith('240px')).toBe(true);
  });

  it('keeps the desktop arrangement when the panel has desktop room', async () => {
    const t = await mount(1078);
    expect(t.room).toBeGreaterThanOrEqual(t.needed);
    expect(t.layout.startsWith('310px')).toBe(true);
    const footer = t.root.querySelector('.review-footer')!;
    expect(getComputedStyle(footer).flexDirection).toBe('row');
    const save = t.root.querySelector('.review-actions button')!.getBoundingClientRect();
    expect(Math.round(save.top)).toBeLessThan(Math.round(t.select.getBoundingClientRect().bottom));
  });
});
