import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { catchError, of } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ClientBranchesService } from '../../core/client-branches.service';

/** The branch a BranchDesk page opens on: the one its link names, when the user has it. */
export function openingBranch(auth: AuthService, route: ActivatedRoute): string {
  const mine = auth.getBranchIds().map(String);
  const asked = route.snapshot.queryParamMap.get('branchId') || '';
  return mine.includes(asked) || !mine.length ? asked : mine[0];
}

/** Lets a user of several branches choose one. Shows nothing for a single branch. */
@Component({
  selector: 'app-branch-picker',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (options().length > 1) {
      <label class="branch-picker">
        <span>Branch</span>
        <select name="branchPicker" [ngModel]="branchId" (ngModelChange)="branchIdChange.emit($event)" [disabled]="disabled">
          @for (branch of options(); track branch.id) { <option [value]="branch.id">{{ branch.name }}</option> }
        </select>
      </label>
    }
  `,
  styles: [`
    .branch-picker { display: flex; flex-direction: column; gap: .35rem; max-width: 22rem; margin-bottom: 1rem; }
    .branch-picker span { font-size: .75rem; font-weight: 600; color: #475569; }
    .branch-picker select { width: 100%; min-height: 44px; border: 1px solid #cbd5e1; border-radius: .5rem; padding: .5rem .65rem; font-size: .875rem; color: #0f172a; background: #fff; }
  `],
})
export class BranchPickerComponent implements OnInit {
  @Input() branchId = '';
  @Input() disabled = false;
  @Output() readonly branchIdChange = new EventEmitter<string>();

  readonly options = signal<{ id: string; name: string }[]>([]);
  private readonly auth = inject(AuthService);
  private readonly branches = inject(ClientBranchesService);

  ngOnInit(): void {
    const mine = this.auth.getBranchIds().map(String);
    if (mine.length < 2) return;
    this.branches.list().pipe(catchError(() => of([]))).subscribe((rows) => {
      const names = new Map((rows || []).map((b: any) => [String(b.id), b.branchName || b.branchname || b.name]));
      // Without names the branches stay selectable, told apart by number.
      this.options.set(mine.map((id, i) => ({ id, name: names.get(id) || `Branch ${i + 1}` })));
    });
  }
}
