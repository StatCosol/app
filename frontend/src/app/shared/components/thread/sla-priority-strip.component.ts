import { Component, Input, ChangeDetectionStrategy } from '@angular/core';

import { PriorityChipComponent } from '../status/priority-chip.component';
import { SlaAgeBadgeComponent } from '../status/sla-age-badge.component';
import { StatusChipComponent } from '../status/status-chip.component';

@Component({
  selector: 'ui-sla-priority-strip',
  standalone: true,
  imports: [PriorityChipComponent, SlaAgeBadgeComponent, StatusChipComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="flex items-center gap-2 p-2 rounded-lg bg-gray-50 border border-gray-200">
      <ui-priority-chip [priority]="priority"></ui-priority-chip>
      <ui-status-chip [status]="status"></ui-status-chip>
      <ui-sla-age-badge [openedAt]="openedAt" [slaHours]="slaHours"></ui-sla-age-badge>
    </div>
  `,
})
export class SlaPriorityStripComponent {
  @Input() priority = 'MEDIUM';
  @Input() status = 'OPEN';
  @Input() openedAt: string | Date | null = null;
  @Input() slaHours = 24;
}
