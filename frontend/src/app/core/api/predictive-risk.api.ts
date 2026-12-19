import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

export type PredictiveBand = 'LOW' | 'MEDIUM' | 'HIGH';

export interface PredictiveAction {
  key: string;
  text: string;
  dueDate: string;
  priority: string;
  taskId: string | null;
}

export interface AtRiskItem {
  id: string;
  subjectType: 'BRANCH' | 'CONTRACTOR';
  clientId: string;
  clientName: string | null;
  branchId: string;
  branchName: string | null;
  contractorUserId: string | null;
  contractorName: string | null;
  asOfDate: string;
  targetMonth: string;
  score: number;
  probability: number;
  band: PredictiveBand;
  calibrated: boolean;
  limitedHistory: boolean;
  reasons: { key: string; points: number; text: string }[];
  actions: PredictiveAction[];
  summary: string;
}

export interface AtRiskResponse {
  asOfDate: string | null;
  targetMonth: string | null;
  items: AtRiskItem[];
}

@Injectable({ providedIn: 'root' })
export class PredictiveRiskApi {
  private readonly base = `${environment.apiBaseUrl}/api/v1/predictive-risk`;

  constructor(private http: HttpClient) {}

  atRisk(opts: { clientId?: string | null; limit?: number } = {}): Observable<AtRiskResponse> {
    let params = new HttpParams();
    if (opts.clientId) params = params.set('clientId', opts.clientId);
    if (opts.limit) params = params.set('limit', String(opts.limit));
    return this.http.get<AtRiskResponse>(`${this.base}/at-risk`, { params });
  }

  createTask(predictionId: string, actionKey: string): Observable<{ created: boolean; taskId: string }> {
    return this.http.post<{ created: boolean; taskId: string }>(
      `${this.base}/predictions/${predictionId}/tasks`,
      { actionKey },
    );
  }
}
