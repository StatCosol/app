import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditeeAuditDocumentsComponent } from '../../shared/statutory-audit-entry/auditee-audit-documents.component';

describe('Audit documents: checklist pages', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    document.querySelectorAll('app-auditee-audit-documents').forEach((e) => e.remove());
  });

  it.each(['Next', 'Previous'])('brings the first point of the new page into view after %s', async (label) => {
    vi.spyOn(AuditeeAuditDocumentsComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    TestBed.configureTestingModule({
      imports: [AuditeeAuditDocumentsComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(AuditeeAuditDocumentsComponent);
    Object.assign(fixture.componentInstance, {
      loading: false,
      audits: [{ id: 'a1', auditCode: 'AUD-1', periodCode: '2078-03' }],
      auditId: 'a1',
      page: label === 'Next' ? 1 : 2,
      items: Array.from({ length: 25 }, (_, i) => ({ id: 'p' + (i + 1), serial: i + 1, category: 'General', description: 'Point ' + (i + 1), statute: 'Act' })),
    });
    fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('nav.pagination button')].find(
      (b: HTMLButtonElement) => b.textContent?.trim() === label,
    ) as HTMLButtonElement;
    button.focus();
    button.click();
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 20));
    const expected = label === 'Next' ? 'POINT 21' : 'POINT 1';
    const first = fixture.nativeElement.querySelector('article.point');
    expect(scrolled.length).toBe(1);
    expect(scrolled[0].textContent).toContain(expected);
    expect(scrolled[0]).toBe(first);
    // Keyboard focus follows: not left on Next, not lost when Previous becomes disabled.
    expect(document.activeElement).toBe(first);
  });
});
