import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { ClientAuditsComponent } from './client-audits.component';
import { ClientAuditsService } from '../../../core/client-audits.service';

describe('Corrections link on the BranchDesk audit list', () => {
  const original = window.location.pathname;
  afterEach(() => window.history.replaceState({}, '', original));

  async function links(path: string) {
    window.history.replaceState({}, '', path);
    const audit = (id: string, status: string) => ({
      id, status, auditCode: id, auditType: 'FACTORY', frequency: 'MONTHLY',
      periodCode: `${new Date().getFullYear()}-01`,
    });
    const api = {
      list: () => of([audit('open', 'CORRECTION_PENDING'), audit('checking', 'REVERIFICATION_PENDING'), audit('running', 'IN_PROGRESS')]),
    };
    await TestBed.configureTestingModule({
      imports: [ClientAuditsComponent],
      providers: [provideHttpClient(), provideRouter([]), { provide: ClientAuditsService, useValue: api }],
    }).compileComponents();
    const fixture = TestBed.createComponent(ClientAuditsComponent);
    fixture.detectChanges();
    return [...fixture.nativeElement.querySelectorAll('a[href*="non-compliances"]')].map((a: any) => a.getAttribute('href'));
  }

  it('opens the correction page of each audit that awaits or has sent corrections', async () => {
    expect(await links('/branch/audits')).toEqual([
      '/branch/audits/open/non-compliances',
      '/branch/audits/checking/non-compliances',
    ]);
  });

  it('is not offered in LegitX, where corrections are not uploaded', async () => {
    expect(await links('/client/audits')).toEqual([]);
  });
});

describe('Audit list opened from a task', () => {
  it('goes straight to the evidence page of that audit', () => {
    const params = new BehaviorSubject(convertToParamMap({ auditId: 'a1' }));
    TestBed.overrideComponent(ClientAuditsComponent, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      imports: [ClientAuditsComponent],
      providers: [
        { provide: ClientAuditsService, useValue: { list: () => of([]) } },
        { provide: ActivatedRoute, useValue: { queryParamMap: params } },
      ],
    });
    const fixture = TestBed.createComponent(ClientAuditsComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedAudit).toEqual({ id: 'a1' });
    // A second search while the page is open.
    params.next(convertToParamMap({ auditId: 'a2' }));
    expect(fixture.componentInstance.selectedAudit).toEqual({ id: 'a2' });
  });
});
