// WebSocket to the shared Hub: chat, coins, lobby and leaderboard.
import { connect } from '../../_shared/live.js';

export function onRequestGet({ request, env }) {
  return connect(request, env, 'HUB', 'hub');
}
