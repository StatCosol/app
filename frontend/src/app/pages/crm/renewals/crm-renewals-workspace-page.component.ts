import { Component, ChangeDetectionStrategy } from '@angular/core';
import { CrmRenewalsComponent } from './crm-renewals.component';

@Component({
  standalone: true,
  selector: 'app-crm-renewals-workspace-page',
  imports: [CrmRenewalsComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-crm-renewals></app-crm-renewals>`,
})
export class CrmRenewalsWorkspacePageComponent {}
