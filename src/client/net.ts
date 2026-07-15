/**
 * The client's only window onto the game: the /api endpoints. Nothing here is
 * trusted state — every response is re-fetched, never patched locally, so the
 * client can neither forge nor drift from what the server holds.
 */

import type {
  ActionRequest,
  ActionResponse,
  RedactedState,
  ReportRequest,
  ReportResponse,
  SpectateResponse,
} from '../shared/api';
import type { Room } from '../shared/types';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const payload = (await response.json()) as T & { status?: string; message?: string };
  if (!response.ok) {
    throw new Error(payload?.message ?? `the manor did not answer (${response.status})`);
  }
  return payload;
}

export const fetchState = (): Promise<RedactedState> => call<RedactedState>('/api/state');

export const join = async (): Promise<RedactedState> => {
  const { state } = await call<{ state: RedactedState }>('/api/join', { method: 'POST' });
  return state;
};

export const act = (request: ActionRequest): Promise<ActionResponse> =>
  call<ActionResponse>('/api/action', { method: 'POST', body: JSON.stringify(request) });

export const report = (claimedRoom: Room, message: string): Promise<ReportResponse> =>
  call<ReportResponse>('/api/report', {
    method: 'POST',
    body: JSON.stringify({ claimedRoom, message } satisfies ReportRequest),
  });

export const vote = (targetId: string): Promise<RedactedState> =>
  call<RedactedState>('/api/vote', { method: 'POST', body: JSON.stringify({ targetId }) });

export const spectate = (): Promise<SpectateResponse> => call<SpectateResponse>('/api/spectate');
