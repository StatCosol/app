import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { environment } from '../../../../environments/environment';

export interface LawSource {
  id: string; code: string; label: string; url: string; kind: 'LISTING' | 'DOCUMENT';
  category: string; stateCode: string | null; isActive: boolean; lastCheckedAt: string | null;
  lastStatus: string | null; lastError: string | null; itemCount: number;
}
export interface LawProposalRow {
  id: string; changeType: string; status: string; stateCodes: string[]; acts: string[];
  effectiveDate: string | null; confidence: number; title: string; summary: string | null;
  warnings: string[]; sourceUrl: string; sourceLabel: string; itemTitle: string | null;
  affected: { clients: number; branches: number };
}
export interface WageDiffRow {
  stateCode: string; skillCategory: string; scheduledEmployment: string | null; zone: string | null;
  occupation: string | null; rateType: string; monthlyWage: number; dailyWage: number | null;
  effectiveFrom: string | null; current: { monthlyWage: number; effectiveFrom: string } | null; change: number | null;
}
export interface LawProposalDetail extends LawProposalRow {
  sourceQuote: string | null; sourcePage: number | null; itemSummary: string | null; itemId: string;
  reviewNote: string | null; appliedResult: Record<string, unknown> | null;
  diff: { kind: 'MINIMUM_WAGE'; rows: WageDiffRow[] } | { kind: 'CONTENT_CHANGE_REQUEST'; target: string; description: string };
}
export interface ContentChangeRequest {
  id: string; proposalId: string; target: string; changeType: string; stateCodes: string[];
  effectiveDate: string | null; title: string; description: string; sourceUrl: string | null;
  status: string; resolutionNote: string | null; createdAt: string;
}
export interface LawSummary {
  pending: number; needsReading: number; awaitingAi: number; failed: number;
  openChangeRequests: number; enabled: boolean; aiReady: boolean;
}

@Injectable({ providedIn: 'root' })
export class AdminLawTrackerService {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiBaseUrl}/api/v1/admin/law-tracker`;

  summary() { return this.http.get<LawSummary>(`${this.base}/summary`); }
  sources() { return this.http.get<LawSource[]>(`${this.base}/sources`); }
  createSource(body: { label: string; url: string; kind: string; category: string; stateCode?: string }) {
    return this.http.post<{ id: string }>(`${this.base}/sources`, body);
  }
  updateSource(id: string, body: Partial<{ isActive: boolean; label: string; url: string }>) {
    return this.http.put(`${this.base}/sources/${id}`, body);
  }
  checkSource(id: string) { return this.http.post<Record<string, unknown>>(`${this.base}/sources/${id}/check`, {}); }
  hosts() { return this.http.get<Array<{ host: string; note: string | null }>>(`${this.base}/allowed-hosts`); }
  addHost(host: string, note?: string) { return this.http.post(`${this.base}/allowed-hosts`, { host, ...(note ? { note } : {}) }); }
  removeHost(host: string) { return this.http.delete(`${this.base}/allowed-hosts/${encodeURIComponent(host)}`); }
  triage() { return this.http.post<{ triaged: number; aiOff: boolean }>(`${this.base}/triage`, {}); }
  proposals(status?: string) {
    const params = status ? new HttpParams().set('status', status) : undefined;
    return this.http.get<LawProposalRow[]>(`${this.base}/proposals`, { params });
  }
  proposal(id: string) { return this.http.get<LawProposalDetail>(`${this.base}/proposals/${id}`); }
  approve(id: string, body: Record<string, unknown>) {
    return this.http.post<Record<string, unknown>>(`${this.base}/proposals/${id}/approve`, body);
  }
  reject(id: string, note: string) { return this.http.post(`${this.base}/proposals/${id}/reject`, { note }); }
  changeRequests() { return this.http.get<ContentChangeRequest[]>(`${this.base}/change-requests`); }
  updateChangeRequest(id: string, status: string, resolutionNote?: string) {
    return this.http.patch(`${this.base}/change-requests/${id}`, { status, ...(resolutionNote ? { resolutionNote } : {}) });
  }
}
