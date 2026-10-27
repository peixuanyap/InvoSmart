import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiResponse } from './invoice.service';

/** A document another business issued to this company (MyInvois "Received"). */
export interface ReceivedDocument {
  id: number;
  uuid: string;
  long_id: string | null;
  internal_id: string | null;
  type_name: string | null;
  supplier_name: string | null;
  supplier_tin: string | null;
  total: number | null;
  issued_at: string | null;
  validated_at: string | null;
  status: string;
  reject_requested_at: string | null;
  reject_reason: string | null;
  reject_closes_at: string | null;
  can_reject: boolean;
}

@Injectable({ providedIn: 'root' })
export class ReceivedDocumentsService {
  private http = inject(HttpClient);
  private readonly api = 'http://localhost:5001/api/received-documents';

  list(refresh = false): Observable<ApiResponse<{ documents: ReceivedDocument[]; lhdnConfigured: boolean }>> {
    return this.http.get<ApiResponse<{ documents: ReceivedDocument[]; lhdnConfigured: boolean }>>(this.api, {
      params: refresh ? new HttpParams().set('refresh', 'true') : undefined,
    });
  }

  reject(uuid: string, reason: string): Observable<ApiResponse<ReceivedDocument>> {
    return this.http.post<ApiResponse<ReceivedDocument>>(`${this.api}/${encodeURIComponent(uuid)}/reject`, { reason });
  }
}
