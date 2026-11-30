import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { injectI18n, markT } from '../../../core/i18n/i18n.service';
import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { ChangeDetectorRef, Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EssApiService } from '../ess-api.service';
import { PageHeaderComponent } from '../../../shared/ui';

interface EssTicket {
  id: string;
  category: string;
  subCategory: string | null;
  priority: string;
  status: string;
  description: string;
  slaDueAt: string | null;
  createdAt: string;
}

interface EssMessage {
  id: string;
  ticketId: string;
  senderUserId: string;
  message: string;
  createdAt: string;
}

@Component({
  selector: 'app-ess-helpdesk',
  standalone: true,
  imports: [...I18N_PIPES, IconComponent, CommonModule, FormsModule, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="space-y-6">
      <ui-page-header
        [title]="'Helpdesk' | t"
        [subtitle]="'Raise and track your PF, ESI, and Payslip queries' | t">
      </ui-page-header>

      <!-- New Ticket Form -->
      <div class="bg-white rounded-xl border border-gray-200 p-6">
        <h2 class="text-base font-semibold text-gray-900 mb-4">{{ 'Raise a Query' | t }}</h2>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
          <div>
            <label class="block text-xs font-medium text-gray-600 mb-1" for="eh-new-category">{{ 'Category *' | t }}</label>
            <select id="eh-new-category" name="newCategory" [(ngModel)]="newCategory"
                    class="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
              <option value="">{{ 'Select…' | t }}</option>
              <option value="PF">{{ 'PF (Provident Fund)' | t }}</option>
              <option value="ESI">{{ 'ESI (Employee State Insurance)' | t }}</option>
              <option value="PAYSLIP">{{ 'Payslip' | t }}</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-medium text-gray-600 mb-1" for="eh-new-sub-category">{{ 'Sub-category' | t }}</label>
            <input autocomplete="off" id="eh-new-sub-category" name="newSubCategory" [(ngModel)]="newSubCategory" [placeholder]="'e.g. UAN Issue, Claim Delay' | t"
                   class="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
          </div>
          <div>
            <label class="block text-xs font-medium text-gray-600 mb-1" for="eh-new-priority">{{ 'Priority' | t }}</label>
            <select id="eh-new-priority" name="newPriority" [(ngModel)]="newPriority"
                    class="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
              <option value="NORMAL">{{ 'Normal' | t }}</option>
              <option value="LOW">{{ 'Low' | t }}</option>
              <option value="HIGH">{{ 'High' | t }}</option>
              <option value="CRITICAL">{{ 'Critical' | t }}</option>
            </select>
          </div>
        </div>
        <div class="mb-4">
          <label class="block text-xs font-medium text-gray-600 mb-1" for="eh-new-description">{{ 'Description *' | t }}</label>
          <textarea autocomplete="off" id="eh-new-description" name="newDescription" [(ngModel)]="newDescription" rows="3" [placeholder]="'Describe your query in detail…' | t"
                    class="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-brand-500 focus:border-brand-500"></textarea>
        </div>
        <button (click)="submitTicket()"
                [disabled]="!newCategory || !newDescription.trim() || submitting"
                class="compact-action px-5 py-2 bg-brand-600 text-white text-sm font-medium rounded-lg hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors" [title]="'Submit Query' | t" [attr.aria-label]="'Submit Query' | t" data-action-label="Submit Query" data-action-icon="send"><ui-icon name="send" [size]="20" /><span class="compact-action-label">
          {{ submitting ? 'Submitting…' : 'Submit Query' }}
        </span></button>
        @if (submitSuccess) {
<span class="ml-3 text-sm text-green-600">{{ '✓ Ticket created' | t }}</span>
}
      </div>

      <!-- My Tickets -->
      <div class="bg-white rounded-xl border border-gray-200 p-6">
        <h2 class="text-base font-semibold text-gray-900 mb-4">{{ 'My Tickets ({count})' | t: { count: tickets.length } }}</h2>

        <!-- Filter -->
        <div class="flex flex-wrap gap-2 mb-4">
          @for (f of filterOptions; track f) {
<button
                  (click)="filterStatus = f.value; applyFilter()"
                  class="px-3 py-1 text-xs font-medium rounded-full border transition-colors"
                  [class]="filterStatus === f.value ? 'bg-brand-600 text-white border-brand-600' : 'border-gray-300 text-gray-600 hover:bg-gray-50'">
            {{ f.label | t }}
          </button>
}
        </div>

        @if (filtered.length === 0) {
<div class="text-sm text-gray-400 text-center py-8">{{ 'No tickets found' | t }}</div>
}

        <div class="space-y-3">
          @for (t of filtered; track t) {
<div
               class="rounded-lg border transition-all"
               [class]="selectedTicket?.id === t.id ? 'border-brand-300 bg-brand-50/30' : 'border-gray-100 hover:border-gray-200'">
            <!-- Ticket row -->
            <div class="p-4 cursor-pointer" (click)="selectTicket(t)">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2">
                  <span class="text-sm font-semibold text-gray-900">{{ t.category }}</span>
                  @if (t.subCategory) {
<span class="text-xs text-gray-400">/ {{ t.subCategory }}</span>
}
                </div>
                <div class="flex items-center gap-2">
                  <span class="text-xs px-2 py-0.5 rounded-full font-medium" [class]="priorityClass(t.priority)">{{ t.priority }}</span>
                  <span class="text-xs px-2 py-0.5 rounded-full font-medium" [class]="statusClass(t.status)">{{ t.status.replace('_', ' ') }}</span>
                </div>
              </div>
              <p class="text-sm text-gray-600 mt-1 line-clamp-2">{{ t.description }}</p>
              <p class="text-xs text-gray-400 mt-1">{{ t.createdAt | date:'dd MMM yyyy, HH:mm' }}</p>
            </div>

            <!-- Expanded: messages -->
            @if (selectedTicket?.id === t.id) {
<div class="border-t border-gray-100 p-4 bg-gray-50/50">
              <h3 class="text-xs font-semibold text-gray-600 uppercase tracking-wider mb-3">{{ 'Messages' | t }}</h3>
              @if (messages.length === 0) {
<div class="text-xs text-gray-400 mb-3">{{ 'No messages yet' | t }}</div>
}
              <div class="space-y-2 max-h-60 overflow-y-auto mb-3">
                @for (m of messages; track m) {
<div class="p-2.5 rounded-lg bg-white border border-gray-100">
                  <p class="text-sm text-gray-800">{{ m.message }}</p>
                  <p class="text-xs text-gray-400 mt-1">{{ m.createdAt | date:'dd MMM, HH:mm' }}</p>
                </div>
}
              </div>
              <div class="flex gap-2">
                <input autocomplete="off" id="eh-reply-message" name="replyMessage" [(ngModel)]="replyMessage" (keydown.enter)="sendReply()"
                       [placeholder]="'Type a reply…' | t"
                       class="flex-1 text-sm border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
                <button (click)="sendReply()"
                        [disabled]="!replyMessage.trim() || sendingReply"
                        class="compact-action px-4 py-2 bg-brand-600 text-white text-sm font-medium rounded-lg hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors" [title]="'Send' | t" [attr.aria-label]="'Send' | t" data-action-label="Send" data-action-icon="send"><ui-icon name="send" [size]="20" /></button>
              </div>
            </div>
}
          </div>
}
        </div>
      </div>
    </div>
  `,
})
export class EssHelpdeskComponent implements OnInit {
  protected readonly i18n = injectI18n();
  tickets: EssTicket[] = [];
  filtered: EssTicket[] = [];
  messages: EssMessage[] = [];
  selectedTicket: EssTicket | null = null;

  // New ticket form
  newCategory = '';
  newSubCategory = '';
  newPriority = 'NORMAL';
  newDescription = '';
  submitting = false;
  submitSuccess = false;

  // Filters
  filterStatus = '';
  filterOptions = [
    { label: markT('All'), value: '' },
    { label: markT('Open'), value: 'OPEN' },
    { label: markT('In Progress'), value: 'IN_PROGRESS' },
    { label: markT('Resolved'), value: 'RESOLVED' },
    { label: markT('Closed'), value: 'CLOSED' },
  ];

  // Reply
  replyMessage = '';
  sendingReply = false;

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.loadTickets();
  }

  private loadTickets(): void {
    this.api.helpdeskListTickets(this.filterStatus || undefined).subscribe({
      next: (data) => {
        this.tickets = data;
        this.applyFilter();
        this.cdr.markForCheck();
      },
      error: () => { this.cdr.markForCheck(); },
    });
  }

  applyFilter(): void {
    this.filtered = this.filterStatus
      ? this.tickets.filter((t) => t.status === this.filterStatus)
      : [...this.tickets];
  }

  submitTicket(): void {
    if (!this.newCategory || !this.newDescription.trim() || this.submitting) return;
    this.submitting = true;
    this.submitSuccess = false;
    this.api
      .helpdeskCreateTicket({
        category: this.newCategory,
        subCategory: this.newSubCategory || null,
        priority: this.newPriority,
        description: this.newDescription.trim(),
      })
      .subscribe({
        next: () => {
          this.submitting = false;
          this.submitSuccess = true;
          this.newCategory = '';
          this.newSubCategory = '';
          this.newPriority = 'NORMAL';
          this.newDescription = '';
          this.loadTickets();
          setTimeout(() => (this.submitSuccess = false), 3000);
        },
        error: () => (this.submitting = false),
      });
  }

  selectTicket(t: EssTicket): void {
    if (this.selectedTicket?.id === t.id) {
      this.selectedTicket = null;
      this.messages = [];
      return;
    }
    this.selectedTicket = t;
    this.replyMessage = '';
    this.api.helpdeskGetMessages(t.id).subscribe({
      next: (msgs) => (this.messages = msgs),
      error: () => (this.messages = []),
    });
  }

  sendReply(): void {
    if (!this.selectedTicket || !this.replyMessage.trim() || this.sendingReply) return;
    this.sendingReply = true;
    this.api.helpdeskPostMessage(this.selectedTicket.id, this.replyMessage.trim()).subscribe({
      next: () => {
        this.replyMessage = '';
        this.sendingReply = false;
        this.api.helpdeskGetMessages(this.selectedTicket!.id).subscribe({
          next: (msgs) => (this.messages = msgs),
          error: () => {},
        });
      },
      error: () => (this.sendingReply = false),
    });
  }

  priorityClass(p: string): string {
    return { CRITICAL: 'bg-red-100 text-red-700', HIGH: 'bg-orange-100 text-orange-700', NORMAL: 'bg-brand-100 text-brand-700', LOW: 'bg-gray-100 text-gray-600' }[p] || 'bg-gray-100 text-gray-600';
  }

  statusClass(s: string): string {
    return { OPEN: 'bg-amber-100 text-amber-700', IN_PROGRESS: 'bg-brand-100 text-brand-700', AWAITING_CLIENT: 'bg-purple-100 text-purple-700', RESOLVED: 'bg-green-100 text-green-700', CLOSED: 'bg-gray-100 text-gray-600' }[s] || 'bg-gray-100 text-gray-600';
  }
}
