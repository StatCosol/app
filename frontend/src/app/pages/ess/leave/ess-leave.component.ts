import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { injectI18n } from '../../../core/i18n/i18n.service';
import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { forkJoin, Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { EssApiService, LeaveBalance, LeavePolicy, LeaveApplication } from '../ess-api.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../shared/toast/toast.service';
import {
  PageHeaderComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  StatusBadgeComponent,
  EmptyStateComponent,
  LoadingSpinnerComponent,
  ActionButtonComponent,
  FormInputComponent,
  FormSelectComponent,
  SelectOption,
  ModalComponent,
} from '../../../shared/ui';

@Component({
  selector: 'app-ess-leave',
  standalone: true,
  imports: [...I18N_PIPES, IconComponent,
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    DataTableComponent,
    TableCellDirective,
    StatusBadgeComponent,
    EmptyStateComponent,
    LoadingSpinnerComponent,
    ActionButtonComponent,
    FormInputComponent,
    FormSelectComponent,
    ModalComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './ess-leave.component.html',
})
export class EssLeaveComponent implements OnInit, OnDestroy {
  protected readonly i18n = injectI18n();
  loading = false;
  loadError = false;
  balances: LeaveBalance[] = [];
  policies: LeavePolicy[] = [];
  applications: LeaveApplication[] = [];

  showApplyForm = false;
  submitting = false;
  applyError = '';
  applyForm: any = {};
  private readonly destroy$ = new Subject<void>();

  applicationColumns: TableColumn[] = [
    { key: 'leaveType', header: 'Type', sortable: true },
    { key: 'fromDate', header: 'From', sortable: true },
    { key: 'toDate', header: 'To', sortable: true },
    { key: 'totalDays', header: 'Days', align: 'right', sortable: true },
    { key: 'reason', header: 'Reason' },
    { key: 'status', header: 'Status', sortable: true },
    { key: 'actions', header: '', align: 'right' },
  ];

  leaveTypeOptions: SelectOption[] = [];

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef, private dialog: ConfirmDialogService, private toast: ToastService) {}

  ngOnInit(): void {
    this.loadAll();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadAll(): void {
    this.loadError = false;
    this.loading = true;
    forkJoin({
      balances: this.api.getLeaveBalances(),
      policies: this.api.getLeavePolicies(),
      applications: this.api.listLeaveApplications(),
    })
    .pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
    )
    .subscribe({
      next: (data) => {
        this.loading = false;
        this.balances = data.balances;
        this.policies = data.policies;
        this.applications = data.applications;
        this.leaveTypeOptions = this.policies.map(p => ({
          value: p.leaveType,
          label: `${p.leaveName || p.leaveType} (${p.yearlyLimit} days/year)`,
        }));
      },
      error: () => {
        this.loading = false;
        this.loadError = true;
      },
    });
  }

  openApplyForm(): void {
    this.applyError = '';
    this.applyForm = {
      leaveType: '',
      fromDate: '',
      toDate: '',
      reason: '',
    };
    this.showApplyForm = true;
  }

  submitLeave(): void {
    if (!this.applyForm.leaveType) { this.applyError = this.i18n.t('Leave type is required'); return; }
    if (!this.applyForm.fromDate) { this.applyError = this.i18n.t('From date is required'); return; }
    if (!this.applyForm.toDate) { this.applyError = this.i18n.t('To date is required'); return; }
    if (this.applyForm.toDate < this.applyForm.fromDate) { this.applyError = this.i18n.t('To date must be on or after from date'); return; }
    this.submitting = true;
    this.applyError = '';
    this.api.applyLeave(this.applyForm)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.submitting = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => {
          this.submitting = false;
          this.showApplyForm = false;
          this.loadAll();
        },
        error: (e) => {
          this.submitting = false;
          this.applyError = e?.error?.message || this.i18n.t('Failed to submit leave application');
        },
      });
  }

  async cancelApplication(app: LeaveApplication): Promise<void> {
    if (!(await this.dialog.confirm(this.i18n.t('Cancel Leave'), this.i18n.t('Are you sure you want to cancel this leave application?'), { variant: 'danger', confirmText: this.i18n.t('Cancel Leave') }))) return;
    this.api.cancelLeave((app as any).id)
    .pipe(
      takeUntil(this.destroy$),
      finalize(() => this.cdr.detectChanges()),
    )
    .subscribe({
      next: () => this.loadAll(),
      error: () => {
        this.toast.error(this.i18n.t('Failed to cancel leave application.'));
      },
    });
  }
}
