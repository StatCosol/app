import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PageHeaderComponent } from '../../../shared/ui';
import { ToastService } from '../../../shared/toast/toast.service';
import { describeApiError } from '../../../shared/utils/api-error.util';
import {
  AdminLawTrackerService,
  ContentChangeRequest,
  LawProposalDetail,
  LawProposalRow,
  LawSource,
  LawSummary,
  WageDiffRow,
} from './admin-law-tracker.service';

type Tab = 'queue' | 'requests' | 'sources';

/**
 * Law-change tracker: AI reads official sources, an Admin approves every
 * change. Approving wage rows adds new effective-dated minimum wages; other
 * changes become content change requests for the StatCo team.
 */
@Component({
  standalone: true,
  selector: 'app-admin-law-tracker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, PageHeaderComponent],
  template: `
    <ui-page-header title="Law Change Tracker"
      subtitle="Official sources are read daily; nothing changes until an Admin approves it."></ui-page-header>

    @if (summary(); as s) {
      <div class="flex flex-wrap gap-3 mb-4 text-sm">
        <span class="lt-chip">Pending: <strong>{{ s.pending }}</strong></span>
        <span class="lt-chip">Needs reading: <strong>{{ s.needsReading }}</strong></span>
        <span class="lt-chip">Awaiting AI: <strong>{{ s.awaitingAi }}</strong></span>
        <span class="lt-chip">Open change requests: <strong>{{ s.openChangeRequests }}</strong></span>
        @if (!s.enabled) { <span class="lt-chip lt-warn">Daily fetch is off on this server</span> }
        @if (!s.aiReady) { <span class="lt-chip lt-warn">AI not configured — items are stored without summaries</span> }
      </div>
    }

    <div class="flex gap-2 mb-4" role="tablist">
      <button type="button" class="btn-secondary" [class.lt-active]="tab() === 'queue'" (click)="setTab('queue')">Approval queue</button>
      <button type="button" class="btn-secondary" [class.lt-active]="tab() === 'requests'" (click)="setTab('requests')">Content change requests</button>
      <button type="button" class="btn-secondary" [class.lt-active]="tab() === 'sources'" (click)="setTab('sources')">Sources</button>
    </div>

    @if (tab() === 'queue') {
      <div class="card p-4 mb-4 flex flex-wrap gap-3 items-end">
        <label class="text-sm">Status
          <select class="block rounded-lg border-gray-300" [(ngModel)]="statusFilter" (ngModelChange)="loadQueue()">
            <option value="">Open (pending + needs reading)</option>
            <option value="PENDING">Pending</option>
            <option value="NEEDS_READING">Needs reading</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </label>
        <button type="button" class="btn-secondary" (click)="runTriage()">Run AI triage now</button>
      </div>
      <div class="lt-grid">
        <div class="card p-0 overflow-auto">
          <table class="w-full text-sm">
            <thead><tr><th>Change</th><th>States</th><th>Effective</th><th>Affected</th><th>Status</th></tr></thead>
            <tbody>
              @for (p of proposals(); track p.id) {
                <tr class="cursor-pointer" [class.lt-selected]="selected()?.id === p.id" (click)="open(p)">
                  <td><div class="font-medium">{{ p.title }}</div><div class="text-xs text-gray-500">{{ p.changeType }} · {{ p.sourceLabel }}</div></td>
                  <td>{{ p.stateCodes.join(', ') || 'Central' }}</td>
                  <td>{{ p.effectiveDate || '—' }}</td>
                  <td>{{ p.affected.clients }} clients / {{ p.affected.branches }} branches</td>
                  <td>{{ p.status }} @if (p.status === 'PENDING' || p.status === 'NEEDS_READING') { <span class="text-xs">({{ (p.confidence * 100) | number:'1.0-0' }}%)</span> }</td>
                </tr>
              } @empty { <tr><td colspan="5" class="p-4 text-gray-500">Nothing in this view.</td></tr> }
            </tbody>
          </table>
        </div>

        @if (selected(); as d) {
          <div class="card p-4">
            <h3 class="font-semibold text-lg">{{ d.title }}</h3>
            <p class="text-sm text-gray-600">{{ d.changeType }} · {{ d.acts.join('; ') }}</p>
            <p class="text-sm mt-2"><a [href]="d.sourceUrl" target="_blank" rel="noopener noreferrer">Open official source ({{ d.sourceLabel }})</a>
              @if (d.sourcePage) { — page {{ d.sourcePage }} }</p>
            <p class="text-sm mt-2">{{ d.summary || d.itemSummary || 'No summary (read the source).' }}</p>
            @if (d.sourceQuote) { <blockquote class="lt-quote">“{{ d.sourceQuote }}”</blockquote> }
            @for (w of d.warnings; track w) { <p class="text-xs lt-warn-text">⚠ {{ w }}</p> }
            <p class="text-sm mt-2">Affects {{ d.affected.clients }} clients / {{ d.affected.branches }} branches. Their CRMs are emailed on approval.</p>

            @if (d.diff.kind === 'MINIMUM_WAGE') {
              <h4 class="font-semibold mt-4">Minimum-wage rows (added as new effective-dated rates; history is kept)</h4>
              <table class="w-full text-xs mt-2">
                <thead><tr><th>State</th><th>Skill</th><th>Schedule / zone</th><th>Current</th><th>Proposed ₹/month</th><th>Effective</th>@if (editable()) {<th></th>}</tr></thead>
                <tbody>
                  @for (r of editRows; track $index) {
                    <tr>
                      <td>@if (editable()) {<input class="lt-in w-12" [(ngModel)]="r.stateCode" />} @else {{{ r.stateCode }}}</td>
                      <td>@if (editable()) {
                        <select class="lt-in" [(ngModel)]="r.skillCategory">@for (s of skills; track s) {<option [value]="s">{{ s }}</option>}</select>
                      } @else {{{ r.skillCategory }}}</td>
                      <td>@if (editable()) {<input class="lt-in" [(ngModel)]="r.scheduledEmployment" placeholder="schedule" /><input class="lt-in" [(ngModel)]="r.zone" placeholder="zone" />} @else {{{ r.scheduledEmployment || '—' }} / {{ r.zone || '—' }}}</td>
                      <td>{{ r.current ? (r.current.monthlyWage | number:'1.2-2') + ' from ' + r.current.effectiveFrom : 'none' }}</td>
                      <td>@if (editable()) {<input type="number" class="lt-in w-24" [(ngModel)]="r.monthlyWage" />} @else {{{ r.monthlyWage | number:'1.2-2' }}}
                        @if (r.change !== null) { <span class="text-xs">({{ r.change > 0 ? '+' : '' }}{{ r.change }})</span> }</td>
                      <td>@if (editable()) {<input type="date" class="lt-in" [(ngModel)]="r.effectiveFrom" />} @else {{{ r.effectiveFrom }}}</td>
                      @if (editable()) {<td><button type="button" class="text-xs" (click)="removeRow($index)">Remove</button></td>}
                    </tr>
                  }
                </tbody>
              </table>
              @if (editable()) { <button type="button" class="btn-secondary mt-2 text-xs" (click)="addRow(d)">+ Add row</button> }
            } @else {
              <h4 class="font-semibold mt-4">Content change request ({{ d.diff.target }})</h4>
              <p class="text-xs text-gray-600">Registers and checklists live in code, so approval records a tracked request instead of editing them.</p>
              @if (editable()) {
                <textarea class="lt-in w-full mt-2" rows="4" [(ngModel)]="editDescription"></textarea>
              } @else { <p class="text-sm mt-2 whitespace-pre-wrap">{{ d.diff.description }}</p> }
            }

            @if (editable()) {
              <label class="block text-sm mt-4">Note
                <textarea class="lt-in w-full" rows="2" [(ngModel)]="note" placeholder="Required to reject; optional to approve"></textarea></label>
              <div class="flex gap-2 mt-3">
                <button type="button" class="btn-primary" [disabled]="busy()" (click)="approve(d)">Approve{{ edited ? ' with edits' : '' }}</button>
                <button type="button" class="btn-secondary" [disabled]="busy()" (click)="reject(d)">Reject</button>
              </div>
            } @else {
              <p class="text-sm mt-4">{{ d.status }}{{ d.reviewNote ? ' — ' + d.reviewNote : '' }}</p>
            }
          </div>
        }
      </div>
    }

    @if (tab() === 'requests') {
      <div class="card p-0 overflow-auto">
        <table class="w-full text-sm">
          <thead><tr><th>Request</th><th>Target</th><th>States</th><th>Effective</th><th>Status</th></tr></thead>
          <tbody>
            @for (r of requests(); track r.id) {
              <tr>
                <td><div class="font-medium">{{ r.title }}</div><div class="text-xs whitespace-pre-wrap">{{ r.description }}</div>
                  @if (r.sourceUrl) {<a class="text-xs" [href]="r.sourceUrl" target="_blank" rel="noopener noreferrer">Source</a>}</td>
                <td>{{ r.target }}</td>
                <td>{{ r.stateCodes.join(', ') || 'Central' }}</td>
                <td>{{ r.effectiveDate || '—' }}</td>
                <td><select class="lt-in" [ngModel]="r.status" (ngModelChange)="setRequestStatus(r, $event)">
                  <option>OPEN</option><option>IN_PROGRESS</option><option>DONE</option><option>DROPPED</option></select></td>
              </tr>
            } @empty { <tr><td colspan="5" class="p-4 text-gray-500">No content change requests yet.</td></tr> }
          </tbody>
        </table>
      </div>
    }

    @if (tab() === 'sources') {
      <div class="card p-4 mb-4">
        <h4 class="font-semibold">Add source</h4>
        <p class="text-xs text-gray-600">https only. gov.in / nic.in hosts are allowed; add any other official host to the allow-list first.</p>
        <div class="flex flex-wrap gap-2 mt-2">
          <input class="lt-in" [(ngModel)]="newSource.label" placeholder="Label" />
          <input class="lt-in flex-1" [(ngModel)]="newSource.url" placeholder="https://labour.example.gov.in/notifications" />
          <select class="lt-in" [(ngModel)]="newSource.kind"><option value="LISTING">Listing page</option><option value="DOCUMENT">Single document</option></select>
          <select class="lt-in" [(ngModel)]="newSource.category">@for (c of categories; track c) {<option [value]="c">{{ c }}</option>}</select>
          <input class="lt-in w-16" [(ngModel)]="newSource.stateCode" placeholder="State" maxlength="3" />
          <button type="button" class="btn-primary" (click)="addSource()">Add</button>
        </div>
        <h4 class="font-semibold mt-4">Allowed extra hosts</h4>
        <div class="flex flex-wrap gap-2 mt-2">
          @for (h of hosts(); track h.host) { <span class="lt-chip">{{ h.host }} <button type="button" (click)="removeHost(h.host)" aria-label="Remove host">×</button></span> }
          <input class="lt-in" [(ngModel)]="newHost" placeholder="official.example.org" />
          <button type="button" class="btn-secondary" (click)="addHost()">Allow host</button>
        </div>
      </div>
      <div class="card p-0 overflow-auto">
        <table class="w-full text-sm">
          <thead><tr><th>Source</th><th>Kind</th><th>Last check</th><th>Items</th><th>Active</th><th></th></tr></thead>
          <tbody>
            @for (s of sources(); track s.id) {
              <tr>
                <td><div class="font-medium">{{ s.label }}</div><a class="text-xs break-all" [href]="s.url" target="_blank" rel="noopener noreferrer">{{ s.url }}</a></td>
                <td>{{ s.kind }} · {{ s.category }}{{ s.stateCode ? ' · ' + s.stateCode : '' }}</td>
                <td>{{ s.lastCheckedAt ? (s.lastCheckedAt | date:'dd MMM, HH:mm') : 'never' }} {{ s.lastStatus || '' }}
                  @if (s.lastError) {<div class="text-xs lt-warn-text">{{ s.lastError }}</div>}</td>
                <td>{{ s.itemCount }}</td>
                <td><input type="checkbox" [checked]="s.isActive" (change)="toggleSource(s)" [attr.aria-label]="'Active: ' + s.label" /></td>
                <td><button type="button" class="btn-secondary text-xs" [disabled]="!s.isActive || busy()" (click)="checkNow(s)">Check now</button></td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styles: [`
    .lt-chip { display:inline-flex; gap:.35rem; align-items:center; padding:.25rem .6rem; border-radius:999px; background:var(--color-surface-2, #f1f5f9); color:inherit; }
    .lt-warn { background:#fef3c7; color:#78350f; }
    .lt-warn-text { color:#92400e; }
    .lt-active { outline:2px solid currentColor; }
    .lt-grid { display:grid; grid-template-columns:minmax(0,1fr); gap:1rem; }
    @media (min-width: 1200px) { .lt-grid { grid-template-columns:minmax(0,1fr) minmax(0,1fr); } }
    .lt-selected { background:rgba(59,130,246,.12); }
    .lt-quote { border-left:3px solid #94a3b8; padding:.25rem .75rem; margin-top:.5rem; font-size:.85rem; }
    .lt-in { border:1px solid #cbd5e1; border-radius:.4rem; padding:.2rem .4rem; background:transparent; color:inherit; }
    th, td { padding:.45rem .6rem; text-align:left; vertical-align:top; border-bottom:1px solid rgba(148,163,184,.3); }
  `],
})
export class AdminLawTrackerComponent implements OnInit {
  private readonly api = inject(AdminLawTrackerService);
  private readonly toast = inject(ToastService);

  readonly skills = ['UNSKILLED', 'SEMI_SKILLED', 'SKILLED', 'HIGHLY_SKILLED'];
  readonly categories = ['STATE', 'CENTRAL', 'EPFO', 'ESIC', 'GAZETTE', 'OTHER'];
  readonly tab = signal<Tab>('queue');
  readonly summary = signal<LawSummary | null>(null);
  readonly proposals = signal<LawProposalRow[]>([]);
  readonly selected = signal<LawProposalDetail | null>(null);
  readonly requests = signal<ContentChangeRequest[]>([]);
  readonly sources = signal<LawSource[]>([]);
  readonly hosts = signal<Array<{ host: string; note: string | null }>>([]);
  readonly busy = signal(false);

  statusFilter = '';
  editRows: WageDiffRow[] = [];
  editDescription = '';
  originalJson = '';
  note = '';
  newHost = '';
  newSource = { label: '', url: '', kind: 'LISTING', category: 'STATE', stateCode: '' };

  get edited(): boolean {
    return this.originalJson !== JSON.stringify({ r: this.editRows, d: this.editDescription });
  }

  ngOnInit(): void {
    this.loadSummary();
    this.loadQueue();
  }

  editable(): boolean {
    const s = this.selected()?.status;
    return s === 'PENDING' || s === 'NEEDS_READING';
  }

  setTab(t: Tab): void {
    this.tab.set(t);
    if (t === 'requests') this.api.changeRequests().subscribe((r) => this.requests.set(r));
    if (t === 'sources') this.loadSources();
  }

  private fail = (title: string) => (e: unknown) => {
    this.busy.set(false);
    this.toast.error(title, describeApiError(e));
  };

  loadSummary(): void {
    this.api.summary().subscribe({ next: (s) => this.summary.set(s), error: () => undefined });
  }

  loadQueue(): void {
    const st = this.statusFilter;
    this.api.proposals(st || undefined).subscribe({
      next: (rows) => this.proposals.set(st ? rows : rows.filter((r) => r.status === 'PENDING' || r.status === 'NEEDS_READING')),
      error: this.fail('Could not load the queue'),
    });
  }

  open(p: LawProposalRow): void {
    this.api.proposal(p.id).subscribe({
      next: (d) => {
        this.editRows = d.diff.kind === 'MINIMUM_WAGE' ? d.diff.rows.map((r) => ({ ...r })) : [];
        this.editDescription = d.diff.kind === 'CONTENT_CHANGE_REQUEST' ? d.diff.description : '';
        this.originalJson = JSON.stringify({ r: this.editRows, d: this.editDescription });
        this.note = '';
        this.selected.set(d);
      },
      error: this.fail('Could not open the proposal'),
    });
  }

  addRow(d: LawProposalDetail): void {
    this.editRows = [...this.editRows, {
      stateCode: d.stateCodes[0] ?? '', skillCategory: 'UNSKILLED', scheduledEmployment: null, zone: null,
      occupation: null, rateType: 'UNSPECIFIED', monthlyWage: 0, dailyWage: null,
      effectiveFrom: d.effectiveDate, current: null, change: null,
    }];
  }

  removeRow(i: number): void {
    this.editRows = this.editRows.filter((_, idx) => idx !== i);
  }

  approve(d: LawProposalDetail): void {
    const body: Record<string, unknown> = {};
    if (this.note.trim()) body['note'] = this.note.trim();
    if (d.diff.kind === 'MINIMUM_WAGE') {
      body['wageRows'] = this.editRows.map((r) => {
        const row: Record<string, unknown> = {
          stateCode: String(r.stateCode).trim().toUpperCase(),
          skillCategory: r.skillCategory,
          rateType: r.rateType || 'UNSPECIFIED',
          monthlyWage: Number(r.monthlyWage),
        };
        if (r.scheduledEmployment) row['scheduledEmployment'] = r.scheduledEmployment;
        if (r.zone) row['zone'] = r.zone;
        if (r.occupation) row['occupation'] = r.occupation;
        if (r.dailyWage) row['dailyWage'] = Number(r.dailyWage);
        if (r.effectiveFrom) row['effectiveFrom'] = r.effectiveFrom;
        return row;
      });
    } else if (this.editDescription.trim()) {
      body['description'] = this.editDescription.trim();
    }
    this.busy.set(true);
    this.api.approve(d.id, body).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.toast.success('Approved', `CRMs notified: ${res['notifiedCrms'] ?? 0}`);
        this.selected.set(null);
        this.loadQueue();
        this.loadSummary();
      },
      error: this.fail('Approval failed'),
    });
  }

  reject(d: LawProposalDetail): void {
    if (this.note.trim().length < 3) {
      this.toast.error('Add a note', 'Say why this is rejected.');
      return;
    }
    this.busy.set(true);
    this.api.reject(d.id, this.note.trim()).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.success('Rejected');
        this.selected.set(null);
        this.loadQueue();
        this.loadSummary();
      },
      error: this.fail('Reject failed'),
    });
  }

  runTriage(): void {
    this.api.triage().subscribe({
      next: (r) => {
        this.toast.info(r.aiOff ? 'AI is not configured' : `Triaged ${r.triaged} item(s)`);
        this.loadQueue();
        this.loadSummary();
      },
      error: this.fail('Triage failed'),
    });
  }

  setRequestStatus(r: ContentChangeRequest, status: string): void {
    this.api.updateChangeRequest(r.id, status).subscribe({
      next: () => this.requests.update((list) => list.map((x) => (x.id === r.id ? { ...x, status } : x))),
      error: this.fail('Could not update the request'),
    });
  }

  loadSources(): void {
    this.api.sources().subscribe({ next: (s) => this.sources.set(s), error: this.fail('Could not load sources') });
    this.api.hosts().subscribe({ next: (h) => this.hosts.set(h), error: () => undefined });
  }

  addSource(): void {
    const s = this.newSource;
    const body = { label: s.label.trim(), url: s.url.trim(), kind: s.kind, category: s.category,
      ...(s.stateCode.trim() ? { stateCode: s.stateCode.trim().toUpperCase() } : {}) };
    this.api.createSource(body).subscribe({
      next: () => {
        this.newSource = { label: '', url: '', kind: 'LISTING', category: 'STATE', stateCode: '' };
        this.toast.success('Source added');
        this.loadSources();
      },
      error: this.fail('Source not added'),
    });
  }

  toggleSource(s: LawSource): void {
    this.api.updateSource(s.id, { isActive: !s.isActive }).subscribe({
      next: () => this.loadSources(),
      error: this.fail('Could not update the source'),
    });
  }

  checkNow(s: LawSource): void {
    this.busy.set(true);
    this.api.checkSource(s.id).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.toast.info('Checked', `New items: ${r['discovered'] ?? 0}, fetched: ${r['fetched'] ?? 0}`);
        this.loadSources();
        this.loadSummary();
      },
      error: this.fail('Check failed'),
    });
  }

  addHost(): void {
    if (!this.newHost.trim()) return;
    this.api.addHost(this.newHost.trim()).subscribe({
      next: () => { this.newHost = ''; this.loadSources(); },
      error: this.fail('Host not allowed'),
    });
  }

  removeHost(host: string): void {
    this.api.removeHost(host).subscribe({ next: () => this.loadSources(), error: this.fail('Could not remove host') });
  }
}
