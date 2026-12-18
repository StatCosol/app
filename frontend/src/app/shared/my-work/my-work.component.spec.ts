import { page as browserPage } from 'vitest/browser';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { vi } from 'vitest';
import { MyWorkComponent } from './my-work.component';
import { AuthService } from '../../core/auth.service';

const response = {
  items: [
    {
      id: '1',
      title: 'Upload monthly attendance',
      description: 'Confirm the recorded days before submitting.',
      module: 'COMPLIANCE',
      status: 'OPEN',
      priority: 'HIGH',
      client_id: 'c',
      branch_id: 'b',
      company_name: 'Example Company',
      branch_name: 'North Branch',
      due_date: '2026-09-12',
      overdue: true,
    },
  ],
  summary: { all: 1, active: 1, overdue: 1, soon: 0, returned: 0, closed: 0 },
  pagination: { page: 1, total: 1 },
  limit: 25,
  companies: [{ id: 'c', name: 'Example Company' }],
  branches: [{ id: 'b', name: 'North Branch', clientId: 'c' }],
  modules: ['COMPLIANCE'],
  asOf: '2026-09-12',
  generatedAt: '2026-09-12T09:00:00Z',
};
describe('My Work browser behavior', () => {
  let http: HttpTestingController;
  let params: BehaviorSubject<any>;
  let router: any;
  beforeEach(() => {
    params = new BehaviorSubject(convertToParamMap({ branchId: 'b', month: '2026-09' }));
    router = {
      url: '/branch/my-work',
      navigate: vi.fn().mockResolvedValue(true),
      createUrlTree: vi.fn(),
      serializeUrl: () => '/branch/compliance/status',
      events: new BehaviorSubject(null),
    };
    TestBed.configureTestingModule({
      imports: [MyWorkComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { queryParamMap: params, snapshot: {} } },
        { provide: Router, useValue: router },
        { provide: AuthService, useValue: { hasModule: () => true } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });
  function mount() {
    const f = TestBed.createComponent(MyWorkComponent);
    f.detectChanges();
    return f;
  }
  it('opens the exact audit for checkpoint evidence, for the branch and the auditor', () => {
    const f = mount();
    http.expectOne((r) => r.url.endsWith('/tasks/workspace')).flush(response);
    const item = { ...response.items[0], module: 'AUDIT', reference_type: 'AUDIT_CHECKPOINTS', reference_id: 'a1', audit_id: 'a1' } as any;
    expect(f.componentInstance.workArea(item)).toBe('/branch/audits');
    expect(f.componentInstance.workContext(item)).toEqual({ auditId: 'a1' });
    router.url = '/auditor/my-work';
    expect(f.componentInstance.workArea(item)).toBe('/auditor/audits/a1/workspace');
    expect(f.componentInstance.workContext(item)).toEqual({ tab: 'checklist' });
  });
  it('routes audit and CRM filing tasks to their scoped source records', () => {
    const f = mount();
    http.expectOne((r) => r.url.endsWith('/tasks/workspace')).flush(response);
    router.url = '/auditor/my-work';
    const item = {
      ...response.items[0],
      reference_id: 'nc',
      reference_type: 'AUDIT_NON_COMPLIANCE',
      audit_id: 'audit-a',
    } as any;
    expect(f.componentInstance.workArea(item)).toBe('/auditor/audits/audit-a/workspace');
    router.url = '/crm/my-work';
    item.reference_type = 'RENEWAL_FILING';
    item.reference_id = 'filing-a';
    expect(f.componentInstance.workArea(item)).toBe('/crm/returns');
    expect(f.componentInstance.workContext(item).filingId).toBe('filing-a');
    f.destroy();
  });
  it('opens an auditor\'s audit, late correction and query where each is handled', () => {
    const f = mount();
    http.expectOne((r) => r.url.endsWith('/tasks/workspace')).flush(response);
    router.url = '/auditor/my-work';
    const c = f.componentInstance;
    const audit = { ...response.items[0], reference_type: 'AUDIT', audit_id: 'audit-a', status: 'OPEN' } as any;
    expect(c.workArea(audit)).toBe('/auditor/audits/audit-a/workspace');
    expect(c.workContext(audit)).toEqual({});
    expect(c.workAreaLabel(audit)).toBe('Open audit');
    expect(c.nextStep(audit)).toContain('has not been started');
    const late = { ...audit, reference_type: 'AUDIT_OVERDUE_NC' };
    expect(c.workArea(late)).toBe('/auditor/audits/audit-a/workspace');
    expect(c.workContext(late)).toEqual({ tab: 'corrected' });
    expect(c.workAreaLabel(late)).toBe('Open corrections');
    // The stored "verify corrected document" task opens the same tab.
    expect(c.workContext({ ...audit, reference_type: 'AUDIT_NON_COMPLIANCE' })).toEqual({ tab: 'corrected' });
    const query = { ...audit, reference_type: 'NOTIFICATION_THREAD', audit_id: null };
    expect(c.workArea(query)).toBe('/auditor/notifications');
    expect(c.workAreaLabel(query)).toBe('Open Notifications');
    f.destroy();
  });
  it('opens the register check for the CRM and Admin, and the correction for Payroll', () => {
    const f = mount();
    http.expectOne((r) => r.url.endsWith('/tasks/workspace')).flush(response);
    const c = f.componentInstance;
    const item = { ...response.items[0], reference_type: 'REGISTER_REVIEW', reference_id: 'reg-a', client_id: 'client-a' } as any;
    for (const portal of ['crm', 'admin']) {
      router.url = `/${portal}/my-work`;
      expect(c.workArea(item)).toBe(`/${portal}/registers`);
      expect(c.workContext(item)).toEqual({ registerId: 'reg-a' });
    }
    router.url = '/payroll/my-work';
    expect(c.workArea(item)).toBe('/payroll/clients/client-a/registers');
    expect(c.nextStep(item)).toContain('prepare the register again');
    f.destroy();
  });
  it('keeps a single client company visible when the task queue is empty', () => {
    router.url = '/client/my-work';
    const f = mount();
    http
      .expectOne((r) => r.url.endsWith('/tasks/workspace'))
      .flush({
        ...response,
        items: [],
        pagination: { page: 1, total: 0 },
      });
    f.detectChanges();
    expect(f.nativeElement.querySelector('select[name=company]')).toBeNull();
    expect(f.nativeElement.querySelector('.company-context').textContent).toContain('Example Company');
    expect(f.nativeElement.querySelector('h1').textContent).toContain('Action Queue');
    expect(router.createUrlTree).toHaveBeenCalledWith(
      ['/', 'client', 'monthly-close'],
      expect.objectContaining({ queryParams: { branchId: 'b' } }),
    );
    expect(f.componentInstance.company).toBe('c');
    f.componentInstance.reset();
    expect(f.componentInstance.company).toBe('c');
    expect(f.componentInstance.visibleBranches).toEqual(response.branches);
    f.destroy();
  });
  it.each(['client', 'branch'])('ignores stale company URLs and recovers in the %s portal', (portal) => {
    router.url = '/' + portal + '/my-work';
    params.next(convertToParamMap({ clientId: 'foreign-company' }));
    const f = mount();
    const initial = http.expectOne((r) => r.url.endsWith('/tasks/workspace'));
    expect(initial.request.params.has('clientId')).toBe(false);
    initial.flush({}, { status: 503, statusText: 'Unavailable' });
    f.componentInstance.reset();
    expect(router.navigate).toHaveBeenCalledWith([], expect.objectContaining({
      queryParams: expect.objectContaining({ clientId: null }),
    }));
    f.componentInstance.load();
    const retry = http.expectOne((r) => r.url.endsWith('/tasks/workspace'));
    expect(retry.request.params.has('clientId')).toBe(false);
    retry.flush(response);
    f.detectChanges();
    expect(f.componentInstance.company).toBe('c');
    expect(f.nativeElement.querySelector('.company-context').textContent).toContain('Example Company');
    expect(f.nativeElement.querySelector('select[name=company]')).toBeNull();
    f.destroy();
  });
  it('retains company URL filters for staff queues', () => {
    router.url = '/crm/my-work';
    params.next(convertToParamMap({ clientId: 'assigned-company' }));
    const f = mount();
    const request = http.expectOne((r) => r.url.endsWith('/tasks/workspace'));
    expect(request.request.params.get('clientId')).toBe('assigned-company');
    request.flush(response);
    f.destroy();
  });
  it('renders reconciled cards, selected context and next-step guidance', () => {
    const f = mount();
    const req = http.expectOne((r) => r.url.endsWith('/tasks/workspace'));
    expect(req.request.params.get('branchId')).toBe('b');
    expect(req.request.params.get('month')).toBe('2026-09');
    req.flush(response);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Upload monthly attendance');
    expect(f.nativeElement.textContent).toContain('1 task');
    const button = [...f.nativeElement.querySelectorAll('button')].find((b: any) =>
      b.textContent.includes('Review next step'),
    ) as HTMLButtonElement;
    button.click();
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('locate this task');
    f.destroy();
  });
  it('cancels prior requests and clears stale results when the branch changes', () => {
    const f = mount();
    const old = http.expectOne((r) => r.url.endsWith('/tasks/workspace'));
    params.next(convertToParamMap({ branchId: 'b2' }));
    expect(old.cancelled).toBe(true);
    expect(f.componentInstance.result()).toBeNull();
    const current = http.expectOne((r) => r.params.get('branchId') === 'b2');
    current.flush({ ...response, items: [], pagination: { page: 1, total: 0 } });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('No tasks match');
    expect(f.nativeElement.textContent).not.toContain('Upload monthly attendance');
    f.destroy();
  });
  it('shows a retryable error instead of zero totals', () => {
    const f = mount();
    http
      .expectOne((r) => r.url.endsWith('/tasks/workspace'))
      .flush({}, { status: 503, statusText: 'Unavailable' });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('could not be loaded');
    expect(f.componentInstance.result()).toBeNull();
    f.componentInstance.load();
    http.expectOne((r) => r.url.endsWith('/tasks/workspace')).flush(response);
    expect(f.componentInstance.error()).toBe('');
    f.destroy();
  });
  it('resets branch and pagination when the company changes', () => {
    const f = mount();
    http.expectOne((r) => r.url.endsWith('/tasks/workspace')).flush(response);
    router.url = '/crm/my-work';
    f.componentInstance.company = 'new';
    f.componentInstance.page = 4;
    f.componentInstance.companyChanged();
    expect(router.navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({
        queryParams: expect.objectContaining({ clientId: 'new', branchId: null, page: 1 }),
      }),
    );
    f.destroy();
  });
  it('fits desktop and mobile widths with readable next steps', async () => {
    const f = mount();
    http.expectOne((r) => r.url.endsWith('/tasks/workspace')).flush(response);
    const shell = document.createElement('div');
    shell.className = 'workspace-ui';
    const main = document.createElement('main');
    shell.append(main);
    document.body.append(shell);
    main.append(f.nativeElement);
    f.componentInstance.selected.set(response.items[0] as any);
    f.detectChanges();
    for (const [width, name] of [
      [1280, 'desktop'],
      [390, 'mobile'],
    ] as const) {
      await browserPage.viewport(width, 2400);
      await f.whenStable();
      expect(f.nativeElement.querySelector('.work-page').scrollWidth).toBeLessThanOrEqual(width);
      expect(
        f.nativeElement.querySelector('input.workspace-search').getBoundingClientRect().height,
      ).toBeLessThanOrEqual(56);
      await browserPage.screenshot({
        element: f.nativeElement,
        path: '../../../../../docs/reviews/2026-09-12/my-work-' + name + '.png',
      });
    }
    f.destroy();
    shell.remove();
  });

  it.each(['crm','auditor','payroll','cco','ceo','admin','contractor'])('starts %s work with clients, then branches and scoped tasks', (portal) => {
    router.url = '/' + portal + '/my-work';
    params.next(convertToParamMap({}));
    const f = mount();
    const group = {id:'c',name:'Example Company',total:80,overdue:20,returned:3,due_date:'2026-09-12'};
    http.expectOne(r => r.url.endsWith('/tasks/workspace')).flush({...response,clientGroups:[group],pagination:{page:1,total:80}});
    f.detectChanges();
    expect(f.nativeElement.querySelectorAll('.work-group').length).toBe(1);
    expect(f.nativeElement.querySelector('.work-group').textContent).toContain('80');
    expect(f.nativeElement.querySelector('.task-list')).toBeNull();
    f.nativeElement.querySelector('.work-group button').click();
    expect(router.navigate).toHaveBeenLastCalledWith([],expect.objectContaining({queryParams:expect.objectContaining({clientId:'c',branchId:null,page:1})}));
    params.next(convertToParamMap({clientId:'c'}));
    http.expectOne(r => r.params.get('clientId') === 'c').flush({...response,branchGroups:[{...group,id:'b',name:'North Branch'}]});
    f.detectChanges();
    expect(f.componentInstance.groupLevel).toBe('branch');
    f.nativeElement.querySelector('.work-group button').click();
    expect(router.navigate).toHaveBeenLastCalledWith([],expect.objectContaining({queryParams:expect.objectContaining({clientId:'c',branchId:'b',page:1})}));
    params.next(convertToParamMap({clientId:'c',branchId:'b'}));
    http.expectOne(r => r.params.get('branchId') === 'b').flush(response);
    f.detectChanges();
    expect(f.nativeElement.querySelector('.task-list').textContent).toContain('Upload monthly attendance');
    f.destroy();
  });
  it.each(['client','branch'])('starts %s at its own branches without exposing a client picker', (portal) => {
    router.url = '/' + portal + '/my-work'; params.next(convertToParamMap({}));
    const f = mount();
    http.expectOne(r => !r.params.has('clientId')).flush({...response,branchGroups:[{id:'b',name:'North Branch',total:1,overdue:1,returned:0,due_date:null}]});
    f.detectChanges();
    expect(f.componentInstance.groupLevel).toBe('branch');
    expect(f.nativeElement.querySelector('select[name="company"]')).toBeNull();
    expect(f.nativeElement.querySelector('.work-group').textContent).toContain('North Branch');
    f.destroy();
  });
  it('keeps general work reachable and clears its special filter on client changes', () => {
    router.url='/admin/my-work'; params.next(convertToParamMap({})); const f=mount();
    http.expectOne(r=>r.url.endsWith('/tasks/workspace')).flush({...response,clientGroups:[]});
    f.componentInstance.openGroup({id:null,name:'General work',total:1,overdue:0,returned:0,due_date:null});
    expect(router.navigate).toHaveBeenLastCalledWith([],expect.objectContaining({queryParams:expect.objectContaining({unassigned:'client'})}));
    params.next(convertToParamMap({unassigned:'client'}));
    http.expectOne(r=>r.params.get('unassigned')==='client').flush(response);
    expect(f.componentInstance.groupLevel).toBeNull();
    f.componentInstance.company='c'; f.componentInstance.companyChanged();
    expect(f.componentInstance.unassigned).toBe(''); f.destroy();
  });
  it('keeps grouped cards usable on desktop, tablet and mobile', async () => {
    router.url='/crm/my-work';params.next(convertToParamMap({}));const f=mount();
    http.expectOne(r=>r.url.endsWith('/tasks/workspace')).flush({...response,summary:{all:80,active:80,overdue:20,returned:3,closed:0,soon:0},pagination:{page:1,total:80},clientGroups:[{id:'c',name:'Example Company',total:80,overdue:20,returned:3,due_date:null}]});
    document.body.append(f.nativeElement);
    for(const width of [1440,768,390]) {
      await browserPage.viewport(width,1800);f.detectChanges();await f.whenStable();
      const grid=f.nativeElement.querySelector('.work-groups');expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth+1);
      expect(f.nativeElement.querySelector('.work-group button').getBoundingClientRect().height).toBeGreaterThanOrEqual(44 - 0.5);
      await browserPage.screenshot({element:f.nativeElement,path:'../../../../../docs/reviews/2026-12-06/client-first-work-'+width+'.png'});
    }
    f.destroy();f.nativeElement.remove();
  });
});
