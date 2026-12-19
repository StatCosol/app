import { Component, ChangeDetectionStrategy, ChangeDetectorRef, DestroyRef, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ClientBranchesService } from '../../core/client-branches.service';

@Component({
  standalone: true,
  selector: 'app-lowest-branches',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lb-card">
      <div class="lb-head">
        <h3 class="lb-title">Lowest Branch Compliance</h3>
        <input autocomplete="off" id="lb-month" name="month" type="month" [(ngModel)]="month" (change)="load()" class="lb-month" />
      </div>

      @if (loading) {
        <div class="lb-muted" style="padding:12px 0;">Loading…</div>
      }

      @if (!loading && errorMsg) {
        <div role="alert" class="lb-muted" style="padding:12px 0;color:#b91c1c;">
          {{ errorMsg }}
          <button type="button" (click)="load()" style="margin-left:8px;text-decoration:underline;font-weight:600;">Retry</button>
        </div>
      }

      @if (!loading && !errorMsg && rows.length) {
        <div class="table-wrap">
          <table class="lb-tbl">
            <thead>
              <tr>
                <th>#</th>
                <th>Branch</th>
                <th>State</th>
                <th>Completion</th>
                <th>Uploaded</th>
              </tr>
            </thead>
            <tbody>
              @for (r of rows; track r.branchId || r.branchName || $index; let i = $index) {
                <tr>
                  <td>{{ i + 1 }}</td>
                  <td style="font-weight:700;">{{ r.branchName }}</td>
                  <td>{{ r.stateCode || '—' }}</td>
                  <td>
                    <span class="lb-pct" [style.color]="r.completionPercent < 50 ? '#dc2626' : r.completionPercent < 80 ? '#d97706' : '#16a34a'">
                      {{ r.completionPercent }}%
                    </span>
                  </td>
                  <td class="lb-muted">{{ r.uploaded }}/{{ r.totalApplicable }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }

      @if (!loading && !errorMsg && !rows.length) {
        <div class="lb-muted" style="padding:16px 0;text-align:center;">
          No branch data available
        </div>
      }
    </div>
  `,
  styles: [`
    .lb-card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.04);margin-top:16px;}
    .lb-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;}
    .lb-title{font-size:15px;font-weight:700;color:#0f172a;margin:0;}
    .lb-month{border:1px solid #e2e8f0;border-radius:8px;padding:6px 10px;font-size:12px;background:#fff;}
    .lb-tbl{width:100%;border-collapse:collapse;}
    .lb-tbl th{font-size:11px;color:#5b6472;text-transform:uppercase;letter-spacing:.04em;padding:8px 10px;text-align:left;border-bottom:2px solid #f1f5f9;background:#f8fafc;}
    .lb-tbl td{padding:8px 10px;font-size:13px;color:#0f172a;border-bottom:1px solid #f8fafc;}
    .lb-pct{font-weight:800;font-size:14px;}
    .lb-muted{color:#636b78;font-size:12px;}
  `],
})
export class LowestBranchesComponent implements OnInit {
  private readonly destroyRef = inject(DestroyRef);
  private loadSub?: Subscription;
  month = '';
  rows: any[] = [];
  loading = false;
  errorMsg = '';

  constructor(private api: ClientBranchesService, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.month = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
    this.load();
  }

  load(): void {
    this.loading = true;
    this.errorMsg = '';
    this.cdr.markForCheck();

    this.loadSub?.unsubscribe();
    this.loadSub = this.api
      .getLowestBranches(this.month)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.rows = res?.items || [];
          this.loading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.rows = [];
          this.errorMsg = 'Could not load lowest branch compliance data.';
          this.loading = false;
          this.cdr.markForCheck();
        },
      });
  }
}
