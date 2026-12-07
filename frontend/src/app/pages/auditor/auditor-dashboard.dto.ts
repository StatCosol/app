/**
 * Auditor Dashboard Data Transfer Objects
 * Audit execution view - assigned audits, observations, evidence, and reporting
 */

/** Request filters for Auditor dashboard data */
export interface AuditorFilters {
  clientId?: string | null;
  auditType?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
}

/** Summary KPI metrics for Auditor role */
export interface AuditorSummary {
  assignedAuditsCount: number;
  overdueAuditsCount: number;
  dueSoonAuditsCount: number;
  observationsOpenCount: number;
  highRiskOpenCount: number;
  reportsPendingCount: number;
}

/** Audit item in auditor's assigned list */
export interface AuditorAuditItem {
  auditCode?: string;
  auditType?: string;
  periodCode?: string;
  contractorName?: string;
  score?: number | null;
  auditId: string;
  clientId: string;
  clientName: string;
  branchId: string;
  branchName: string;
  auditName: string;
  dueDate: string; // YYYY-MM-DD
  status: 'PLANNED' | 'ASSIGNED' | 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'SUBMITTED' | 'CORRECTION_PENDING' | 'REVERIFICATION_PENDING' | 'CLOSED' | 'CANCELLED';
  progressPct: number;
}

/** Observation pending closure */
export interface AuditorObservationPending {
  observationId: string;
  auditId?: string;
  clientId: string;
  clientName: string;
  branchId: string;
  branchName: string;
  title: string;
  risk: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  ageingDays: number;
  ownerRole: string;
  ownerName?: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
}

/** Evidence/Document pending submission */
export interface AuditorEvidencePending {
  id: string;
  auditId: string;
  clientId: string;
  clientName: string;
  branchId: string;
  branchName: string;
  evidenceName: string;
  requestedOn: string; // YYYY-MM-DD
  pendingDays: number;
  status: 'AWAITING_CLIENT' | 'AWAITING_CRM' | 'RECEIVED' | 'NOT_REQUIRED';
}

/** Audit report pending submission */
export interface AuditorReportPending {
  auditCode?: string;
  auditType?: string;
  periodCode?: string;
  contractorName?: string;
  score?: number | null;
  auditId: string;
  reportId: string;
  clientId: string;
  clientName: string;
  branchId?: string;
  branchName?: string;
  auditName: string;
  dueDate: string; // YYYY-MM-DD
  status: AuditorAuditItem['status'];
  /** Latest report's status (DRAFT, SUBMITTED, APPROVED, PUBLISHED), if any. */
  reportStatus?: string | null;
  reportHeld?: boolean;
}

/** Activity timeline item */
export interface AuditorActivityItem {
  id: string;
  activityType: 'AUDIT_STARTED' | 'OBSERVATION_ADDED' | 'EVIDENCE_RECEIVED' | 'REPORT_SUBMITTED' | 'OTHER';
  description: string;
  timestamp: string; // ISO date string
  clientName?: string;
  auditName?: string;
}

/** One open audit on the auditor's work list, with its single next action. */
export interface AuditorWorklistItem {
  auditId: string;
  auditCode: string | null;
  auditType: string | null;
  periodCode: string | null;
  status: string;
  clientId: string;
  clientName: string | null;
  branchName: string | null;
  contractorName: string | null;
  dueDate: string | null;
  /** Negative when overdue; null when the audit has no due date. */
  daysToDue: number | null;
  checklistTotal: number;
  checklistPending: number;
  documentsReviewed: number;
  correctionsToRecheck: number;
  correctionsWithOthers: number;
  oldestRequestDays: number | null;
  waitingOnRoles: string | null;
  reason: 'RECHECK' | 'OVERDUE' | 'DUE_SOON' | 'CONTINUE' | 'START' | 'WAITING';
  action: string;
  detail: string;
  /** Workspace tab to open; null opens the workspace's default. */
  tab: 'corrected' | 'documents' | null;
}

export interface AuditorWorklist {
  needsYou: AuditorWorklistItem[];
  waiting: AuditorWorklistItem[];
  counts: { needsYou: number; waiting: number; overdue: number; submittedThisMonth: number };
}

/** API response wrappers */
export interface AuditorAuditsResponse {
  items: AuditorAuditItem[];
}

export interface AuditorObservationsResponse {
  items: AuditorObservationPending[];
}

export interface AuditorEvidenceResponse {
  items: AuditorEvidencePending[];
}

export interface AuditorReportsResponse {
  items: AuditorReportPending[];
}

export interface AuditorActivityResponse {
  items: AuditorActivityItem[];
}
