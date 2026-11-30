import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil, timeout } from 'rxjs/operators';
import { PageHeaderComponent, LoadingSpinnerComponent, ActionButtonComponent } from '../../../shared/ui';
import { ProfileApiService, UserProfile } from '../../../core/api/profile.api';
import { ChangePasswordComponent } from '../../../shared/components/change-password/change-password.component';

@Component({
  standalone: true,
  selector: 'app-client-profile',
  imports: [IconComponent, FormsModule, PageHeaderComponent, LoadingSpinnerComponent, ActionButtonComponent, ChangePasswordComponent],
  template: `
    <div class="max-w-4xl mx-auto px-4 sm:px-6 py-6">
      <ui-page-header title="My Profile" description="Your account information" icon="user"></ui-page-header>

      @if (loading) {
<ui-loading-spinner text="Loading profile..."></ui-loading-spinner>
}

      @if (!loading && error) {
<div class="card text-center py-8">
        <p class="text-red-600">{{ error }}</p>
        <button class="compact-action btn-primary mt-4" (click)="loadProfile()" title="Retry" aria-label="Retry" data-action-label="Retry" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button>
      </div>
}

      @if (!loading && !error && user) {
<div class="space-y-6">
        <!-- Profile Card -->
        <div class="card">
          <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <span class="block text-sm font-medium text-gray-500 mb-1">Name</span>
              <div class="text-base text-gray-900">{{ user.name || '-' }}</div>
            </div>
            <div>
              <span class="block text-sm font-medium text-gray-500 mb-1">Email</span>
              <div class="text-base text-gray-900">{{ user.email || '-' }}</div>
            </div>
            <div>
              <span class="block text-sm font-medium text-gray-500 mb-1">Phone</span>
              <div class="text-base text-gray-900">{{ user.phone || '-' }}</div>
            </div>
            <div>
              <span class="block text-sm font-medium text-gray-500 mb-1">Role</span>
              <div class="text-base text-gray-900">{{ user.role || '-' }}</div>
            </div>
          </div>
        </div>

        <!-- Edit Profile -->
        <div class="card">
          <h3 class="text-lg font-semibold text-gray-900 mb-4">Update Profile</h3>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div>
              <label for="client-edit-name" class="block text-sm font-medium text-gray-700 mb-1">Name</label>
              <input type="text" id="client-edit-name" name="name" autocomplete="name" [(ngModel)]="editName" class="w-full rounded-lg border-gray-300 focus:border-accent-500 focus:ring-accent-500" />
            </div>
            <div>
              <label for="client-edit-phone" class="block text-sm font-medium text-gray-700 mb-1">Phone</label>
              <input type="text" id="client-edit-phone" name="phone" autocomplete="tel" [(ngModel)]="editPhone" class="w-full rounded-lg border-gray-300 focus:border-accent-500 focus:ring-accent-500" />
            </div>
          </div>
          <ui-button variant="primary" size="md" (click)="saveProfile()" [disabled]="saving">
            {{ saving ? 'Saving...' : 'Save Changes' }}
          </ui-button>
          @if (saveMsg) {
<span class="ml-3 text-sm text-green-600">{{ saveMsg }}</span>
}
        </div>

        <!-- Change Password -->
        <ui-change-password></ui-change-password>
      </div>
}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./client-profile.component.scss'],
})
export class ClientProfileComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  user: UserProfile | null = null;
  loading = false;
  error: string | null = null;

  editName = '';
  editPhone = '';
  saving = false;
  saveMsg = '';

  constructor(private profileApi: ProfileApiService, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.loadProfile();
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadProfile() {
    this.loading = true;
    this.error = null;
    this.profileApi.getProfile().pipe(
      takeUntil(this.destroy$),
      timeout(10000),
      finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (u) => {
        this.loading = false;
        this.user = u;
        this.editName = u.name || '';
        this.editPhone = u.phone || '';
        this.cdr.detectChanges();
      },
      error: () => {
        this.loading = false;
        this.error = 'Failed to load profile.';
        this.cdr.detectChanges();
      },
    });
  }

  saveProfile() {
    if (this.saving) return;
    this.saving = true;
    this.saveMsg = '';
    this.profileApi.updateProfile({ name: this.editName, phone: this.editPhone }).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.saving = false;
        this.saveMsg = 'Profile updated.';
        this.cdr.detectChanges();
        this.loadProfile();
      },
      error: () => {
        this.saving = false;
        this.saveMsg = '';
        this.cdr.detectChanges();
      },
    });
  }
}
