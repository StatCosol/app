import { loadAllPages } from '../shared/utils/load-all-pages';
import { map, expand, reduce } from 'rxjs/operators';
import { Injectable } from '@angular/core';
import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { SKIP_ERROR_TOAST } from './interceptors/error.interceptor';
import { Observable, EMPTY } from 'rxjs';
import { environment } from '../../environments/environment';

export type AuditorReportVersion = 'INTERNAL' | 'CLIENT';
export type AuditorReportStage = 'DRAFT' | 'FINAL';

export interface AuditorReportDraft {
  reportId: string | null;
  auditId: string;
  stage: AuditorReportStage;
  status?: string;
  held?: boolean;
  holdRemarks?: string | null;
  returnFeedback?: Array<{ reason: string; returnedAt: string; returnedBy: string | null }>;
  version: AuditorReportVersion;
  executiveSummary: string;
  scope: string;
  methodology: string;
  findings: string;
  recommendations: string;
  selectedObservationIds: string[];
  updatedAt: string | null;
  finalizedAt: string | null;
}

@Injectable({ providedIn: 'root' })
export class AuditsService {
  private baseUrl = environment.apiBaseUrl;
  private crmBase = `${this.baseUrl}/api/v1/crm/audits`;
  private auditorBase = `${this.baseUrl}/api/v1/auditor/audits`;
  private contractorBase = `${this.baseUrl}/api/v1/contractor/audits`;

  constructor(private http: HttpClient) {}

