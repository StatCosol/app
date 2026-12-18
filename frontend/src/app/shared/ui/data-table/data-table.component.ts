import { Component, Input, Output, EventEmitter, ContentChildren, QueryList, TemplateRef, Directive , ChangeDetectionStrategy} from '@angular/core';
import { CommonModule } from '@angular/common';

export interface TableColumn {
  key: string;
  header: string;
  sortable?: boolean;
  width?: string;
  align?: 'left' | 'center' | 'right';
  /** Custom value accessor for CSV export — use when the cell is rendered from computed data. */
  exportValue?: (row: any) => unknown;
  /** Text shown by a custom cell, independently of its CSV representation. */
  searchValue?: (row: any) => unknown;
  /** Override substring matching for a column with overlapping labels. The term is trimmed and lowercased. */
  matchesSearch?: (row: any, term: string) => boolean;
  /** Only with phoneCards on: this cell is the card's name line, its status line or its button strip. */
  card?: 'title' | 'status' | 'actions';
  /** Only with phoneCards on: the name shown beside the value on a card (default: the header; none for the title). */
  cardLabel?: string;
}

export interface SortEvent {
  column: string;
  direction: 'asc' | 'desc' | null;
}

export interface PaginationEvent {
  page: number;
  pageSize: number;
}

@Directive({
  selector: '[uiTableCell]',
  standalone: true,
})
export class TableCellDirective {
  @Input('uiTableCell') columnKey = '';
  constructor(public template: TemplateRef<any>) {}
}

