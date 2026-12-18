import '@angular/compiler';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { page, userEvent } from 'vitest/browser';
import { AuthService } from '../../core/auth.service';
import { AskStatcoComponent } from '../../shared/components/ask-statco/ask-statco.component';
import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';

@Component({ standalone: true, template: '' })
class BlankPage {}

/** The audit workspace as it sits in the portal: sticky header above, Ask StatCo button below. */
@Component({
  standalone: true,
  imports: [AuditorAuditWorkspaceComponent, AskStatcoComponent],
  template: `
    <header class="sticky top-0 z-40 bg-white" style="height: 64px">Portal header</header>
    <main><app-auditor-audit-workspace /></main>
    <app-ask-statco />
  `,
})
class Portal {}

async function openDialog() {
  vi.spyOn(AuditorAuditWorkspaceComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [Portal],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([{ path: '**', component: BlankPage }]),
      { provide: AuthService, useValue: { isLoggedIn: () => true, sessionReset$: new Subject<void>() } },
    ],
  });
  await TestBed.inject(Router).navigateByUrl('/auditor/audits/a1/workspace');
  const fixture = TestBed.createComponent(Portal);
  const workspace = fixture.debugElement.children.find((d) => d.name === 'main')!.children[0].componentInstance as AuditorAuditWorkspaceComponent;
  Object.assign(workspace as any, { auditId: 'a1', loading: false, audit: { id: 'a1', status: 'IN_PROGRESS' } });
  fixture.detectChanges();
  await fixture.whenStable();
  const root: HTMLElement = fixture.nativeElement;
  const opener = root.querySelector<HTMLButtonElement>('button[aria-label="Publish Preliminary Findings"]')!;
  opener.closest('details')!.open = true;
  opener.focus();
  opener.click();
  fixture.detectChanges();
  await fixture.whenStable();
  await new Promise((r) => setTimeout(r));
  return { fixture, root, opener, dialog: () => root.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]') };
}

/** Whether `node` is the topmost thing at its own centre. */
const onTop = (node: Element) => {
  const box = node.getBoundingClientRect();
  return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
};

describe('Publish Preliminary Findings dialog', () => {
  beforeEach(async () => page.viewport(1024, 768));
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('is a modal dialog that takes focus and keeps Tab inside it', async () => {
    const t = await openDialog();
    const dialog = t.dialog()!;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('aria-labelledby')).toBe('preliminary-dialog-title');
    expect(dialog.contains(document.activeElement)).toBe(true);
    for (let i = 0; i < 8; i++) {
      await userEvent.keyboard('{Tab}');
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it('closes on Escape and gives focus back to the button that opened it', async () => {
    const t = await openDialog();
    expect(t.root.querySelector('.modal-card')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    t.fixture.detectChanges();
    expect(t.root.querySelector('.modal-card')).toBeNull();
    expect(document.activeElement).toBe(t.opener);
  });

  it('covers the portal header and the Ask StatCo button', async () => {
    const t = await openDialog();
    expect(onTop(t.root.querySelector('header')!)).toBe(false);
    expect(onTop(t.root.querySelector('.ask-launcher')!)).toBe(false);
    expect(onTop(t.dialog()!)).toBe(true);
  });
});
