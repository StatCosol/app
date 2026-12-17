import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, it, expect } from 'vitest';
import { page } from '@vitest/browser/context';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BranchAuditObservationsComponent } from './branch-audit-observations.component';
import { AuthService } from '../../../core/auth.service';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { HelpdeskService } from '../../../core/helpdesk.service';
import { ToastService } from '../../../shared/toast/toast.service';

// A branch that already responded to an observation which the auditor has not
// published (the server now withholds it) gets a plain message, not a bare list.
const closureTicket = {
  id: 'ticket-1',
  subCategory: 'AUDIT_OBSERVATION_CLOSURE',
  status: 'OPEN',
  description: '[AUDIT_OBSERVATION_CLOSURE]\nObservation ID: hidden-observation\nRoot Cause: TEST',
  createdAt: '2092-01-10T00:00:00Z',
};

async function render(width: number, observations: any[], tickets: any[]) {
  await page.viewport(width, 900);
  const errors: string[] = [];
  await TestBed.configureTestingModule({
    imports: [BranchAuditObservationsComponent],
    providers: [
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
      { provide: AuthService, useValue: { getBranchIds: () => ['branch-1'] } },
      { provide: ClientBranchesService, useValue: { listAuditObservations: () => of(observations) } },
      { provide: HelpdeskService, useValue: { listTickets: () => of(tickets), getMessages: () => of([]) } },
      { provide: ToastService, useValue: { error: (m: string) => errors.push(m), success: () => {} } },
    ],
  }).compileComponents();
  const f = TestBed.createComponent(BranchAuditObservationsComponent);
  f.detectChanges();
  await f.whenStable();
  f.detectChanges();
  return { f, text: (f.nativeElement as HTMLElement).textContent || '', errors };
}

describe('Branch observations awaiting publication', () => {
  it.each([375, 1366])('explains findings that are not published yet at %spx', async (width) => {
    const { f, text, errors } = await render(width, [], [closureTicket]);
    expect(errors).toEqual([]);
    expect(text).toContain('Findings not yet published');
    expect(text).toContain('You will see the outcome once the findings are published');
    expect(text).not.toContain('will appear here again');
    expect(text).toContain('No published observations for this branch');
    const notice = f.nativeElement.querySelector('[role="status"]') as HTMLElement;
    expect(notice.scrollWidth).toBeLessThanOrEqual(notice.clientWidth + 1);
    f.destroy();
    TestBed.resetTestingModule();
  });

  it('shows no notice when every responded observation is published', async () => {
    const obs = { id: 'hidden-observation', observation: 'TEST', status: 'OPEN', risk: 'LOW' };
    const { f, text } = await render(1366, [obs], [closureTicket]);
    expect(text).not.toContain('Findings not yet published');
    f.destroy();
    TestBed.resetTestingModule();
  });
});
