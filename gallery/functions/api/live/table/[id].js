// WebSocket to one game table.
import { errorResponse } from '../../../_shared/auth.js';
import { connect } from '../../../_shared/live.js';

export function onRequestGet({ request, env, params }) {
  if (!/^[a-z0-9]{10}$/.test(params.id ?? '')) return errorResponse(404, 'not_found');
  return connect(request, env, 'TABLE', params.id);
}