  auditorEntryOptions(): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/auditor/audit-entry/options`);
  }

  auditorStartEntry(payload: { clientId: string; branchId: string; auditType: string; periodCode: string; contractorUserId?: string }): Observable<any> {
    return this.http.post(`${this.baseUrl}/api/v1/auditor/audit-entry`, payload);
  }

  // CRM: create/schedule an audit
  crmClientAssignment(payload: any, preview = false): Observable<any> {
    return this.http.post(`${this.crmBase}/client-assignment${preview ? '/preview' : ''}`, payload, {
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }

  crmCreateAudit(payload: any): Observable<any> {
    // The schedule form retains the draft and displays the error inline.
    return this.http.post(this.crmBase, payload, {
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }

  // CRM: list audits for assigned clients
  crmAllAudits(recordScope: 'ACTUAL' | 'TEST' = 'ACTUAL'): Observable<any> {
    return loadAllPages<any>(page => this.crmListAudits({ page, pageSize: 250, recordScope })).pipe(map(data => ({ data })));
  }

  auditorClientOptions(): Observable<any[]> {
    return this.http.get<any[]>(`${this.baseUrl}/api/v1/auditor/options/clients`);
  }

  crmListAudits(params?: any): Observable<any> {
    let p = new HttpParams();
    Object.keys(params || {}).forEach((k) => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
        p = p.set(k, String(params[k]));
      }
    });
    return this.http.get(this.crmBase, { params: p });
  }

  // CRM: get single audit
  crmGetAudit(id: string): Observable<any> {
    return this.http.get(`${this.crmBase}/${id}`);
  }

  // CRM: update audit status
  crmUpdateStatus(id: string, status: string, notes?: string): Observable<any> {
    return this.http.patch(`${this.crmBase}/${id}/status`, { status, notes });
  }

  crmDeleteSchedule(id: string, reason: string): Observable<any> {
    return this.http.post(`${this.crmBase}/${id}/delete-request`, { reason });
  }

  crmAuditActionRequests(id: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.crmBase}/${id}/action-requests`);
  }

  ccoAuditActionRequests(): Observable<any[]> {
    return this.http.get<any[]>(`${this.baseUrl}/api/v1/cco/audit-action-approvals`);
  }

  ccoReviewAuditAction(id: string, decision: 'APPROVE'|'REJECT', note: string): Observable<any> {
    return this.http.post(`${this.baseUrl}/api/v1/cco/audit-action-approvals/${id}/review`, {decision,note});
  }

  ccoReportQaQueue(): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/cco/report-qa`);
  }

  ccoReportQaDetail(reportId: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/cco/report-qa/${reportId}`);
  }

  ccoReportQaPreview(reportId: string): Observable<Blob> {
    return this.http.get(`${this.baseUrl}/api/v1/cco/report-qa/${reportId}/preview`, { responseType: 'blob' });
  }

  ccoReviewReport(reportId: string, review: Record<string, unknown>): Observable<any> {
    return this.http.post(`${this.baseUrl}/api/v1/cco/report-qa/${reportId}`, review);
  }

  // CRM: assign auditor / due date / notes update
  crmAssignAuditor(
    id: string,
    payload: { assignedAuditorId?: string; dueDate?: string | null; notes?: string | null },
  ): Observable<any> {
    // The schedule form shows its own message; the global toast would stack a second one.
    return this.http.post(`${this.crmBase}/${id}/assign-auditor`, payload, {
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }

  // CRM: readiness checklist for audit cockpit
  crmGetReadiness(id: string): Observable<any> {
    return this.http.get(`${this.crmBase}/${id}/readiness`);
  }

  // CRM: report stage/status snapshot
  crmGetReportStatus(id: string): Observable<any> {
    return this.http.get(`${this.crmBase}/${id}/report-status`);
  }

  /** `seenUpdatedAt` is the report-status updatedAt the CRM was shown; the server refuses a report changed since. */
  crmApproveReport(id: string, remarks?: string, seenUpdatedAt?: string | null): Observable<any> {
    return this.http.post(`${this.crmBase}/${id}/report/approve`, {
      remarks: remarks || null, seenUpdatedAt,
    });
  }

  crmPublishReport(id: string, remarks?: string, seenUpdatedAt?: string | null): Observable<any> {
    return this.http.post(`${this.crmBase}/${id}/report/publish`, {
      remarks: remarks || null, seenUpdatedAt,
    });
  }

  crmSendBackReport(id: string, remarks: string, seenUpdatedAt?: string | null): Observable<any> {
    return this.http.post(`${this.crmBase}/${id}/report/send-back`, {
      remarks, seenUpdatedAt,
    });
  }

  crmHoldReport(id: string, remarks?: string): Observable<any> {
    return this.http.post(`${this.crmBase}/${id}/report/hold`, {
      remarks: remarks || null,
    });
  }

  crmReleaseReportHold(id: string): Observable<any> {
    return this.http.post(`${this.crmBase}/${id}/report/release-hold`, {});
  }

  // Auditor: list assigned audits with optional filters
  auditorListAllAudits(recordScope: 'ACTUAL' | 'TEST' = 'ACTUAL', filters: { clientId?: string } = {}): Observable<any[]> {
    return this.auditorListAudits({ ...filters, page: 1, pageSize: 250, recordScope }).pipe(
      expand((res: any) => !Array.isArray(res) && res.page * res.pageSize < res.total
        ? this.auditorListAudits({ ...filters, page: res.page + 1, pageSize: 250, recordScope }) : EMPTY),
      reduce((rows: any[], res: any) => rows.concat(Array.isArray(res) ? res : res?.data || res?.items || []), []),
    );
  }

  auditorListAudits(params: any): Observable<any> {
    let p = new HttpParams();
    Object.keys(params || {}).forEach((k) => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
        p = p.set(k, String(params[k]));
      }
    });
    return this.http.get(this.auditorBase, { params: p });
  }

  // Contractor: list audits assigned to the logged-in contractor
  contractorListAudits(params: any): Observable<any> {
    let p = new HttpParams();
    Object.keys(params || {}).forEach((k) => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
        p = p.set(k, String(params[k]));
      }
    });
    return this.http.get(this.contractorBase, { params: p });
  }

  // Auditor: get single audit detail
  auditorGetAudit(id: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${id}`);
  }

  // Auditor: update audit status
  auditorUpdateStatus(id: string, status: string, notes?: string): Observable<any> {
    return this.http.patch(`${this.auditorBase}/${id}/status`, { status, notes });
  }

  // Auditor: calculate score
  auditorCalculateScore(id: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${id}/score`, {});
  }

  // Auditor: list contractors for a given client
  auditorListContractors(clientId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/contractors`, { params: { clientId } });
  }

  // Auditor: list documents for an audit
  auditorListAuditDocuments(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/documents`);
  }

  // Auditor: review a document (COMPLIED / NON_COMPLIED)
  auditorReviewDocument(auditId: string, docId: string, decision: string, remarks?: string, sourceTable?: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/documents/${docId}/review`, { decision, remarks, sourceTable });
  }

  auditorReverseDocumentApproval(auditId: string, docId: string, sourceTable: string, reviewId: string, reason: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/documents/${docId}/reverse-approval`, { sourceTable, reviewId, reason });
  }

  // Auditor: submit audit (complete + score)
  auditorSubmitAudit(auditId: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/submit`, {});
  }

  // Auditor: reopen completed audit for re-audit
  auditorReopenAudit(auditId: string, reason: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/reopen`, { reason });
  }

  // ── Checklist ──
  auditorGetChecklist(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/checklist`);
  }

  auditorAddChecklistItem(auditId: string, body: { itemLabel: string; docType?: string; isRequired?: boolean }): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/checklist`, body);
  }

  auditorGenerateChecklist(auditId: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/checklist/generate`, {});
  }

  auditorUpdateChecklistItem(auditId: string, itemId: string, body: any): Observable<any> {
    return this.http.patch(`${this.auditorBase}/${auditId}/checklist/${itemId}`, body);
  }

  auditorDeleteChecklistItem(auditId: string, itemId: string): Observable<any> {
    return this.http.delete(`${this.auditorBase}/${auditId}/checklist/${itemId}`);
  }

  // Auditor: report draft state for builder/cockpit
  auditorGetReport(id: string): Observable<AuditorReportDraft> {
    return this.http.get<AuditorReportDraft>(`${this.auditorBase}/${id}/report`);
  }

  // Auditor: save draft content
  auditorSaveReport(
    id: string,
    payload: {
      version: AuditorReportVersion;
      executiveSummary: string;
      scope: string;
      methodology: string;
      findings: string;
      recommendations: string;
      selectedObservationIds: string[];
    },
  ): Observable<AuditorReportDraft> {
    return this.http.put<AuditorReportDraft>(`${this.auditorBase}/${id}/report`, payload);
  }

  // Auditor: finalize draft (locks content)
  auditorFinalizeReport(id: string): Observable<AuditorReportDraft> {
    return this.http.post<AuditorReportDraft>(`${this.auditorBase}/${id}/report/finalize`, {});
  }

  // Auditor: reopen finalized report back to draft
  auditorReopenReport(id: string): Observable<AuditorReportDraft> {
    return this.http.post<AuditorReportDraft>(`${this.auditorBase}/${id}/report/reopen`, {});
  }

  // Auditor: export finalized report pdf
  auditorExportReportPdf(id: string): Observable<Blob> {
    return this.http.get(`${this.auditorBase}/${id}/report/export`, {
      responseType: 'blob',
    });
  }

  // ── AuditXpert: Dashboard ──────────────────────────────────────
  auditorDashboardSummary(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.auditorBase}/dashboard/summary`, { params });
  }

  auditorUpcomingAudits(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.auditorBase}/dashboard/upcoming`, { params });
  }

  auditorRecentSubmitted(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.auditorBase}/dashboard/recent-submitted`, { params });
  }

  // ── AuditXpert: Audit Detail / Workspace ───────────────────────
  /** Statutory checklist of one audit: scope, points and saved answers. */
  auditorGetStatutoryEntry(auditId: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/auditor/statutory-audit-entry/${auditId}`);
  }

  auditorGetAuditInfo(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/info`);
  }

  auditorSubmitAuditWithRemark(auditId: string, finalRemark?: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/submit`, { finalRemark });
  }

  auditorForceCompleteAudit(auditId: string, finalRemark?: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/force-complete`, { finalRemark });
  }

  auditorGetUploadLock(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/upload-lock`);
  }

  auditorSetUploadLock(auditId: string, lockFrom: string | null, lockUntil: string | null): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/upload-lock`, { lockFrom, lockUntil });
  }

  contractorGetUploadLock(auditId: string): Observable<any> {
    return this.http.get(`${this.contractorBase}/${auditId}/upload-lock`);
  }

  auditorGetNonCompliances(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/non-compliances`);
  }

  /** Phase 5 — NC overview (counts + recurring) for an audit. */
  auditorGetNcOverview(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/nc-overview`);
  }

  /** Phase 5 — Repeat-NC analytics across all audits for a client. */
  auditorRepeatNcAnalytics(clientId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/analytics/repeat-ncs/${clientId}`);
  }

  /** Phase 5 — Overdue NCs across the calling auditor's audits. */
  auditorListOverdueNcs(): Observable<any> {
    return this.http.get(`${this.auditorBase}/non-compliances/overdue`);
  }

  auditorGetSubmissionHistory(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/submission-history`);
  }

  auditorGetDocumentReviews(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/${auditId}/document-reviews`);
  }

  // ── AuditXpert: Reverification ─────────────────────────────────
  auditorReverificationList(): Observable<any> {
    return this.http.get(`${this.auditorBase}/reverification/list`);
  }

  auditorReviewCorrectedDoc(ncId: string, decision: string, remark?: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/non-compliances/${ncId}/review`, { decision, remark });
  }

  // ── Contractor / Branch NC ─────────────────────────────────────
  contractorListNonCompliances(): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/contractor/audit-non-compliances`);
  }

  contractorListNcsForAudit(auditId: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/contractor/audit-non-compliances/audit/${auditId}`);
  }

  contractorUploadCorrectedFile(ncId: string, file: File): Observable<any> {
    const fd = new FormData();
    fd.append('file', file);
    return this.http.post(`${this.baseUrl}/api/v1/contractor/audit-non-compliances/${ncId}/upload`, fd);
  }

  branchListNonCompliances(): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/branch/audit-non-compliances`);
  }

  branchListNcsForAudit(auditId: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/api/v1/branch/audit-non-compliances/audit/${auditId}`);
  }

  branchUploadCorrectedFile(ncId: string, file: File): Observable<any> {
    const fd = new FormData();
    fd.append('file', file);
    return this.http.post(`${this.baseUrl}/api/v1/branch/audit-non-compliances/${ncId}/upload`, fd);
  }

  // ── Phase 3/4: Auditor preliminary publish + report ─────────────
  auditorPreliminaryPublish(auditId: string, body: { windowDays?: number; remark?: string } = {}): Observable<any> {
    return this.http.post(`${this.auditorBase}/${auditId}/preliminary-publish`, body);
  }

  auditorPreliminaryReportUrl(auditId: string): string {
    return `${this.auditorBase}/${auditId}/preliminary-report.pdf`;
  }

  // ── Schedule Automation ────────────────────────────────────────
  private scheduleBase = `${this.baseUrl}/api/v1/audit-schedules`;

  createManualSchedule(payload: {
    clientId: string;
    auditType: string;
    auditorId: string;
    scheduleDate: string;
    dueDate?: string;
    branchId?: string;
    contractorId?: string;
    remarks?: string;
  }): Observable<any> {
    return this.http.post(`${this.scheduleBase}/manual`, payload);
  }

  getAuditorSchedules(params: {
    auditorId: string;
    status?: string;
    clientId?: string;
    auditType?: string;
  }): Observable<any> {
    let p = new HttpParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) p = p.set(k, v);
    });
    return this.http.get(`${this.scheduleBase}/auditor`, { params: p });
  }

  openAuditWorkspaceFromSchedule(scheduleId: string): Observable<any> {
    return this.http.post(`${this.auditorBase}/open-workspace`, { scheduleId });
  }

  // ── Visibility Layer: Reports ──────────────────────────────────
  auditorGetLatestReport(auditId: string): Observable<any> {
    return this.http.get(`${this.auditorBase}/reports/${auditId}/latest`);
  }

  auditorGetReportHistory(auditId: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.auditorBase}/reports/${auditId}/history`);
  }

  // ── Visibility Layer: CRM Summaries ────────────────────────────
  crmGetAuditSummaries(): Observable<any[]> {
    return this.http.get<any[]>(`${this.crmBase}/summaries`);
  }

  crmGetLatestReport(auditId: string): Observable<any> {
    return this.http.get(`${this.crmBase}/${auditId}/latest-report`);
  }

  crmGetReportHistory(auditId: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.crmBase}/${auditId}/report-history`);
  }

  // ── Visibility Layer: Client Summaries ─────────────────────────
  private clientBase = `${this.baseUrl}/api/v1/client/audits`;

  clientGetAuditSummaries(): Observable<any[]> {
    return this.http.get<any[]>(`${this.clientBase}/summaries`);
  }

  clientGetLatestReport(auditId: string): Observable<any> {
    return this.http.get(`${this.clientBase}/${auditId}/latest-report`);
  }


  // Auditor: review a document (COMPLIED / NON_COMPLIED)
  auditorReconcileDocument(auditId: string, docId: string): Observable<any> {
    return this.http.post(
      this.auditorBase + '/' + auditId + '/documents/' + docId + '/reconcile',
      {},
    );
  }
}
