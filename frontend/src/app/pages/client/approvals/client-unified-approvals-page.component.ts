import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ClientUnifiedApprovalsComponent } from './client-unified-approvals.component';

@Component({
  standalone: true,
  selector: 'app-client-unified-approvals-page',
  imports: [ClientUnifiedApprovalsComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-client-unified-approvals></app-client-unified-approvals>`,
})
export class ClientUnifiedApprovalsPageComponent {}
