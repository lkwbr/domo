const WebSocket = require('ws');

const DIRS = [
  { dx: 0, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 }
];

function keyForCell(x, y) {
  return `${x},${y}`;
}

function inBounds(state, x, y) {
  return x >= 0 && y >= 0 && x < state.config.width && y < state.config.height;
}

function updateObstacleSet(state) {
  state.obstacleSet = new Set();
  if (!state.level) return;
  state.level.obstacles.forEach((obs) => state.obstacleSet.add(keyForCell(obs.x, obs.y)));
}

function isCellFree(state, x, y, ignoreId) {
  if (!inBounds(state, x, y)) return false;
  if (state.obstacleSet.has(keyForCell(x, y))) return false;
  return !state.players.some((player) => player.alive && player.id !== ignoreId && player.x === x && player.y === y);
}

function isForwardClear(state, me) {
  const dir = DIRS[me.dir] || DIRS[0];
  const nx = me.x + dir.dx;
  const ny = me.y + dir.dy;
  return isCellFree(state, nx, ny, me.id);
}

function obstacleBetween(state, x1, y1, x2, y2) {
  if (x1 === x2) {
    const step = y2 > y1 ? 1 : -1;
    for (let y = y1 + step; y !== y2; y += step) {
      if (state.obstacleSet.has(keyForCell(x1, y))) return true;
    }
  }
  if (y1 === y2) {
    const step = x2 > x1 ? 1 : -1;
    for (let x = x1 + step; x !== x2; x += step) {
      if (state.obstacleSet.has(keyForCell(x, y1))) return true;
    }
  }
  return false;
}

function turnToward(current, target) {
  const diff = (target - current + 4) % 4;
  if (diff === 1) return 'turn_right';
  if (diff === 3) return 'turn_left';
  if (diff === 2) return Math.random() > 0.5 ? 'turn_right' : 'turn_left';
  return 'idle';
}

function getMe(state) {
  return state.players.find((player) => player.id === state.id) || null;
}

function createAgent({ name, serverUrl, decideAction, tickRate = 10 }) {
  const socket = new WebSocket(serverUrl);
  const state = {
    id: null,
    name,
    actionSpace: [],
    config: null,
    level: null,
    round: null,
    players: [],
    targets: [],
    projectiles: [],
    obstacleSet: new Set()
  };

  function send(type, payload = {}) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type, ...payload }));
    }
  }

  socket.on('open', () => {
    send('join', { name });
  });

  socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (error) {
      return;
    }

    switch (message.type) {
      case 'welcome':
        state.id = message.id;
        state.actionSpace = message.actionSpace || [];
        state.config = message.config;
        state.round = message.round;
        state.level = message.level;
        state.players = message.players || [];
        state.targets = message.targets || [];
        state.projectiles = message.projectiles || [];
        updateObstacleSet(state);
        send('ready', { ready: true });
        break;
      case 'level':
        state.level = message.level;
        updateObstacleSet(state);
        break;
      case 'state':
        state.players = message.players || [];
        state.targets = message.targets || [];
        state.projectiles = message.projectiles || [];
        state.round = message.round;
        break;
      default:
        break;
    }
  });

  const loop = setInterval(() => {
    if (!state.id || !state.round || socket.readyState !== WebSocket.OPEN) return;
    const action = decideAction(state);
    if (action) send('action', { action });
  }, 1000 / tickRate);

  socket.on('close', () => clearInterval(loop));
  socket.on('error', () => clearInterval(loop));

  return { state, send, socket };
}

module.exports = {
  DIRS,
  createAgent,
  getMe,
  isCellFree,
  isForwardClear,
  obstacleBetween,
  turnToward
};
