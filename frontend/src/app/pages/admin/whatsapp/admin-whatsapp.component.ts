import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ToastService } from '../../../shared/toast/toast.service';
import { PageHeaderComponent } from '../../../shared/ui';

interface WhatsAppStatus {
  enabled: boolean;
  configured: boolean;
  ready: boolean;
  missing: string[];
  webhookConfigured: boolean;
  apiVersion: string;
  language: string;
  templates: Array<{ alert: string; label: string; template: string; params: string[]; hasLink: boolean }>;
  enabledClients: number;
  optedOutNumbers: number;
  attemptsLast7Days: number;
  failedLast7Days: number;
}
interface ClientRow { clientId: string; clientName: string; clientCode: string; enabled: boolean }
interface DeliveryRow {
  id: string; createdAt: string; alertType: string; template: string; status: string;
  error: string | null; phone: string | null; userName: string | null; clientName: string | null;
}

const API = '/api/v1/admin/whatsapp';

@Component({
  selector: 'app-admin-whatsapp',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, DatePipe, PageHeaderComponent],
  template: `
    <div class="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <ui-page-header title="WhatsApp alerts"
        subtitle="Expiry, due/overdue, audit correction, approval and payslip alerts on WhatsApp, alongside email">
      </ui-page-header>

      <!-- Channel status -->
      <section class="bg-white rounded-xl border border-gray-200 p-5" aria-labelledby="wa-status">
        <h2 id="wa-status" class="text-base font-semibold text-gray-900 mb-3">Channel status</h2>
        @if (status(); as s) {
          <div class="flex flex-wrap gap-2 mb-3">
            <span class="px-2.5 py-1 rounded-full text-xs font-semibold"
                  [class]="s.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-700'">
              {{ s.enabled ? 'Enabled' : 'Disabled (WHATSAPP_ENABLED is not true)' }}
            </span>
            <span class="px-2.5 py-1 rounded-full text-xs font-semibold"
                  [class]="s.configured ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'">
              {{ s.configured ? 'Configured' : 'Not configured' }}
            </span>
            <span class="px-2.5 py-1 rounded-full text-xs font-semibold"
                  [class]="s.webhookConfigured ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'">
              {{ s.webhookConfigured ? 'Webhook ready' : 'Webhook secret / verify token missing' }}
            </span>
          </div>
          @if (s.missing.length) {
            <p class="text-sm text-amber-800">Missing settings: {{ s.missing.join(', ') }}</p>
          }
          <dl class="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 text-sm">
            <div><dt class="text-gray-600">Clients enabled</dt><dd class="font-semibold text-gray-900">{{ s.enabledClients }}</dd></div>
            <div><dt class="text-gray-600">Sends (7 days)</dt><dd class="font-semibold text-gray-900">{{ s.attemptsLast7Days }}</dd></div>
            <div><dt class="text-gray-600">Failed (7 days)</dt><dd class="font-semibold text-gray-900">{{ s.failedLast7Days }}</dd></div>
            <div><dt class="text-gray-600">Numbers opted out</dt><dd class="font-semibold text-gray-900">{{ s.optedOutNumbers }}</dd></div>
          </dl>
          <div class="mt-4 flex items-center gap-3">
            <button type="button" (click)="sendTest()" [disabled]="!s.ready || testing()"
                    class="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-600 text-white disabled:opacity-50 disabled:cursor-not-allowed">
              {{ testing() ? 'Sending…' : 'Send test message to my number' }}
            </button>
            @if (!s.ready) {
              <span class="text-xs text-gray-600">Available once WhatsApp is enabled and configured.</span>
            }
          </div>
        } @else {
          <p class="text-sm text-gray-600">Loading…</p>
        }
      </section>

      <!-- Template mapping -->
      @if (status(); as s) {
        <section class="bg-white rounded-xl border border-gray-200 p-5" aria-labelledby="wa-templates">
          <h2 id="wa-templates" class="text-base font-semibold text-gray-900 mb-1">Template mapping</h2>
          <p class="text-xs text-gray-600 mb-3">Language {{ s.language }} · Graph API {{ s.apiVersion }}. Names come from environment settings; each must be approved in Meta.</p>
          <div class="overflow-x-auto">
            <table class="min-w-full text-sm">
              <thead><tr class="text-left text-gray-600 border-b">
                <th class="py-2 pr-4">Alert</th><th class="py-2 pr-4">Template</th><th class="py-2 pr-4">Parameters</th><th class="py-2">Link button</th>
              </tr></thead>
              <tbody>
                @for (t of s.templates; track t.alert) {
                  <tr class="border-b last:border-0">
                    <td class="py-2 pr-4 text-gray-900">{{ t.label }}</td>
                    <td class="py-2 pr-4 font-mono text-xs text-gray-800">{{ t.template }}</td>
                    <td class="py-2 pr-4 text-gray-700">{{ t.params.length ? t.params.join(', ') : '—' }}</td>
                    <td class="py-2 text-gray-700">{{ t.hasLink ? 'Yes' : 'No' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }

      <!-- Per-client toggle -->
      <section class="bg-white rounded-xl border border-gray-200 p-5" aria-labelledby="wa-clients">
        <div class="flex flex-wrap items-end justify-between gap-3 mb-3">
          <h2 id="wa-clients" class="text-base font-semibold text-gray-900">Clients</h2>
          <label class="text-sm text-gray-700">Search
            <input type="search" name="clientSearch" [(ngModel)]="search" (ngModelChange)="loadClients()"
                   class="ml-2 px-3 py-1.5 border border-gray-300 rounded-lg text-sm" />
          </label>
        </div>
        <p class="text-xs text-gray-600 mb-3">Off by default. ESS employees still have to opt in themselves; anyone can reply STOP.</p>
        <ul class="divide-y max-h-96 overflow-y-auto">
          @for (c of clients(); track c.clientId) {
            <li class="flex items-center justify-between py-2">
              <span class="text-sm text-gray-900">{{ c.clientName }} <span class="text-gray-600">({{ c.clientCode }})</span></span>
              <label class="inline-flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" [checked]="c.enabled" (change)="toggleClient(c, $any($event.target).checked)"
                       [attr.aria-label]="'WhatsApp alerts for ' + c.clientName" />
                {{ c.enabled ? 'On' : 'Off' }}
              </label>
            </li>
          } @empty {
            <li class="py-3 text-sm text-gray-600">No clients found.</li>
          }
        </ul>
      </section>

      <!-- Delivery log -->
      <section class="bg-white rounded-xl border border-gray-200 p-5" aria-labelledby="wa-log">
        <div class="flex flex-wrap items-end justify-between gap-3 mb-3">
          <h2 id="wa-log" class="text-base font-semibold text-gray-900">Delivery log</h2>
          <label class="text-sm text-gray-700">Status
            <select name="statusFilter" [(ngModel)]="statusFilter" (ngModelChange)="loadDeliveries()"
                    class="ml-2 px-3 py-1.5 border border-gray-300 rounded-lg text-sm">
              <option value="">All</option>
              @for (st of statuses; track st) { <option [value]="st">{{ st }}</option> }
            </select>
          </label>
        </div>
        <div class="overflow-x-auto">
          <table class="min-w-full text-sm">
            <thead><tr class="text-left text-gray-600 border-b">
              <th class="py-2 pr-4">When</th><th class="py-2 pr-4">Alert</th><th class="py-2 pr-4">Recipient</th>
              <th class="py-2 pr-4">Client</th><th class="py-2 pr-4">Status</th><th class="py-2">Error</th>
            </tr></thead>
            <tbody>
              @for (d of deliveries(); track d.id) {
                <tr class="border-b last:border-0">
                  <td class="py-2 pr-4 whitespace-nowrap text-gray-800">{{ d.createdAt | date: 'dd MMM, HH:mm' }}</td>
                  <td class="py-2 pr-4 text-gray-800">{{ d.alertType }}</td>
                  <td class="py-2 pr-4 text-gray-800">{{ d.userName || '—' }} <span class="text-gray-600">{{ d.phone }}</span></td>
                  <td class="py-2 pr-4 text-gray-800">{{ d.clientName || '—' }}</td>
                  <td class="py-2 pr-4">
                    <span class="px-2 py-0.5 rounded text-xs font-semibold"
                          [class]="d.status === 'FAILED' ? 'bg-red-100 text-red-800' : d.status === 'SENDING' ? 'bg-gray-100 text-gray-700' : 'bg-emerald-100 text-emerald-800'">
                      {{ d.status }}
                    </span>
                  </td>
                  <td class="py-2 text-xs text-gray-700">{{ d.error || '' }}</td>
                </tr>
              } @empty {
                <tr><td colspan="6" class="py-3 text-gray-600">No WhatsApp messages yet.</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `,
})
export class AdminWhatsAppComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly toast = inject(ToastService);

  readonly status = signal<WhatsAppStatus | null>(null);
  readonly clients = signal<ClientRow[]>([]);
  readonly deliveries = signal<DeliveryRow[]>([]);
  readonly testing = signal(false);
  readonly statuses = ['SENT', 'DELIVERED', 'READ', 'FAILED', 'SENDING'];
  search = '';
  statusFilter = '';

  ngOnInit(): void {
    this.loadStatus();
    this.loadClients();
    this.loadDeliveries();
  }

  loadStatus(): void {
    this.http.get<WhatsAppStatus>(`${API}/status`).subscribe({
      next: (s) => this.status.set(s),
      error: () => this.toast.error('Could not load WhatsApp status'),
    });
  }

  loadClients(): void {
    const params: Record<string, string> = this.search.trim() ? { search: this.search.trim() } : {};
    this.http.get<ClientRow[]>(`${API}/clients`, { params }).subscribe({
      next: (rows) => this.clients.set(rows),
      error: () => this.toast.error('Could not load clients'),
    });
  }

  loadDeliveries(): void {
    const params: Record<string, string> = this.statusFilter ? { status: this.statusFilter } : {};
    this.http.get<DeliveryRow[]>(`${API}/deliveries`, { params }).subscribe({
      next: (rows) => this.deliveries.set(rows),
      error: () => this.toast.error('Could not load the delivery log'),
    });
  }

  toggleClient(c: ClientRow, enabled: boolean): void {
    this.http.put(`${API}/clients/${c.clientId}`, { enabled }).subscribe({
      next: () => {
        this.clients.update((rows) => rows.map((r) => (r.clientId === c.clientId ? { ...r, enabled } : r)));
        this.toast.success(`WhatsApp alerts ${enabled ? 'on' : 'off'} for ${c.clientName}`);
        this.loadStatus();
      },
      error: () => {
        this.toast.error('Could not update the client');
        this.loadClients();
      },
    });
  }

  sendTest(): void {
    this.testing.set(true);
    this.http.post<{ ok: boolean; status: string; error?: string; phone?: string }>(`${API}/test`, {}).subscribe({
      next: (r) => {
        this.testing.set(false);
        if (r.ok) this.toast.success('Test message sent', `To ${r.phone}`);
        else this.toast.error('Test message not sent', r.error || r.status);
        this.loadDeliveries();
      },
      error: () => {
        this.testing.set(false);
        this.toast.error('Test message not sent');
      },
    });
  }
}
