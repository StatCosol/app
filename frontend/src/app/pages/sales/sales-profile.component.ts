import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';

import { AuthService } from '../../core/auth.service';
import { PageHeaderComponent } from '../../shared/ui';

@Component({
  selector: 'app-sales-profile',
  standalone: true,
  imports: [PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="max-w-2xl mx-auto space-y-5">
      <ui-page-header title="My Profile" subtitle="Your sales workspace identity"></ui-page-header>
      <div class="bg-white rounded-xl border border-gray-200 p-5">
        @if (!user) {
<div class="text-gray-500 text-sm">Loading…</div>
}
        @if (user) {
<dl class="text-sm divide-y divide-gray-100">
          <div class="py-2 grid grid-cols-3 gap-2"><dt class="text-gray-500">Name</dt><dd class="col-span-2 text-gray-900 font-medium">{{ user.name }}</dd></div>
          <div class="py-2 grid grid-cols-3 gap-2"><dt class="text-gray-500">Email</dt><dd class="col-span-2">{{ user.email }}</dd></div>
          <div class="py-2 grid grid-cols-3 gap-2"><dt class="text-gray-500">Role</dt><dd class="col-span-2">{{ user.roleCode }}</dd></div>
        </dl>
}
      </div>
    </div>
  `,
})
export class SalesProfileComponent implements OnInit {
  user: any = null;
  constructor(private auth: AuthService) {}
  ngOnInit(): void {
    this.user = this.auth.getUser();
    this.auth.fetchMe().subscribe((u) => (this.user = u || this.user));
  }
}