@Component({
  selector: 'ui-data-table',
  host: { class: 'bs-surface' },
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule],
  template: `
    <div class="animate-fade-up">
      <!-- Table display preferences affect this table only. -->
      <div class="table-tools">
      <ng-content select="[tableActions]"></ng-content>
      @if (enableSearch) {
        <label class="block text-sm text-gray-600">
          {{ showPagination ? 'Search this page' : 'Search records' }}
          <input type="search" class="workspace-search form-control" placeholder="Type to search…"
            [value]="searchTerm" (input)="searchTerm = $any($event.target).value" />
        </label>
        @if (searchTerm.trim()) {
          <span class="text-sm text-gray-500" role="status">{{ displayedRows.length }} matching records</span>
        }
      }
      @if (allowColumnSelection && columns.length > 1) {
        <details><summary>Columns · {{ visibleColumns.length }}/{{ columns.length }}</summary>
          <div class="column-options">
          @for (col of columns; track col.key) {
            <label><input type="checkbox" [checked]="isColumnVisible(col.key)" [disabled]="isColumnVisible(col.key) && visibleColumns.length === 1" (change)="toggleColumn(col.key)" />{{ col.header || 'Actions' }}</label>
          }
          </div>
        </details>
      }
      <!-- Export toolbar -->
      @if (exportFileName && !loading && data.length > 0) {
        <div class="flex justify-end mb-2">
          <button
            type="button"
            (click)="exportCsv()"
            class="btn btn-outline-primary btn-sm">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3"/>
            </svg>
            Export loaded rows
          </button>
        </div>
      }

      </div>
      <!-- Table -->
      <div class="table-scroll overflow-x-auto" [class.phone-cards-fit-760]="phoneCards === 760" [class.phone-cards-fit-1000]="phoneCards === 1000" [class.phone-cards-fit-1150]="phoneCards === 1150" role="region" [attr.aria-label]="tableLabel" tabindex="0" [attr.aria-busy]="loading">
        <table class="table table-hover w-full table-fixed" [class.phone-cards]="!!phoneCards" [attr.role]="cardRole('table')" [style.min-width]="minWidth" [style.--table-floor]="smallScreenFloor">
          <thead>
            <tr [attr.role]="cardRole('row')">
              @for (col of visibleColumns; track col) {
<th
                  scope="col"
                  [attr.role]="cardRole('columnheader')"
                  [style.width]="col.width"
                  [ngClass]="getHeaderClasses(col)"
                  [attr.aria-sort]="col.sortable ? (sortColumn === col.key ? (sortDirection === 'asc' ? 'ascending' : sortDirection === 'desc' ? 'descending' : 'none') : 'none') : null"
                  [attr.tabindex]="col.sortable ? 0 : null"
                  (keydown.enter)="col.sortable && onSort(col.key)"
                  (keydown.space)="sortWithSpace($event, col)"
                  (click)="col.sortable && onSort(col.key)">
                <div class="flex items-center gap-1.5" [ngClass]="{'justify-center': col.align === 'center', 'justify-end': col.align === 'right'}">
                  <span>{{ col.header }}</span>
                  @if (col.sortable) {

                    @if (sortColumn !== col.key) {
<svg class="w-3.5 h-3.5 text-gray-400 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>
                    </svg>
}
                    @if (sortColumn === col.key && sortDirection === 'asc') {
<svg class="w-3.5 h-3.5 text-accent-500 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 15l7-7 7 7"></path>
                    </svg>
}
                    @if (sortColumn === col.key && sortDirection === 'desc') {
<svg class="w-3.5 h-3.5 text-accent-500 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M19 9l-7 7-7-7"></path>
                    </svg>
}

}
                </div>
              </th>
}
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            @if (loading) {

              <tr [attr.role]="cardRole('row')">
                <td [attr.colspan]="visibleColumns.length" [attr.role]="cardRole('cell')" class="px-6 py-16 text-center">
                  <div class="flex flex-col items-center justify-center gap-3">
                    <svg class="animate-spin h-8 w-8 text-accent-500" fill="none" viewBox="0 0 24 24">
                      <circle class="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                      <path class="opacity-80" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    <span class="text-sm font-medium text-gray-500">Loading data...</span>
                  </div>
                </td>
              </tr>

}
            @if (!loading && displayedRows.length === 0) {

              <tr [attr.role]="cardRole('row')">
                <td [attr.colspan]="visibleColumns.length" [attr.role]="cardRole('cell')" class="px-6 py-16 text-center">
                  <div class="flex flex-col items-center">
                    <div class="w-14 h-14 rounded-2xl bg-gray-100 flex items-center justify-center mb-3">
                      <svg class="h-7 w-7 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"></path>
                      </svg>
                    </div>
                    <p class="text-sm font-semibold text-gray-700">{{ searchTerm.trim() ? 'No matching records' : emptyMessage }}</p>
                    <p class="text-xs text-gray-400 mt-1">Try adjusting your search or filters</p>
                  </div>
                </td>
              </tr>

}
            @if (!loading && data.length > 0) {

              @for (entry of displayedRows; track entry.row) {
                @let row = entry.row;
<tr
                  class="hover:bg-gray-50/80 transition-colors duration-150"
                  [attr.role]="cardRole('row')"
                  [class.cursor-pointer]="clickable"
                  [attr.tabindex]="clickable ? 0 : null"
                  (keydown.enter)="activateRow($event, row, entry.index)"
                  (click)="onRowClick(row, entry.index)">
                @for (col of visibleColumns; track col) {
<td [ngClass]="getCellClasses(col)" [attr.role]="cardRole('cell')" [attr.data-label]="cardLabel(col)">
                  @if (getCellTemplate(col.key); as tmpl) {

                    <ng-container *ngTemplateOutlet="tmpl; context: { $implicit: row, row: row, value: row[col.key], index: entry.index }"></ng-container>

} @else {
{{ row[col.key] }}
}

                </td>
}
              </tr>
}

}
          </tbody>
        </table>
      </div>

      <!-- Pagination -->
      @if (showPagination && !loading && data.length > 0) {
<div
           class="table-pagination px-4 sm:px-6 py-4 border-t border-gray-100 bg-gray-50/60 flex flex-wrap items-center justify-between gap-3">
        <div class="text-sm text-gray-500 font-medium">
          Showing <span class="text-gray-800">{{ startItem }}</span> to <span class="text-gray-800">{{ endItem }}</span> of <span class="text-gray-800">{{ totalItems }}</span>
        </div>
        <div class="inline-flex items-center gap-1 rounded-2xl border border-gray-200 bg-white px-2 py-1.5 shadow-sm whitespace-nowrap">
          <button
            type="button"
            [disabled]="currentPage === 1"
            (click)="onPageChange(1)"
            class="inline-flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold text-brand-600 transition hover:bg-brand-50 disabled:text-gray-300 disabled:cursor-not-allowed"
            title="First page"
            aria-label="First page">&#171;</button>

          <button
            type="button"
            [disabled]="currentPage === 1"
            (click)="onPageChange(currentPage - 1)"
            class="inline-flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold text-brand-600 transition hover:bg-brand-50 disabled:text-gray-300 disabled:cursor-not-allowed"
            title="Previous page"
            aria-label="Previous page">&#8249;</button>

          <div class="flex items-center gap-1.5 px-2 text-gray-800">
            <span class="text-sm font-semibold">Page</span>
            <input
              name="uiDataTablePage"
              type="number"
              min="1"
              [max]="totalPages"
              [value]="currentPage"
              (keydown.enter)="commitPageInput($event)"
              (blur)="commitPageInput($event)"
              class="h-8 w-14 rounded-md border border-gray-300 bg-white text-center text-sm font-semibold outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-200 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              aria-label="Current page" />
            <span class="text-sm font-semibold">of {{ totalPages }}</span>
          </div>

          <button
            type="button"
            [disabled]="currentPage >= totalPages"
            (click)="onPageChange(currentPage + 1)"
            class="inline-flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold text-brand-600 transition hover:bg-brand-50 disabled:text-gray-300 disabled:cursor-not-allowed"
            title="Next page"
            aria-label="Next page">&#8250;</button>

          <button
            type="button"
            [disabled]="currentPage >= totalPages"
            (click)="onPageChange(totalPages)"
            class="inline-flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold text-brand-600 transition hover:bg-brand-50 disabled:text-gray-300 disabled:cursor-not-allowed"
            title="Last page"
            aria-label="Last page">&#187;</button>
        </div>
      </div>
}
    </div>
  `,
  styles: [`
    /* Scroll sideways rather than cut every value to two letters. */
    @media (max-width: 1023.98px) {
      table { min-width: var(--table-floor) !important; }
      td { white-space: normal; overflow-wrap: anywhere; }
    }
  `],
})
export class DataTableComponent {
  @Input() columns: TableColumn[] = [];
  @Input() data: any[] = [];
  @Input() loading = false;
  @Input() emptyMessage = 'No data available';
  @Input() tableLabel = 'Data table';
  @Input() enableSearch = true;
  searchTerm = '';
  /** Search loaded records; retain source indices used by editing templates. */
  get displayedRows(): { row: any; index: number }[] {
    const term = this.enableSearch ? this.searchTerm.trim().toLocaleLowerCase() : '';
    return this.data.map((row, index) => ({ row, index })).filter(({ row }) =>
      !term || this.columns.some(col => {
        if (!col.header) return false;
        if (col.matchesSearch) return col.matchesSearch(row, term);
        const value = col.searchValue ? col.searchValue(row)
          : col.exportValue ? col.exportValue(row) : row?.[col.key];
        return value != null && String(value).toLocaleLowerCase().includes(term);
      }),
    );
  }
  @Input() allowColumnSelection = true;
  private hiddenColumns = new Set<string>();
  get visibleColumns(): TableColumn[] {
    const visible = this.columns.filter(col => !this.hiddenColumns.has(col.key));
    return visible.length ? visible : this.columns.slice(0, 1);
  }
  isColumnVisible(key: string): boolean { return this.visibleColumns.some(col => col.key === key); }
  toggleColumn(key: string): void {
    if (this.isColumnVisible(key)) {
      if (this.visibleColumns.length > 1) this.hiddenColumns.add(key);
    } else this.hiddenColumns.delete(key);
  }
  sortWithSpace(event: Event, col: TableColumn): void {
    if (col.sortable) { event.preventDefault(); this.onSort(col.key); }
  }
  activateRow(event: Event, row: any, index: number): void {
    if (event.target === event.currentTarget) this.onRowClick(row, index);
  }
  /**
   * Floor for the table's width before the wrapper starts scrolling.
   *
   * 600px suits the wide tables this was built for — it stops eight columns
   * crushing into an unreadable concertina on a narrow screen. It is wrong for a
   * short one: a three-column table in a side card was pushed past its container
   * and grew a horizontal scrollbar for a single row of data.
   *
   * Kept as the default so every existing table behaves exactly as before, and
   * overridable ("0") where the column count does not need the floor.
   */
  @Input() minWidth = '600px';
  /** Phones and tablets: room for each column, unless the table opted out with "0". */
  get smallScreenFloor(): string {
    // A column with a fixed width takes exactly that; the others need a readable share.
    const columns = this.visibleColumns.map((c) => (/^[\d.]+(px|rem)$/.test(c.width ?? '') ? c.width : '8.5rem'));
    return parseFloat(this.minWidth) === 0
      ? '0px'
      : `max(${this.minWidth}, ${columns.join(' + ') || '0px'})`;
  }
  /**
   * Opt-in: show each row as a card (styles/phone-cards.scss) where the table
   * would scroll sideways. true = below 640px of window; 760, 1000 or 1150 =
   * also whenever the list itself is narrower than that (a tablet, or a sidebar
   * beside it). Name the card's parts with TableColumn.card; every other value
   * gets its column header beside it. Off (the default) renders exactly as before.
   */
  @Input() phoneCards: boolean | 760 | 1000 | 1150 = false;
  /** Table roles kept on the cards, which are no longer table boxes (Safari and VoiceOver drop them otherwise). */
  cardRole(role: string): string | null {
    return this.phoneCards ? role : null;
  }
  cardLabel(col: TableColumn): string | null {
    if (!this.phoneCards || col.card === 'title') return null;
    return (col.cardLabel ?? col.header) || null;
  }
  @Input() clickable = false;
  /** When set, an "Export CSV" button is shown that downloads the current rows as <name>.csv */
  @Input() exportFileName = '';

