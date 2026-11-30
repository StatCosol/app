import { Component, ChangeDetectionStrategy } from '@angular/core';
import { CcoOversightComponent } from '../cco-oversight.component';

@Component({
  standalone: true,
  selector: 'app-cco-oversight-exception-page',
  imports: [CcoOversightComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-cco-oversight></app-cco-oversight>`,
})
export class CcoOversightExceptionPageComponent {}

