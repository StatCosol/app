import { Component, ChangeDetectionStrategy } from '@angular/core';
import { PayrollRunsComponent } from './payroll-runs.component';

@Component({
  standalone: true,
  selector: 'app-payroll-runs-console-page',
  imports: [PayrollRunsComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-payroll-runs></app-payroll-runs>`,
})
export class PayrollRunsConsolePageComponent {}
