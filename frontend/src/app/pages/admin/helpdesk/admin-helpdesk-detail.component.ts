import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { AdminHelpdeskApiService, HdTicket, HdMessage } from './admin-helpdesk-api.service';
import { AdminUsersApi, UserDto } from '../../../core/api/admin-users.api';
import { PageHeaderComponent } from '../../../shared/ui';
import { HelpdeskAttachmentsComponent } from '../../../shared/helpdesk/helpdesk-attachments.component';

@Component({
  selector: 'app-admin-helpdesk-detail',
  standalone: true,
  imports: [IconComponent, CommonModule, RouterModule, FormsModule, PageHeaderComponent, HelpdeskAttachmentsComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    @if (ticket) {
<div class="space-y-6">
      <ui-page-header
        title="Ticket Detail"
        [breadcrumbs]="[{ label: 'Helpdesk', route: '/admin/helpdesk' }, { label: 'Ticket Detail' }]">
        <span class="text-xs px-2 py-0.5 rounded-full font-medium" [class]="statusClass(ticket.status)">{{ ticket.status.replace('_', ' ') }}</span>
      </ui-page-header>

      <!-- Ticket Info -->
      <div class="bg-white rounded-xl border border-gray-200 p-6">
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
          <div>
            <span class="text-xs text-gray-500 uppercase tracking-wider">Client</span>
            <p class="text-sm font-semibold text-brand-700 mt-0.5">{{ ticket.client?.clientName || '—' }}</p>
          </div>
          <div>
            <span class="text-xs text-gray-500 uppercase tracking-wider">Category</span>
            <p class="text-sm font-semibold text-gray-900 mt-0.5">{{ ticket.category }}@if (ticket.subCategory) {
<span> / {{ ticket.subCategory }}</span>
}</p>
          </div>
          <div>
            <span class="text-xs text-gray-500 uppercase tracking-wider">Priority</span>
            <p class="mt-0.5"><span class="text-xs px-2 py-0.5 rounded-full font-medium" [class]="priorityClass(ticket.priority)">{{ ticket.priority }}</span></p>
          </div>
          <div>
            <span class="text-xs text-gray-500 uppercase tracking-wider">SLA Due</span>
            <p class="text-sm font-medium mt-0.5" [class.text-red-600]="isSlaBreach()">
              {{ ticket.slaDueAt ? (ticket.slaDueAt | date:'dd MMM yyyy, HH:mm') : '—' }}
            </p>
          </div>
        </div>

        <div class="mb-4">
          <span class="text-xs text-gray-500 uppercase tracking-wider">Description</span>
          <p class="text-sm text-gray-700 mt-1 whitespace-pre-wrap">{{ ticket.description }}</p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs text-gray-500">
          <div><span class="uppercase tracking-wider">Employee Ref</span><br><span class="text-sm text-gray-700">{{ ticket.employeeRef || '—' }}</span></div>
          <div><span class="uppercase tracking-wider">Created By</span><br><span class="text-sm text-gray-700">{{ ticket.creatorName || 'Name unavailable' }}</span></div>
          <div><span class="uppercase tracking-wider">Created</span><br><span class="text-sm text-gray-700">{{ ticket.createdAt | date:'dd MMM yyyy, HH:mm' }}</span></div>
        </div>
      </div>

      <!-- Status Update -->
      @if (actionError) {
        <p role="alert" class="text-sm text-red-700">{{ actionError }}</p>
      }
      <div class="bg-white rounded-xl border border-gray-200 p-6">
        <h2 class="text-sm font-semibold text-gray-900 mb-3">Update Status</h2>
        <div class="flex flex-wrap items-center gap-2">
          @for (s of statuses; track s) {
<button
                  (click)="changeStatus(s)"
                  [disabled]="ticket.status === s || updatingStatus || assigning || (s === 'RESOLVED' && awaitsCrmApproval)"
                  class="px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  [class]="ticket.status === s ? 'bg-brand-600 text-white border-brand-600' : 'border-gray-300 text-gray-700 hover:bg-gray-50'">
            {{ s.replace('_', ' ') }}
          </button>
}
        </div>
        @if (awaitsCrmApproval) {
          <p class="text-xs text-gray-500 mt-3">This is a registration request. Only the assigned CRM can approve it, with remarks. You can ask the branch for a correction or close it, with a reason the branch will see.</p>
        }
        @if (closeReasonOpen) {
          <div class="mt-3 flex flex-col gap-2">
            <label for="ahd-close-reason" class="text-sm font-medium text-gray-700">{{ reasonStatus === 'AWAITING_CLIENT' ? 'What the branch must correct (shown to the branch)' : 'Reason for closing this request (shown to the branch)' }}</label>
            <textarea id="ahd-close-reason" name="closeReason" [(ngModel)]="closeReason" maxlength="5000" rows="3" [disabled]="updatingStatus"
                      class="text-sm border border-gray-300 rounded-lg px-3 py-2 max-w-full"></textarea>
            <div class="flex flex-wrap gap-2">
              <button type="button" (click)="closeWithReason()" [disabled]="!closeReason.trim() || updatingStatus" class="px-3 py-1.5 text-xs font-medium rounded-lg border border-brand-600 bg-brand-600 text-white disabled:opacity-40">{{ reasonStatus === 'AWAITING_CLIENT' ? 'Ask for correction' : 'Close request' }}</button>
              <button type="button" (click)="closeReasonOpen = false" [disabled]="updatingStatus" class="px-3 py-1.5 text-xs font-medium rounded-lg border border-gray-300 text-gray-700">Cancel</button>
            </div>
          </div>
        }
      </div>

      <!-- Assignment -->
      <div class="bg-white rounded-xl border border-gray-200 p-6">
        <h2 class="text-sm font-semibold text-gray-900 mb-3">Assignment</h2>
        <div class="flex flex-wrap items-center gap-3">
          <div class="flex-1">
            <p class="text-sm text-gray-600">
              <span class="font-medium">Currently assigned to:</span>
              <span class="ml-1" [class.text-amber-600]="!ticket.assignedToUserId">
                {{ ticket.assigneeName || (ticket.assignedToUserId ? 'Name unavailable' : 'Unassigned') }}
              </span>
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
            <select id="ahd-assign-user-id" name="assignUserId" [(ngModel)]="assignUserId"
                   [disabled]="assigning || updatingStatus"
                   class="text-sm border border-gray-300 rounded-lg px-3 py-2 w-72 max-w-full focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
              <option value="">Select a user…</option>
              @for (u of assignableUsers; track u) {
<option [value]="u.id">{{ u.name }} ({{ u.roleCode }}{{ u.email ? ' – ' + u.email : '' }})</option>
}
            </select>
            <button (click)="assignTicket()"
                    [disabled]="!assignUserId.trim() || assigning || updatingStatus"
                    class="compact-action px-4 py-2 bg-brand-600 text-white text-sm font-medium rounded-lg hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors" title="Assign" aria-label="Assign" data-action-label="Assign" data-action-icon="cog"><ui-icon name="cog" [size]="20" /></button>
            @if (ticket.assignedToUserId) {
<button (click)="unassignTicket()"
                    [disabled]="assigning || updatingStatus"
                    class="compact-action px-4 py-2 bg-gray-100 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors" title="Unassign" aria-label="Unassign" data-action-label="Unassign" data-action-icon="cog"><ui-icon name="cog" [size]="20" /></button>
}
          </div>
        </div>
      </div>

      <!-- Messages -->
      <div class="bg-white rounded-xl border border-gray-200 p-6">
        <h2 class="text-sm font-semibold text-gray-900 mb-4">Messages ({{ messages.length }})</h2>

        @if (messagesLoading) { <p role="status" class="text-sm text-gray-500">Loading messages...</p> }
        @if (messagesError) {
          <div role="alert" class="text-sm text-red-700 mb-3">{{ messagesError }}
            <button type="button" (click)="loadMessages()" class="compact-action underline ml-2" title="Retry messages" aria-label="Retry messages" data-action-label="Retry messages" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button>
          </div>
        }
        @if (messages.length === 0 && !messagesLoading && !messagesError) {
<div class="text-sm text-gray-400 text-center py-4">No messages yet</div>
}

        <div class="space-y-3 max-h-[500px] overflow-y-auto mb-4">
          @for (m of messages; track m) {
<div class="p-3 rounded-lg bg-gray-50 border border-gray-100">
            <div class="flex items-center justify-between mb-1">
              <span class="text-xs font-semibold text-brand-700">{{ m.senderName || 'Unknown' }}</span>
              <span class="text-xs text-gray-400">{{ m.createdAt | date:'dd MMM yyyy, HH:mm' }}</span>
            </div>
            <p class="text-sm text-gray-800 whitespace-pre-wrap">{{ m.message }}</p>
            <app-helpdesk-attachments [attachments]="m.attachments || []" />
          </div>
}
        </div>

        <!-- Post Message -->
        <div class="flex gap-2">
          <input autocomplete="off" id="ahd-new-message" name="newMessage"
            [(ngModel)]="newMessage"
            (keydown.enter)="postMessage()"
            placeholder="Type a reply…"
            class="flex-1 text-sm border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
          />
          <button
            (click)="postMessage()"
            [disabled]="!newMessage.trim() || sendingMessage"
            class="compact-action px-4 py-2 bg-brand-600 text-white text-sm font-medium rounded-lg hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors" title="Send" aria-label="Send" data-action-label="Send" data-action-icon="send"><ui-icon name="send" [size]="20" /></button>
        </div>
      </div>
    </div>
}

    <!-- Loading -->
    @if (!ticket && !error) {
<div class="flex items-center justify-center py-20">
      <div class="w-8 h-8 border-4 border-brand-200 border-t-brand-600 rounded-full animate-spin"></div>
    </div>
}

    <!-- Error -->
    @if (error) {
<div class="text-center py-20">
      <p class="text-red-500 text-sm">{{ error }}</p>
      <button type="button" (click)="loadTicket()" class="compact-action text-sm underline mt-2" title="Retry ticket" aria-label="Retry ticket" data-action-label="Retry ticket" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button>
      <a routerLink="/admin/helpdesk" class="text-sm text-brand-600 hover:underline mt-2 inline-block">← Back to tickets</a>
    </div>
}
  `,
})
export class AdminHelpdeskDetailComponent implements OnInit, OnDestroy {
  ticket: HdTicket | null = null;
  messages: HdMessage[] = [];
  messagesLoading = false;
  messagesError = '';
  newMessage = '';
  sendingMessage = false;
  updatingStatus = false;
  assigning = false;
  assignUserId = '';
  users: UserDto[] = [];
  get assignableUsers(): UserDto[] {
    if (!this.ticket) return [];
    const roles = ['PF', 'ESI', 'PAYSLIP'].includes(this.ticket.category) ? ['PF_TEAM'] : ['ADMIN', 'CRM'];
    return this.users.filter(user => user.isActive !== false && roles.includes(user.roleCode));
  }
  error = '';
  actionError = '';
  statuses = ['OPEN', 'IN_PROGRESS', 'AWAITING_CLIENT', 'RESOLVED', 'CLOSED'];

  constructor(
    private route: ActivatedRoute,
    private api: AdminHelpdeskApiService,
    private usersApi: AdminUsersApi,
    private cdr: ChangeDetectorRef,
  ) {}

  private paramSub?: Subscription;
  private ticketId = '';
  private contextRequests = new Subscription();
  private messageRequest?: Subscription;
  private usersRequest?: Subscription;

  ngOnInit(): void {
    // React to paramMap changes (in case the component is reused across detail routes)
    this.paramSub = this.route.paramMap.subscribe((pm) => {
      const id = pm.get('id');
      this.ticketId = id || '';
      this.loadTicket();
    });
    this.usersRequest = this.usersApi.listUsersSimple().subscribe({
      next: (list) => {
        this.users = list || [];
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        this.actionError = 'Assignees could not be loaded. Please reload the page.';
        this.cdr.markForCheck();
      },
    });
  }

  loadTicket(): void {
    this.contextRequests.unsubscribe();
    this.contextRequests = new Subscription();
    this.messageRequest?.unsubscribe();
    this.ticket = null;
    this.closeReasonOpen = false;
    this.closeReason = '';
    this.reasonStatus = 'CLOSED';
    this.messages = [];
    this.messagesError = '';
    this.messagesLoading = false;
    this.newMessage = '';
    this.sendingMessage = this.updatingStatus = this.assigning = false;
    const id = this.ticketId;
    if (!id) {
      this.error = 'Ticket id missing';
      this.cdr.detectChanges();
      return;
    }
    this.error = '';
    this.actionError = '';
    this.assignUserId = '';
    this.contextRequests.add(this.api.getTicket(id).subscribe({
      next: (t) => {
        this.ticket = t;
        this.loadMessages();
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        if (err?.status === 0) {
          this.error = 'Network error — unable to reach server. Please retry.';
        } else if (err?.status === 401 || err?.status === 403) {
          this.error = 'Session expired or access denied. Please refresh and sign in again.';
        } else if (err?.status === 404) {
          this.error = 'Ticket not found';
        } else {
          this.error = `Failed to load ticket${err?.error?.message ? ': ' + err.error.message : '.'}`;
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
    }));
  }

  ngOnDestroy(): void {
    this.paramSub?.unsubscribe();
    this.contextRequests.unsubscribe();
    this.messageRequest?.unsubscribe();
    this.usersRequest?.unsubscribe();
  }

  loadMessages(): void {
    if (!this.ticket) return;
    this.messageRequest?.unsubscribe();
    this.messages = [];
    this.messagesLoading = true;
    this.messagesError = '';
    this.messageRequest = this.api.getMessages(this.ticket.id).subscribe({
      next: (msgs) => {
        this.messages = msgs;
        this.messagesLoading = false;
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        this.messagesLoading = false;
        this.messagesError = 'Messages could not be loaded.';
        this.cdr.markForCheck();
      },
    });
  }

  postMessage(): void {
    if (!this.ticket || !this.newMessage.trim() || this.sendingMessage) return;
    this.sendingMessage = true;
    this.actionError = '';
    this.contextRequests.add(this.api.postMessage(this.ticket.id, this.newMessage.trim()).subscribe({
      next: () => {
        this.newMessage = '';
        this.sendingMessage = false;
        this.loadMessages();
      },
      error: () => {
        this.sendingMessage = false;
        this.actionError = 'Message could not be sent. Please retry.';
        this.cdr.markForCheck();
      },
    }));
  }

  closeReasonOpen = false;
  closeReason = '';
  /** The move the reason box is for: closing, or asking for a correction. */
  reasonStatus: 'CLOSED' | 'AWAITING_CLIENT' = 'CLOSED';

  /** Any registration request, whatever its status. */
  get registrationRequest(): boolean {
    const t = this.ticket;
    return !!t && t.category === 'COMPLIANCE' && /^REGISTRATION_(APPLY|AMEND|RENEW|CLOSE)$/.test(t.subCategory || '');
  }

  /** A registration request is approved only through the CRM's review. */
  get awaitsCrmApproval(): boolean {
    const t = this.ticket;
    return !!t && t.category === 'COMPLIANCE' && /^REGISTRATION_(APPLY|AMEND|RENEW|CLOSE)$/.test(t.subCategory || '')
      && !['RESOLVED', 'CLOSED'].includes(t.status);
  }

  changeStatus(status: string, reason?: string): void {
    if (!this.ticket || this.updatingStatus || this.assigning) return;
    if (this.awaitsCrmApproval && status === 'RESOLVED') return;
    const needsReason = (this.awaitsCrmApproval && status === 'CLOSED') || (this.registrationRequest && status === 'AWAITING_CLIENT');
    if (needsReason && !reason) {
      this.reasonStatus = status as 'CLOSED' | 'AWAITING_CLIENT';
      this.closeReason = '';
      this.closeReasonOpen = true;
      return;
    }
    this.actionError = '';
    this.updatingStatus = true;
    this.contextRequests.add((reason ? this.api.updateStatus(this.ticket.id, status, reason, this.ticket.status) : this.api.updateStatus(this.ticket.id, status)).subscribe({
      next: (updated) => {
        this.ticket!.status = updated.status ?? status;
        this.updatingStatus = false;
        if (reason) {
          this.closeReasonOpen = false;
          this.closeReason = '';
          this.loadMessages();
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.updatingStatus = false;
        this.actionError = typeof err?.error?.message === 'string' ? err.error.message : 'Status could not be updated. Please retry.';
        this.cdr.markForCheck();
      },
    }));
  }

  closeWithReason(): void {
    const reason = this.closeReason.trim();
    if (reason) this.changeStatus(this.reasonStatus, reason);
  }

  assignTicket(): void {
    if (!this.ticket || !this.assignableUsers.some(user => user.id === this.assignUserId.trim()) || this.assigning || this.updatingStatus) return;
    this.actionError = '';
    const assigneeName = this.assignableUsers.find(user => user.id === this.assignUserId.trim())?.name;
    this.assigning = true;
    this.contextRequests.add(this.api.assignTicket(this.ticket.id, this.assignUserId.trim()).subscribe({
      next: (updated) => {
        this.ticket!.assignedToUserId = updated.assignedToUserId;
        this.ticket!.assigneeName = assigneeName ?? null;
        this.ticket!.status = updated.status;
        this.assignUserId = '';
        this.assigning = false;
      },
      error: (err) => {
        this.assigning = false;
        this.actionError = typeof err?.error?.message === 'string' ? err.error.message : 'Ticket could not be assigned. Please retry.';
        this.cdr.markForCheck();
      },
    }));
  }

  unassignTicket(): void {
    if (!this.ticket || this.assigning || this.updatingStatus) return;
    this.actionError = '';
    this.assigning = true;
    this.contextRequests.add(this.api.assignTicket(this.ticket.id, null).subscribe({
      next: () => {
        this.ticket!.assignedToUserId = null;
        this.ticket!.assigneeName = null;
        this.assigning = false;
      },
      error: (err) => {
        this.assigning = false;
        this.actionError = typeof err?.error?.message === 'string' ? err.error.message : 'Assignment could not be removed. Please retry.';
        this.cdr.markForCheck();
      },
    }));
  }

  isSlaBreach(): boolean {
    return !!this.ticket?.slaDueAt &&
      new Date(this.ticket.slaDueAt).getTime() < Date.now() &&
      !['RESOLVED', 'CLOSED'].includes(this.ticket.status);
  }

  priorityClass(p: string): string {
    return { CRITICAL: 'bg-red-100 text-red-700', HIGH: 'bg-orange-100 text-orange-700', NORMAL: 'bg-brand-100 text-brand-700', LOW: 'bg-gray-100 text-gray-600' }[p] || 'bg-gray-100 text-gray-600';
  }

  statusClass(s: string): string {
    return { OPEN: 'bg-amber-100 text-amber-700', IN_PROGRESS: 'bg-brand-100 text-brand-700', AWAITING_CLIENT: 'bg-purple-100 text-purple-700', RESOLVED: 'bg-green-100 text-green-700', CLOSED: 'bg-gray-100 text-gray-600' }[s] || 'bg-gray-100 text-gray-600';
  }
}
