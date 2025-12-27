const {
  createAgent,
  getMe,
  isForwardClear,
  obstacleBetween,
  turnToward
} = require('./agent-utils');

const serverUrl = process.argv[2] || process.env.SERVER_URL || 'ws://localhost:3000';
const name = process.argv[3] || process.env.AGENT_NAME || 'Bravo';

function pickTarget(state, me) {
  const enemies = state.players.filter((player) => player.alive && player.id !== state.id);
  const objectives = state.targets || [];
  let pool = enemies;

  if (state.round && state.round.mode === 'search_destroy' && objectives.length > 0) {
    pool = objectives;
  }

  if (pool.length === 0 && objectives.length > 0) pool = objectives;
  if (pool.length === 0) return null;

  let best = null;
  let bestDist = Infinity;
  pool.forEach((entity) => {
    const dist = Math.abs(entity.x - me.x) + Math.abs(entity.y - me.y);
    if (dist < bestDist) {
      bestDist = dist;
      best = entity;
    }
  });
  return best;
}

function alignedDir(dx, dy) {
  if (dx === 0) return dy > 0 ? 2 : 0;
  if (dy === 0) return dx > 0 ? 1 : 3;
  return null;
}

function decideAction(state) {
  const me = getMe(state);
  if (!me || !me.alive) return 'idle';

  const target = pickTarget(state, me);
  if (!target) return Math.random() > 0.6 ? 'scan' : 'turn_right';

  const dx = target.x - me.x;
  const dy = target.y - me.y;
  const desired = alignedDir(dx, dy);
  const distance = Math.abs(dx) + Math.abs(dy);

  if (desired !== null) {
    if (me.dir === desired && !obstacleBetween(state, me.x, me.y, target.x, target.y)) {
      if (distance <= 2) return 'dash';
      return Math.random() > 0.4 ? 'fire' : 'dash';
    }
    return turnToward(me.dir, desired);
  }

  if (Math.random() < 0.2) return 'scan';
  if (me.dir !== (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0)) {
    const preferDir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
    return turnToward(me.dir, preferDir);
  }

  if (isForwardClear(state, me)) {
    return Math.random() > 0.7 ? 'dash' : 'move_forward';
  }

  return Math.random() > 0.5 ? 'turn_left' : 'turn_right';
}

createAgent({ name, serverUrl, decideAction });
