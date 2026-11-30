import { Component, ChangeDetectionStrategy } from '@angular/core';
import { BranchDetailComponent } from './branch-detail.component';

@Component({
  standalone: true,
  selector: 'app-client-branch-detail-workspace-page',
  imports: [BranchDetailComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-branch-detail></app-branch-detail>`,
})
export class ClientBranchDetailWorkspacePageComponent {}
