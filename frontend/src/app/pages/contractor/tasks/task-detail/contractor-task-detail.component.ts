import { Component, ChangeDetectorRef, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { finalize, timeout, takeUntil } from 'rxjs/operators';
import { Subject, Subscription } from 'rxjs';
import { FileDropzoneComponent } from '../../shared/file-dropzone.component';
import { ComplianceService } from '../../../../core/compliance.service';
import {
  PageHeaderComponent,
  StatusBadgeComponent,
  LoadingSpinnerComponent,
  EmptyStateComponent,
  IconComponent,
} from '../../../../shared/ui';

@Component({
  standalone: true,
  selector: 'app-contractor-task-detail',
  imports: [
    RouterModule,
    FormsModule,
    FileDropzoneComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    IconComponent,
  ],
  templateUrl: './contractor-task-detail.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['../../shared/contractor-theme.scss', './contractor-task-detail.component.scss'],
})
export class ContractorTaskDetailComponent implements OnInit, OnDestroy {
  id!: string;
  task: any;
  evidence: any[] = [];
  files: File[] = [];
  notes = '';

  loading = false;
  loadError = '';
  actionError = '';
  uploading = false;
  submitting = false;
  private destroy$ = new Subject<void>();
  private loadSub?: Subscription;

  constructor(
    private route: ActivatedRoute,
    private api: ComplianceService,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit() {
    this.id = String(this.route.snapshot.paramMap.get('id') || '');
    this.load();
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  load() {
    this.loadSub?.unsubscribe();
    this.loading = true;
    this.loadError = '';
    this.actionError = '';
    this.loadSub = this.api
      .getContractorTaskById(this.id)
      .pipe(
        takeUntil(this.destroy$),
        timeout(10000),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res: any) => {
          this.loading = false;
          this.task = res;
          this.evidence = this.task?.evidence || [];
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.loading = false;
          this.task = null;
          this.loadError = err?.error?.message || 'Could not load this compliance task. Please retry.';
          this.cdr.markForCheck();
        },
      });
  }

  canEdit(): boolean {
    const s = (this.task?.status || '').toUpperCase();
    return s !== 'APPROVED' && s !== 'SUBMITTED';
  }

  async upload() {
    if (!this.files.length) return;
    this.uploading = true;
    this.actionError = '';

    this.api.contractorUploadEvidence(String(this.id), this.files[0], this.notes).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.files = [];
        this.notes = '';
        this.uploading = false;
        this.cdr.markForCheck();
        this.load();
      },
      error: (err) => {
        this.uploading = false;
        this.actionError = err?.error?.message || 'Could not upload evidence. Please check the file and try again.';
        this.cdr.markForCheck();
      },
    });
  }

  submit() {
    if ((this.evidence?.length || 0) < 1) return;
    this.submitting = true;
    this.actionError = '';
    this.api.contractorSubmit(String(this.id)).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.submitting = false;
        this.cdr.markForCheck();
        this.load();
      },
      error: (err) => {
        this.submitting = false;
        this.actionError = err?.error?.message || 'Could not submit task for review. Please try again.';
        this.cdr.markForCheck();
      },
    });
  }
}
