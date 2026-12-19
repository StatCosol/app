import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { DataTableComponent } from './data-table.component';

describe('table record search', () => {
  it('finds both visible values in a custom cell without a matching row property', () => {
    const table = new DataTableComponent();
    table.columns = [{ key: 'clientBranch', header: 'Client / Branch',
      searchValue: row => `${row.clientName || '-'} ${row.branchName || '-'}`,
      exportValue: () => 'CSV-only value' }];
    table.data = [{ clientName: 'Acme', branchName: 'Hyderabad' },
      { clientName: 'Other', branchName: null }];
    for (const term of ['acme', 'HYDERABAD']) {
      table.searchTerm = term;
      expect(table.displayedRows).toEqual([{ row: table.data[0], index: 0 }]);
    }
    table.searchTerm = 'CSV-only';
    expect(table.displayedRows).toEqual([]);
    table.searchTerm = 'other';
    expect(table.displayedRows[0].index).toBe(1);
  });
  it('preserves source indices for editable cells and row actions after filtering', () => {
    const table = new DataTableComponent();
    table.columns = [{ key: 'name', header: 'Name' }];
    table.data = [{ name: 'Alpha' }, { name: 'Beta' }];
    table.searchTerm = '  BETA  ';
    expect(table.displayedRows).toEqual([{ row: table.data[1], index: 1 }]);
    table.searchTerm = '';
    expect(table.displayedRows).toHaveLength(2);
  });

  it('searches computed cell values and handles missing values', () => {
    const table = new DataTableComponent();
    table.columns = [{ key: 'branch', header: 'Branch', exportValue: row => row.branch?.name }];
    table.data = [{ branch: null }, { branch: { name: 'Hyderabad' } }];
    table.searchTerm = 'hyderabad';
    expect(table.displayedRows.map(entry => entry.index)).toEqual([1]);
    table.searchTerm = 'unknown';
    expect(table.displayedRows).toEqual([]);
    table.enableSearch = false;
    expect(table.displayedRows).toHaveLength(2);
  });
});

describe('table phone cards (opt-in)', () => {
  const columns = [
    { key: 'name', header: 'Task', card: 'title' as const },
    { key: 'branch', header: 'Branch', cardLabel: 'Unit' },
    { key: 'select', header: '' },
    { key: 'actions', header: 'Actions', align: 'right' as const, card: 'actions' as const },
  ];

  it('adds no class, role or label while off, even with card columns named', () => {
    const table = new DataTableComponent();
    table.columns = columns;
    expect(table.phoneCards).toBe(false);
    expect(columns.map(col => table.getCellClasses(col))).toEqual([
      'px-4 py-4 text-sm text-gray-700 truncate max-w-0 text-left',
      'px-4 py-4 text-sm text-gray-700 truncate max-w-0 text-left',
      'px-4 py-4 text-sm text-gray-700 truncate max-w-0 text-left',
      'px-4 py-4 text-sm text-gray-700 truncate max-w-0 text-right',
    ]);
    expect(columns.map(col => table.cardLabel(col))).toEqual([null, null, null, null]);
    expect(['table', 'row', 'cell', 'columnheader'].map(role => table.cardRole(role))).toEqual([null, null, null, null]);
  });

  it('names each value by its header (or cardLabel), marks the card parts and keeps table roles when on', () => {
    for (const mode of [true, 1000] as const) {
      const table = new DataTableComponent();
      table.columns = columns;
      table.phoneCards = mode;
      expect(columns.map(col => table.cardLabel(col))).toEqual([null, 'Unit', null, 'Actions']);
      expect(table.getCellClasses(columns[0])).toMatch(/ phone-cards__title$/);
      expect(table.getCellClasses(columns[1])).not.toContain('phone-cards__');
      expect(table.getCellClasses(columns[3])).toMatch(/text-right phone-cards__actions$/);
      expect(table.cardRole('cell')).toBe('cell');
    }
  });
});
