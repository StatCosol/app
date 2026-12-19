import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ClientPayrollConfigComponent } from './client-payroll-config.component';

@Component({
  standalone: true,
  imports: [ClientPayrollConfigComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-client-payroll-config></app-client-payroll-config>`,
})
export class ClientPayrollConfigPageComponent {}
