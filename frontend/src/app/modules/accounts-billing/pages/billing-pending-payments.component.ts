import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { PendingPaymentFollowup } from '../models/billing.models';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';

@Component({
  selector: 'app-billing-pending-payments',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="p-6 space-y-6">
      <div class="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 class="text-2xl font-bold text-slate-800">Pending Payments — Follow-ups</h1>
          <p class="text-sm text-slate-500 mt-1">
            Upload a CSV of already-issued invoices awaiting payment. The system can
            send a reminder email to each client immediately.
          </p>
          <p class="text-xs text-brand-700 mt-1">
            🔔 Auto-reminders run daily at <strong>9:00 AM IST</strong> for every
            pending invoice until it is marked Paid. Use the Pause button on a row
            to stop daily reminders for that invoice without deleting it.
          </p>
        </div>
        <div class="flex gap-2">
          <button type="button" (click)="downloadTemplate()"
             class="compact-action px-3 py-2 text-sm border rounded text-slate-700 hover:bg-slate-50" title="Download CSV Template" aria-label="Download CSV Template" data-action-label="Download CSV Template" data-action-icon="download"><ui-icon name="download" [size]="20" /></button>
        </div>
      </div>

      <!-- Upload card -->
      <div class="bg-white border rounded-xl shadow-sm p-5 space-y-3">
        <h2 class="font-semibold text-slate-700">Bulk Upload</h2>
        <p class="text-xs text-slate-500">
          CSV columns: <code>invoiceNumber, clientName, clientEmail, ccEmail, amount, invoiceDate, dueDate, notes</code>.
          Dates accept <code>YYYY-MM-DD</code> or <code>DD/MM/YYYY</code>.
        </p>
        <div class="flex items-center gap-3 flex-wrap">
          <input #fileInput type="file" accept=".csv" (change)="onFile($event)" class="text-sm" />
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" [(ngModel)]="autoSend" />
            Include each row in the 10:30 AM IST daily email summary
          </label>
          <button (click)="upload(fileInput)"
                  [disabled]="!selectedFile || uploading"
                  class="compact-action px-4 py-2 bg-brand-600 text-white rounded text-sm hover:bg-brand-700 disabled:opacity-50" title="Upload" aria-label="Upload" data-action-label="Upload" data-action-icon="upload"><ui-icon name="upload" [size]="20" /><span class="compact-action-label">
            {{ uploading ? 'Uploading…' : 'Upload' }}
          </span></button>
        </div>
        @if (uploadResult) {
<div class="text-sm bg-slate-50 border rounded p-3 space-y-1">
          <div><strong>Created:</strong> {{ uploadResult.created }}</div>
          <div><strong>Reminders queued:</strong> {{ uploadResult.queued }}
               &nbsp; <strong>Failed:</strong> {{ uploadResult.failed }}</div>
          @if (uploadResult.parseErrors?.length) {
<div class="text-red-600">
            <strong>Skipped rows:</strong>
            <ul class="list-disc ml-5">
              @for (e of uploadResult.parseErrors; track e) {
<li>Line {{ e.line }}: {{ e.reason }}</li>
}
            </ul>
          </div>
}
        </div>
}
        @if (error) {
<div class="text-sm text-red-600">{{ error }}</div>
}
      </div>

      <!-- Filter -->
      <div class="flex items-center gap-3 flex-wrap">
        <label class="text-sm">Status:</label>
        <select [(ngModel)]="filterStatus" (ngModelChange)="load()"
                class="border rounded px-2 py-1 text-sm">
          <option value="ALL">All</option>
          <option value="PENDING">Pending</option>
          <option value="PAID">Paid</option>
          <option value="CANCELLED">Cancelled</option>
        </select>
        @if (selectedIds.size > 0) {
<button
                (click)="sendBulk()"
                class="compact-action ml-auto px-3 py-1.5 bg-amber-600 text-white text-sm rounded hover:bg-amber-700" title="Send reminder to {{ selectedIds.size }} selected" aria-label="Send reminder to {{ selectedIds.size }} selected" attr.data-action-label="Send reminder to {{ selectedIds.size }} selected" data-action-icon="send"><ui-icon name="send" [size]="20" /><span class="compact-action-label">
          Send reminder to {{ selectedIds.size }} selected
        </span></button>
}
      </div>

      <!-- Table -->
      <div class="bg-white border rounded-xl shadow-sm overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-slate-500 uppercase text-xs">
            <tr>
              <th class="px-3 py-3"><input type="checkbox" (change)="toggleAll($event)" [checked]="allSelected()" /></th>
              <th class="px-3 py-3 text-left">Invoice #</th>
              <th class="px-3 py-3 text-left">Client</th>
              <th class="px-3 py-3 text-left">Email</th>
              <th class="px-3 py-3 text-right">Amount</th>
              <th class="px-3 py-3 text-left">Due Date</th>
              <th class="px-3 py-3 text-center">Reminders</th>
              <th class="px-3 py-3 text-left">Last Sent</th>
              <th class="px-3 py-3 text-center">Status</th>
              <th class="px-3 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            @for (p of rows; track p) {
<tr class="hover:bg-slate-50">
              <td class="px-3 py-2 text-center">
                <input type="checkbox"
                       [checked]="selectedIds.has(p.id)"
                       (change)="toggle(p.id)" />
              </td>
              <td class="px-3 py-2 font-mono text-xs">{{ p.invoiceNumber }}</td>
              <td class="px-3 py-2">{{ p.clientName }}</td>
              <td class="px-3 py-2 text-xs">
                {{ p.clientEmail }}
                @if (p.ccEmail) {
<div class="text-slate-400">cc: {{ p.ccEmail }}</div>
}
              </td>
              <td class="px-3 py-2 text-right">₹ {{ p.amount | number:'1.2-2' }}</td>
              <td class="px-3 py-2 text-xs">{{ p.dueDate || '—' }}</td>
              <td class="px-3 py-2 text-center">{{ p.reminderCount }}</td>
              <td class="px-3 py-2 text-xs">
                @if (p.lastReminderSentAt) {
<span>
                  {{ p.lastReminderSentAt | date:'short' }}
                  <span [class]="p.lastReminderStatus === 'SENT' ? 'text-green-600' : p.lastReminderStatus === 'QUEUED' ? 'text-slate-600' : 'text-red-600'">
                    ({{ p.lastReminderStatus }})
                  </span>
                </span>
}
                @if (!p.lastReminderSentAt) {
<span class="text-slate-600">{{ p.lastReminderStatus || 'Not sent yet' }}</span>
}
              </td>
              <td class="px-3 py-2 text-center">
                <span [class]="statusClass(p.status)"
                      class="px-2 py-0.5 rounded-full text-xs font-medium">{{ p.status }}</span>
                @if (p.status === 'PENDING' && p.remindersPaused) {
<div
                     class="mt-1 inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-200 text-slate-700">
                  ⏸ Paused
                </div>
}
              </td>
              <td class="px-3 py-2 text-right whitespace-nowrap">
                @if (p.status === 'PENDING') {
<button
                        (click)="sendOne(p)"
                        class="compact-action text-brand-600 hover:underline text-xs mr-2" title="Remind" aria-label="Remind" data-action-label="Remind" data-action-icon="send"><ui-icon name="send" [size]="20" /></button>
}
                @if (p.status === 'PENDING' && !p.remindersPaused) {
<button
                        (click)="togglePause(p, true)"
                        class="compact-action text-amber-600 hover:underline text-xs mr-2" title="Pause" aria-label="Pause" data-action-label="Pause" data-action-icon="pause"><ui-icon name="pause" [size]="20" /></button>
}
                @if (p.status === 'PENDING' && p.remindersPaused) {
<button
                        (click)="togglePause(p, false)"
                        class="compact-action text-emerald-600 hover:underline text-xs mr-2" title="Resume" aria-label="Resume" data-action-label="Resume" data-action-icon="play"><ui-icon name="play" [size]="20" /></button>
}
                @if (p.status === 'PENDING') {
<button
                        (click)="markPaid(p)"
                        class="compact-action text-green-600 hover:underline text-xs mr-2" title="Mark Paid" aria-label="Mark Paid" data-action-label="Mark Paid" data-action-icon="check-circle"><ui-icon name="check-circle" [size]="20" /></button>
}
                <button (click)="onDelete(p)"
                        class="compact-action text-red-600 hover:underline text-xs" title="Delete" aria-label="Delete" data-action-label="Delete" data-action-icon="trash"><ui-icon name="trash" [size]="20" /></button>
              </td>
            </tr>
}
            @if (!rows.length) {
<tr>
              <td colspan="10" class="px-4 py-10 text-center text-slate-400">
                No pending payments. Upload a CSV to get started.
              </td>
            </tr>
}
          </tbody>
        </table>
      </div>

      @if (totalPages > 1) {
<div class="flex items-center justify-between text-sm text-slate-500">
        <span>Page {{ page }} of {{ totalPages }}</span>
        <div class="flex gap-2">
          <button (click)="page = page - 1; load()" [disabled]="page <= 1"
                  class="standard-action px-3 py-1 border rounded disabled:opacity-50">Prev</button>
          <button (click)="page = page + 1; load()" [disabled]="page >= totalPages"
                  class="standard-action px-3 py-1 border rounded disabled:opacity-50">Next</button>
        </div>
      </div>
}

      @if (message) {
<div
           [class]="messageError ? 'bg-red-50 border-red-200 text-red-700' : 'bg-green-50 border-green-200 text-green-700'"
           class="border px-4 py-2 rounded text-sm">
        {{ message }}
      </div>
}
    </div>
  `,
})
export class BillingPendingPaymentsComponent implements OnInit {
  rows: PendingPaymentFollowup[] = [];
  page = 1;
  totalPages = 0;
  filterStatus = 'PENDING';

  selectedFile: File | null = null;
  uploading = false;
  autoSend = true;
  uploadResult: any = null;

  selectedIds = new Set<string>();
  message = '';
  messageError = false;
  error = '';

  templateUrl: string;

  constructor(
    private svc: AccountsBillingService,
    private dialog: ConfirmDialogService,
  ) {
    this.templateUrl = svc.pendingPaymentsCsvTemplateUrl();
  }

  ngOnInit(): void {
    this.load();
  }

  downloadTemplate(): void {
    this.svc.downloadPendingPaymentsCsvTemplate().subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'pending-payments-template.csv';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      error: (e) => this.flash('Template download failed: ' + (e.error?.message || e.message), true),
    });
  }

  load(): void {
    this.svc.listPendingPayments({
      status: this.filterStatus,
      page: String(this.page),
    }).subscribe({
      next: (r: any) => {
        this.rows = r?.data || [];
        this.totalPages = r?.totalPages || 0;
        this.selectedIds.clear();
      },
      error: (e) => {
        this.flash('Load failed: ' + (e.error?.message || e.message), true);
      },
    });
  }

  onFile(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    this.selectedFile = input.files?.[0] || null;
    this.uploadResult = null;
    this.error = '';
  }

  upload(fileInput: HTMLInputElement): void {
    if (!this.selectedFile) return;
    this.uploading = true;
    this.error = '';
    this.svc.uploadPendingPaymentsCsv(this.selectedFile, this.autoSend).subscribe({
      next: (r) => {
        this.uploading = false;
        this.uploadResult = r;
        this.selectedFile = null;
        if (fileInput) fileInput.value = '';
        this.load();
      },
      error: (e) => {
        this.uploading = false;
        this.error = e.error?.message || e.message || 'Upload failed';
      },
    });
  }

  toggle(id: string): void {
    if (this.selectedIds.has(id)) this.selectedIds.delete(id);
    else this.selectedIds.add(id);
  }

  allSelected(): boolean {
    return this.rows.length > 0 && this.rows.every((r) => this.selectedIds.has(r.id));
  }

  toggleAll(ev: Event): void {
    const checked = (ev.target as HTMLInputElement).checked;
    if (checked) this.rows.forEach((r) => this.selectedIds.add(r.id));
    else this.rows.forEach((r) => this.selectedIds.delete(r.id));
  }

  async sendOne(p: PendingPaymentFollowup): Promise<void> {
    const ok = await this.dialog.confirm(
      'Send Reminder',
      `Queue a daily-summary reminder to ${p.clientEmail} for invoice ${p.invoiceNumber}?`,
      { confirmText: 'Send' },
    );
    if (!ok) return;
    this.svc.sendPendingPaymentReminder(p.id).subscribe({
      next: (r) => {
        this.flash(r?.success ? 'Reminder queued for the 10:30 AM IST daily summary.' : 'Reminder send failed.', !r?.success);
        this.load();
      },
      error: (e) => this.flash('Send failed: ' + (e.error?.message || e.message), true),
    });
  }

  async sendBulk(): Promise<void> {
    const ids = Array.from(this.selectedIds);
    if (!ids.length) return;
    const ok = await this.dialog.confirm(
      'Send Reminders',
      `Queue daily-summary reminders for ${ids.length} client(s)?`,
      { confirmText: 'Send' },
    );
    if (!ok) return;
    this.svc.sendPendingPaymentReminders(ids).subscribe({
      next: (r) => {
        this.flash(`Queued: ${r.queued || 0}, failed: ${r.failed}, skipped: ${r.skipped}.`,
          r.failed > 0);
        this.load();
      },
      error: (e) => this.flash('Bulk send failed: ' + (e.error?.message || e.message), true),
    });
  }

  async markPaid(p: PendingPaymentFollowup): Promise<void> {
    const ok = await this.dialog.confirm(
      'Mark Paid',
      `Mark invoice ${p.invoiceNumber} as PAID?`,
      { confirmText: 'Mark Paid' },
    );
    if (!ok) return;
    this.svc.updatePendingPayment(p.id, { status: 'PAID' }).subscribe({
      next: () => { this.flash('Marked paid.'); this.load(); },
      error: (e) => this.flash('Update failed: ' + (e.error?.message || e.message), true),
    });
  }

  async togglePause(p: PendingPaymentFollowup, paused: boolean): Promise<void> {
    const verb = paused ? 'pause' : 'resume';
    const label = paused ? 'Pause' : 'Resume';
    const ok = await this.dialog.confirm(
      `${label} Reminders`,
      `${label} daily auto-reminders for invoice ${p.invoiceNumber}?`,
      { confirmText: label },
    );
    if (!ok) return;
    this.svc.setPendingPaymentPause(p.id, paused).subscribe({
      next: () => { this.flash(`Auto-reminders ${verb}d.`); this.load(); },
      error: (e) => this.flash(`Failed to ${verb}: ` + (e.error?.message || e.message), true),
    });
  }

  async onDelete(p: PendingPaymentFollowup): Promise<void> {
    const ok = await this.dialog.confirm(
      'Delete Pending Entry',
      `Delete pending entry for invoice ${p.invoiceNumber}?`,
      { confirmText: 'Delete', variant: 'danger' },
    );
    if (!ok) return;
    this.svc.deletePendingPayment(p.id).subscribe({
      next: () => { this.flash('Deleted.'); this.load(); },
      error: (e) => this.flash('Delete failed: ' + (e.error?.message || e.message), true),
    });
  }

  statusClass(s: string): string {
    if (s === 'PAID') return 'bg-green-100 text-green-700';
    if (s === 'CANCELLED') return 'bg-slate-100 text-slate-600';
    return 'bg-amber-100 text-amber-700';
  }

  flash(msg: string, isError = false): void {
    this.message = msg;
    this.messageError = isError;
    setTimeout(() => (this.message = ''), 5000);
  }
}
