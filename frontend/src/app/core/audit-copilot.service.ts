import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export type CopilotVerdict = 'COMPLIED' | 'NON_COMPLIED' | 'NOT_APPLICABLE' | 'NEEDS_EVIDENCE';

export interface CopilotDocumentRef {
  id: string;
  source: string;
  name: string;
}

export interface CopilotChecklistSuggestion {
  source?: 'AI' | 'RULES';
  id: string;
  itemId: string;
  itemLabel: string;
  verdict: CopilotVerdict;
  reason: string;
  documents: CopilotDocumentRef[];
  automatedRemarks: string | null;
}

export interface CopilotChecklistResult {
  auditId: string;
  model: string;
  aiEnabled: boolean;
  /** At least one point fell back to rules during AI scrutiny. */
  aiFailed?: boolean;
  skippedDecided: number;
  suggestions: CopilotChecklistSuggestion[];
}

export interface CopilotObservationDraft {
  id: string;
  itemId: string;
  model: string;
  source: 'REMARK_MASTER' | 'LIBRARY' | 'AI' | 'RULES';
  observationTitle?: string | null;
  observation?: string | null;
  consequences?: string | null;
  clause?: string | null;
  risk: string;
  recommendation?: string | null;
  timelineDays?: number | null;
  reference?: string | null;
  remarkId?: string;
  similarity?: number;
}

export interface CopilotSummaryDraft {
  id: string;
  model: string;
  source: 'AI' | 'RULES';
  text: string;
}

export interface CopilotDecision {
  decision: 'ACCEPT' | 'REJECT';
  status?: CopilotVerdict;
  remarks?: string;
  automationReviewed?: boolean;
  text?: string;
  risk?: string;
  clause?: string;
  recommendation?: string;
}

export interface CopilotTally {
  accepted: number;
  edited: number;
  rejected: number;
  pending: number;
  decided: number;
  acceptanceRate: number | null;
  acceptedUnchangedRate: number | null;
}

export interface CopilotStats {
  days: number;
  overall: CopilotTally;
  byKind: (CopilotTally & { kind: string })[];
  byModel: (CopilotTally & { model: string })[];
}

/** Auditor AI co-pilot. Suggestions only; answers are saved on acceptance. */
@Injectable({ providedIn: 'root' })
export class AuditCopilotService {
  private readonly base = '/api/v1/auditor/audits';
  constructor(private readonly http: HttpClient) {}

  suggestChecklist(auditId: string, input: {mode?: 'ONLINE'|'OFFLINE';brief?:string} = {}): Observable<CopilotChecklistResult> {
    return this.http.post<CopilotChecklistResult>(`${this.base}/${auditId}/copilot/checklist`, input);
  }

  draftObservation(auditId: string, itemId: string): Observable<CopilotObservationDraft> {
    return this.http.post<CopilotObservationDraft>(`${this.base}/${auditId}/copilot/items/${itemId}/observation`, {});
  }

  draftSummary(auditId: string): Observable<CopilotSummaryDraft> {
    return this.http.post<CopilotSummaryDraft>(`${this.base}/${auditId}/copilot/summary`, {});
  }

  decide(auditId: string, suggestionId: string, body: CopilotDecision): Observable<{ id: string; outcome: string; applied: boolean }> {
    return this.http.post<{ id: string; outcome: string; applied: boolean }>(
      `${this.base}/${auditId}/copilot/suggestions/${suggestionId}/decision`,
      body,
    );
  }

  decideMany(auditId: string, items: (CopilotDecision & { suggestionId: string })[]): Observable<{
    decided: number;
    failed: number;
    results: { suggestionId: string; ok: boolean; error?: string }[];
  }> {
    return this.http.post<any>(`${this.base}/${auditId}/copilot/suggestions/decisions`, { items });
  }

  stats(days = 90): Observable<CopilotStats> {
    return this.http.get<CopilotStats>('/api/v1/ai/audit-copilot/stats', { params: { days: String(days) } });
  }
}
