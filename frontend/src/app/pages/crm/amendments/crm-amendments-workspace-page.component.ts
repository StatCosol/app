import { Component, ChangeDetectionStrategy } from '@angular/core';
import { CrmAmendmentsComponent } from './crm-amendments.component';

@Component({
  standalone: true,
  selector: 'app-crm-amendments-workspace-page',
  imports: [CrmAmendmentsComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-crm-amendments></app-crm-amendments>`,
})
export class CrmAmendmentsWorkspacePageComponent {}
