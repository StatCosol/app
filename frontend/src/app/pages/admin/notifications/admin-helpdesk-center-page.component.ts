import { Component, ChangeDetectionStrategy } from '@angular/core';
import { AdminNotificationsComponent } from './admin-notifications.component';

@Component({
  standalone: true,
  selector: 'app-admin-helpdesk-center-page',
  imports: [AdminNotificationsComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-admin-notifications></app-admin-notifications>`,
})
export class AdminHelpdeskCenterPageComponent {}
