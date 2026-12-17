export type DueTab = 'OVERDUE' | 'DUE_SOON' | 'THIS_MONTH' | 'COMPLETED' | 'PENDING' | 'AWAITING_APPROVAL';
export type DueItemStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'OVERDUE';
export type DueCategory = 'RETURN' | 'RENEWAL' | 'AMENDMENT';

export interface DueItemRow {
  id: string;
  clientId: string;
  clientName: string;
  branchId: string;
  branchName: string;
  category: DueCategory;
  act: string;
  title: string;
  period?: string;
  dueDate: string;
  status: DueItemStatus;
  /** Why the server would refuse an approval now; null when it can be approved. */
  approvalBlockedReason?: string | null;
  canReject?: boolean;
  assigneeRole?: 'BRANCH' | 'CRM' | 'CLIENT';
  ownerAssigned?: string | null;
  lastReminderAt?: string | null;
  evidenceUrl?: string;
  remarks?: string;
  lastUpdatedAt: string;
}

export interface DueKpis {
  overdue: number;
  dueSoon: number;
  thisMonth: number;
  /** Approved and submitted together; awaitingApproval is the submitted part. */
  completed: number;
  awaitingApproval?: number;
}
