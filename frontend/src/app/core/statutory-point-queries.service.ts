import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface PointAnswer {
  item_id?: string;
  answer: string;
  status: 'COMPLIED' | 'NON_COMPLIED' | 'NOT_APPLICABLE';
  remarks: string;
}

export interface PointQuery {
  id: string;
  itemId: string;
  question: string;
  status: 'OPEN' | 'ANSWERED' | 'RESOLVED';
  raisedAt: string;
  raisedByName: string | null;
  reply: string | null;
  repliedAt: string | null;
  repliedByName: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  before: { status: string | null; answer: string | null; remarks: string | null };
  changed: boolean;
  after: PointAnswer | null;
  item?: { serial: number; category: string; statute: string; description: string; answerOptions: string[] | null } | null;
  current?: PointAnswer | null;
}

/** CRM queries on single points of a submitted statutory checklist. */
@Injectable({ providedIn: 'root' })
export class StatutoryPointQueriesService {
  private readonly crm = `${environment.apiBaseUrl}/api/v1/crm/statutory-audit-entry`;
  private readonly auditor = `${environment.apiBaseUrl}/api/v1/auditor/statutory-entry-queries`;

  constructor(private http: HttpClient) {}

  crmRead(auditId: string): Observable<any> {
    return this.http.get(`${this.crm}/${auditId}`);
  }
  /** The auditor's spoken note on one point, as an audio file. */
  crmVoiceNote(auditId: string, itemId: string): Observable<Blob> {
    return this.http.get(`${this.crm}/${auditId}/points/${encodeURIComponent(itemId)}/voice-note`, { responseType: 'blob' });
  }
  raise(auditId: string, itemId: string, question: string): Observable<any> {
    return this.http.post(`${this.crm}/${auditId}/points/${encodeURIComponent(itemId)}/queries`, { question });
  }
  resolve(auditId: string, queryId: string, note: string): Observable<any> {
    return this.http.post(`${this.crm}/${auditId}/queries/${queryId}/resolve`, { note });
  }
  auditorRead(auditId: string): Observable<{ audit: any; mode: string | null; queries: PointQuery[] }> {
    return this.http.get<any>(`${this.auditor}/${auditId}`);
  }
  reply(auditId: string, queryId: string, reply: string, change: PointAnswer | null): Observable<any> {
    return this.http.post(`${this.auditor}/${auditId}/${queryId}/reply`, { reply, change });
  }
}

export const POINT_STATUS_LABELS: Record<string, string> = {
  COMPLIED: 'Complied',
  NON_COMPLIED: 'Non-complied',
  NOT_APPLICABLE: 'Not applicable',
};
