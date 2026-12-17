import { Injectable } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { SKIP_ERROR_TOAST } from './interceptors/error.interceptor';

const API = `${environment.apiBaseUrl}/api/v1`;

export interface AuditorDocRow {
  id: number;
  fileName: string;
  filePath: string;
  fileType: string | null;
  fileSize: number | null;
  uploadedByUserId: string;
  createdAt: string;
  task?: any;
}

export interface ReuploadRequest {
  id: string;
  documentId: number;
  documentType: string;
  targetRole: string;
  requestedByRole: string;
  reason: string;
  remarksVisible: string;
  status: string;
  deadlineDate?: string;
  createdAt: string;
  updatedAt: string;
}

@Injectable({
  providedIn: 'root',
})
export class AuditorAuditService {
  constructor(private http: HttpClient) {}

  /** The caller reports a failure: an auditor can hold an audit of a client without being assigned to that client. */
  listDocs(filters: any = {}): Observable<{ data: AuditorDocRow[] }> {
    return this.http.get<{ data: AuditorDocRow[] }>(`${API}/auditor/compliance/docs`, {
      params: filters,
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }

  createReuploadRequests(
    taskId: string | number,
    items: Array<{ docId: string | number; remarks: string }>,
  ): Observable<any> {
    return this.http.post(`${API}/auditor/compliance/reupload-requests`, {
      taskId: String(taskId),
      items: items.map((item) => ({
        docId: String(item.docId),
        remarks: item.remarks,
      })),
    });
  }

  listReuploadRequests(filters: any = {}): Observable<{ data: ReuploadRequest[] }> {
    return this.http.get<{ data: ReuploadRequest[] }>(`${API}/auditor/compliance/reupload-requests`, { params: filters });
  }

  approveReuploadRequest(id: string, remarks?: string): Observable<any> {
    return this.http.post(`${API}/auditor/compliance/reupload-requests/${id}/approve`, { remarks });
  }

  rejectReuploadRequest(id: string, remarks: string): Observable<any> {
    return this.http.post(`${API}/auditor/compliance/reupload-requests/${id}/reject`, { remarks });
  }
}