  // Sorting
  @Input() sortColumn: string | null = null;
  @Input() sortDirection: 'asc' | 'desc' | null = null;
  @Output() sortChange = new EventEmitter<SortEvent>();

  // Pagination
  @Input() showPagination = false;
  @Input() currentPage = 1;
  @Input() pageSize = 10;
  @Input() totalItems = 0;
  @Output() pageChange = new EventEmitter<PaginationEvent>();

  // Row click
  @Output() rowClick = new EventEmitter<{ row: any; index: number }>();

  // Cell templates
  @ContentChildren(TableCellDirective) cellTemplates!: QueryList<TableCellDirective>;

  getCellTemplate(columnKey: string): TemplateRef<any> | null {
    const directive = this.cellTemplates?.find(t => t.columnKey === columnKey);
    return directive?.template || null;
  }

  getHeaderClasses(col: TableColumn): string {
    const base = 'px-4 py-3.5 text-xs font-bold text-gray-500 uppercase tracking-wider bg-gradient-to-b from-gray-50 to-gray-100/80 border-b-2 border-gray-200/80 sticky top-0 z-10';
    const align = col.align === 'center' ? 'text-center' : col.align === 'right' ? 'text-right' : 'text-left';
    const cursor = col.sortable ? 'cursor-pointer select-none hover:text-gray-700 transition-colors' : '';
    return `${base} ${align} ${cursor}`;
  }

