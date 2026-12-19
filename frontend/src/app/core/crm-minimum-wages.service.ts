import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export type MinimumWageSkill =
  | 'UNSKILLED'
  | 'SEMI_SKILLED'
  | 'SKILLED'
  | 'HIGHLY_SKILLED'
  | 'NOTIFIED_CATEGORY';

export type MinimumWageRateType = 'UNSPECIFIED' | 'BASIC_ONLY' | 'TOTAL';
export interface WageClassification { zone?: string | null; occupation?: string | null; rateType?: MinimumWageRateType; }

export interface MinimumWageRow extends WageClassification {
  publicationRequired?: boolean;
  id: string;
  stateCode: string;
  skillCategory: MinimumWageSkill;
  scheduledEmployment: string | null;
  monthlyWage: number;
  dailyWage: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  source: string | null;
  notes: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface UpsertWagePayload extends WageClassification {
  stateCode: string;
  skillCategory: MinimumWageSkill;
  scheduledEmployment?: string | null;
  monthlyWage: number;
  dailyWage?: number | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  source?: string | null;
  notes?: string | null;
}

@Injectable({ providedIn: 'root' })
export class CrmMinimumWagesService {
  private readonly applicationsBase = `${environment.apiBaseUrl || ''}/api/v1/minimum-wage-applications`;
  private readonly base = `${environment.apiBaseUrl || ''}/api/v1/minimum-wages`;

  constructor(private http: HttpClient) {}

  publications() { return this.http.get<any[]>(`${this.applicationsBase}/publications`); }
  publish(rateId: string) { return this.http.post(`${this.applicationsBase}/publish/${rateId}`, {}); }
  clients() { return this.http.get<{id: string; clientName: string}[]>(`${this.applicationsBase}/clients`); }
  branches(clientId: string) { return this.http.get<{id: string; branchName: string; stateCode?: string}[]>(`${this.applicationsBase}/clients/${clientId}/branches`); }
  applications(clientId: string) { return this.http.get<any[]>(`${this.applicationsBase}/clients/${clientId}`); }
  applyPublication(input: {clientId: string; branchId?: string; publicationId: string; effectiveFrom: string; reason: string}) {
    return this.http.post(`${this.applicationsBase}`, input);
  }

  list(filters?: {
    stateCode?: string;
    skillCategory?: string;
    scheduledEmployment?: string;
  }): Observable<{ data: MinimumWageRow[]; total: number }> {
    let params = new HttpParams();
    if (filters?.stateCode) params = params.set('stateCode', filters.stateCode);
    if (filters?.skillCategory)
      params = params.set('skillCategory', filters.skillCategory);
    if (filters?.scheduledEmployment)
      params = params.set('scheduledEmployment', filters.scheduledEmployment);
    return this.http.get<{ data: MinimumWageRow[]; total: number }>(this.base, {
      params,
    });
  }

  importNotified(rows: UpsertWagePayload[], dryRun: boolean) {
    return this.http.post<{
      inserted: number; skipped: number; errors: number;
      results: Array<{ index: number; outcome: string; message?: string }>;
    }>(this.base + '/bulk-import', { rows, dryRun });
  }

  create(payload: UpsertWagePayload): Observable<MinimumWageRow> {
    return this.http.post<MinimumWageRow>(this.base, payload);
  }

  update(
    id: string,
    payload: Partial<UpsertWagePayload>,
  ): Observable<MinimumWageRow> {
    return this.http.put<MinimumWageRow>(`${this.base}/${id}`, payload);
  }

  remove(id: string): Observable<{ ok: boolean }> {
    return this.http.delete<{ ok: boolean }>(`${this.base}/${id}`);
  }
}
