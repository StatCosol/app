import { Component, ChangeDetectionStrategy } from '@angular/core';

import { PageHeaderComponent } from '../../../shared/ui';
import { ThreadLayoutComponent } from '../../../shared/thread';
import { AuditorThreadApiService } from '../../../core/auditor-thread-api.service';
import { ThreadContextLink, ThreadDetail, ThreadListItem } from '../../../shared/thread/models/thread.model';

@Component({
  selector: 'app-auditor-notifications',
  standalone: true,
  imports: [PageHeaderComponent, ThreadLayoutComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <main class="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <ui-page-header
        title="Messages"
        description="Reminders about your audits and queries from clients and CRM. Open one to read it and reply."
        icon="bell">
      </ui-page-header>

      <app-thread-layout
        [api]="api"
        title="Messages"
        [contextLink]="auditsLink"
        [canClose]="false"
        [canResolve]="false"
        [canReopen]="false">
      </app-thread-layout>
    </main>
  `,
})
export class AuditorNotificationsComponent {
  constructor(public readonly api: AuditorThreadApiService) {}

  /**
   * A query records its client and branch, not one audit, so the link goes to
   * the auditor's audits for that client (and branch) rather than guessing.
   */
  readonly auditsLink = (thread: ThreadDetail, item?: ThreadListItem): ThreadContextLink | null => {
    if (!thread.clientId) return null;
    const queryParams: Record<string, string> = { clientId: thread.clientId };
    if (thread.branchId) queryParams['branchId'] = thread.branchId;
    const where = [item?.clientName, thread.branchId ? item?.branchName : ''].filter(Boolean).join(', ');
    return { label: where ? `Open my audits for ${where}` : 'Open my audits for this client', commands: ['/auditor/audits'], queryParams };
  };
}