  getCellClasses(col: TableColumn): string {
    const base = 'px-4 py-4 text-sm text-gray-700 truncate max-w-0';
    const align = col.align === 'center' ? 'text-center' : col.align === 'right' ? 'text-right' : 'text-left';
    return this.phoneCards && col.card ? `${base} ${align} phone-cards__${col.card}` : `${base} ${align}`;
  }

  onSort(column: string): void {
    let direction: 'asc' | 'desc' | null = 'asc';

    if (this.sortColumn === column) {
      if (this.sortDirection === 'asc') direction = 'desc';
      else if (this.sortDirection === 'desc') direction = null;
    }

    this.sortChange.emit({ column, direction });
  }

  onPageChange(page: number): void {
    const safePage = this.normalizePage(page);
    if (safePage === this.currentPage) return;
    this.pageChange.emit({ page: safePage, pageSize: this.pageSize });
  }

  commitPageInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (!input) return;

    const parsed = Number(input.value);
    const safePage = this.normalizePage(parsed);

    input.value = String(safePage);
    this.onPageChange(safePage);
  }

  onRowClick(row: any, index: number): void {
    if (this.clickable) {
      this.rowClick.emit({ row, index });
    }
  }

  get totalPages(): number {
    return Math.ceil(this.totalItems / this.pageSize) || 1;
  }

  private normalizePage(page: number): number {
    if (!Number.isFinite(page)) return this.currentPage || 1;
    const rounded = Math.trunc(page);
    return Math.min(this.totalPages, Math.max(1, rounded));
  }

  exportCsv(): void {
    // Columns without a header are action columns — skip them in the export.
    const cols = this.visibleColumns.filter((c) => c.header);
    const escape = (v: unknown): string => {
      let s = v == null ? '' : String(v);
      if (typeof v === 'string' && /^[=+@\-\t\r]/.test(s)) s = "'" + s;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [
      cols.map((c) => escape(c.header)).join(','),
      ...this.data.map((row) =>
        cols.map((c) => escape(c.exportValue ? c.exportValue(row) : row[c.key])).join(','),
      ),
    ];
    // BOM so Excel opens the file as UTF-8
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.exportFileName}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  get startItem(): number {
    return (this.currentPage - 1) * this.pageSize + 1;
  }

  get endItem(): number {
    return Math.min(this.currentPage * this.pageSize, this.totalItems);
  }
}
