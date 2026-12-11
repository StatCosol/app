import { ESTABLISHMENT_CATEGORIES } from './data/establishment-checklists';
import { FACTORY_CATEGORIES } from './data/factory-checklist';

export interface EntryItem {
  id: string;
  serial: number;
  head: string;
  statute: string;
  legalProvision: string | null;
  auditParameter: string | null;
  description: string;
  relevantForm: string | null;
  dueDate: string | null;
  maxMarks: number;
  riskType: string;
  answerOptions: string[] | null;
}
export interface EntryCategory {
  name: string;
  /** Audit types this category was written for. Every category stays selectable for any audit. */
  unitTypes?: string[];
  items: EntryItem[];
}
export const CATALOGUE_VERSION = 'factory-exports-2026-11-04-v1';
export const ENTRY_CATEGORIES: EntryCategory[] = [
  ...FACTORY_CATEGORIES.map((c) => ({ ...c, unitTypes: ['FACTORY'] })),
  ...ESTABLISHMENT_CATEGORIES,
];
export const MISSING_FACTORY_CATEGORIES = [
  'Telangana Factory_Part A_2018',
  'Arms Act 2018',
  'Dangerous Machine 2018',
  'Telengana_Fire Force_2018',
];
export const ENTRY_TYPES = [
  { value: 'FACTORY', label: 'Factory', available: true },
  {
    value: 'SHOPS_ESTABLISHMENT',
    label: 'Shops & Establishments',
    available: true,
  },
  { value: 'WAREHOUSE', label: 'Warehouse', available: true },
  { value: 'CONTRACTOR', label: 'Contractor', available: true },
];

/**
 * The checklist type of an audit, or null when the audit has no statutory
 * checklist. An audit of a contractor is a Contractor audit whatever unit it
 * was raised under.
 */
export function entryTypeOf(audit: {
  auditType?: string | null;
  contractorUserId?: string | null;
}): string | null {
  const type = audit.contractorUserId ? 'CONTRACTOR' : audit.auditType || '';
  return ENTRY_TYPES.some((t) => t.value === type && t.available) ? type : null;
}

export function entryScore(
  items: EntryItem[],
  answers: { item_id: string; status: string }[],
) {
  const byId = new Map(answers.map((a) => [a.item_id, a]));
  let maximum = 0,
    obtained = 0;
  for (const item of items) {
    const answer = byId.get(item.id);
    if (!answer || answer.status === 'NOT_APPLICABLE') continue;
    maximum += item.maxMarks;
    if (answer.status === 'COMPLIED') obtained += item.maxMarks;
  }
  return {
    maximum,
    obtained,
    percentage: maximum ? Math.round((10000 * obtained) / maximum) / 100 : null,
  };
}
