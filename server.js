const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

const GRID_ACTION_SPACE = [
  { id: 'move_forward', label: 'Move Forward' },
  { id: 'move_backward', label: 'Move Back' },
  { id: 'turn_left', label: 'Turn Left' },
  { id: 'turn_right', label: 'Turn Right' },
  { id: 'dash', label: 'Dash' },
  { id: 'fire', label: 'Fire' },
  { id: 'scan', label: 'Scan' },
  { id: 'idle', label: 'Idle' }
];

const SLAP_ACTION_SPACE = [
  { id: 'left_shoulder', label: 'Left Shoulder', min: -1, max: 1 },
  { id: 'left_elbow', label: 'Left Elbow', min: -1, max: 1 },
  { id: 'right_shoulder', label: 'Right Shoulder', min: -1, max: 1 },
  { id: 'right_elbow', label: 'Right Elbow', min: -1, max: 1 }
];

const GAME_MODES = ['grid_bots', 'slap_off'];
const GRID_MODES = ['battle_bots', 'search_destroy'];
const FORCED_GAME_MODE = GAME_MODES.includes(process.env.FORCE_GAME_MODE) ? process.env.FORCE_GAME_MODE : null;
const FORCED_GRID_MODE = GRID_MODES.includes(process.env.FORCE_MODE) ? process.env.FORCE_MODE : null;
const MODE_LOCK = {
  gameMode: FORCED_GAME_MODE,
  gridMode: FORCED_GRID_MODE
};
const DEFAULT_SELECTION = {
  gameMode: MODE_LOCK.gameMode || 'grid_bots',
  gridMode: MODE_LOCK.gridMode || 'battle_bots'
};

const CONFIG = {
  width: 30,
  height: 18,
  cellSize: 32,
  tickRate: 20,
  stateRate: 20,
  roundTimeMs: 90000,
  countdownMs: 3000,
  roundResetMs: 4000,
  fireCooldownTicks: 10,
  dashCooldownTicks: 18,
  maxHp: 3,
  minPlayers: {
    grid_bots: 2,
    slap_off: 2
  },
  slap: {
    arenaWidth: 900,
    arenaHeight: 520,
    headRadius: 30,
    armBaseSpread: 0,
    jointLengths: [120, 90],
    jointLimits: [
      { min: -1.4, max: 1.4 },
      { min: -1.6, max: 1.6 }
    ],
    maxPower: 1,
    powerScale: 0.46,
    maxSpeed: 3.4,
    damping: 0.9,
    minImpact: 0.3,
    hitCooldownTicks: 8,
    blockCooldownTicks: 6,
    blockDistance: 24,
    armCollisionDistance: 14,
    slapDamage: 1,
    maxHp: 10,
    actionSpec: {
      type: 'joint_power',
      layout: 'array',
      min: -1,
      max: 1,
      joints: ['left_shoulder', 'left_elbow', 'right_shoulder', 'right_elbow']
    }
  }
};

const DIRS = [
  { name: 'N', dx: 0, dy: -1 },
  { name: 'E', dx: 1, dy: 0 },
  { name: 'S', dx: 0, dy: 1 },
  { name: 'W', dx: -1, dy: 0 }
];

const COLORS = ['#ef476f', '#ffd166', '#06d6a0', '#118ab2', '#073b4c', '#f78c6b', '#8ecae6'];

let nextPlayerId = 1;
let nextProjectileId = 1;
let nextTargetId = 1;
let nextLevelId = 1;

const state = {
  players: new Map(),
  projectiles: [],
  targets: [],
  level: null,
  obstacleSet: new Set(),
  modeSelection: { ...DEFAULT_SELECTION },
  slapEvents: [],
  round: {
    id: 0,
    state: 'lobby',
    gameMode: DEFAULT_SELECTION.gameMode,
    gridMode: DEFAULT_SELECTION.gridMode,
    mode: DEFAULT_SELECTION.gameMode === 'grid_bots' ? DEFAULT_SELECTION.gridMode : 'slap_off',
    startTime: 0,
    endTime: 0,
    countdownEnd: 0,
    resetAt: 0,
    winnerId: null
  }
};

function cellKey(x, y) {
  return `${x},${y}`;
}

function inBounds(x, y) {
  return x >= 0 && y >= 0 && x < CONFIG.width && y < CONFIG.height;
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function broadcast(payload) {
  const data = JSON.stringify(payload);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  });
}

function send(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function getActionSpace(gameMode) {
  if (gameMode === 'slap_off') return SLAP_ACTION_SPACE;
  return GRID_ACTION_SPACE;
}

function getResolvedGameMode() {
  return MODE_LOCK.gameMode || state.modeSelection.gameMode;
}

function getResolvedGridMode() {
  if (getResolvedGameMode() !== 'grid_bots') return null;
  return MODE_LOCK.gridMode || state.modeSelection.gridMode;
}

function requiredPlayers(mode = getResolvedGameMode()) {
  return CONFIG.minPlayers[mode] || 2;
}

function canStartRound() {
  const players = Array.from(state.players.values());
  return players.length >= requiredPlayers() && players.every((player) => player.ready);
}

function parseConnectionMeta(request) {
  try {
    const url = new URL(request.url, 'http://localhost');
    const spectate =
      url.searchParams.get('spectate') === '1' || url.searchParams.get('spectator') === '1';
    const admin = url.searchParams.get('admin') === '1';
    return { spectate, admin };
  } catch (error) {
    return { spectate: false, admin: false };
  }
}

function sendWelcome(socket, player, meta) {
  send(socket, {
    type: 'welcome',
    spectator: Boolean(meta.spectate),
    admin: Boolean(meta.admin),
    id: player ? player.id : null,
    name: player ? player.name : 'Spectator',
    actionSpace: getActionSpace(state.round.gameMode),
    config: CONFIG,
    round: serializeRound(),
    level: state.level,
    players: serializePlayers(),
    targets: state.targets,
    projectiles: state.projectiles,
    modeSelection: state.modeSelection,
    modeLock: MODE_LOCK
  });
}

function sendAdminStatus(socket, ok, reason) {
  send(socket, { type: 'adminStatus', ok, reason });
}

function applyModeSelection(request) {
  if (!request || typeof request !== 'object') return;
  let nextGameMode = state.modeSelection.gameMode;
  let nextGridMode = state.modeSelection.gridMode;

  if (!MODE_LOCK.gameMode && typeof request.gameMode === 'string' && GAME_MODES.includes(request.gameMode)) {
    nextGameMode = request.gameMode;
  }

  if (!MODE_LOCK.gridMode && typeof request.gridMode === 'string' && GRID_MODES.includes(request.gridMode)) {
    nextGridMode = request.gridMode;
  }

  state.modeSelection = {
    gameMode: nextGameMode,
    gridMode: nextGridMode
  };

  if (state.round.state === 'lobby') {
    const gameMode = getResolvedGameMode();
    const gridMode = getResolvedGridMode();
    state.round.gameMode = gameMode;
    state.round.gridMode = gridMode;
    state.round.mode = gameMode === 'grid_bots' ? gridMode : 'slap_off';
  }
}

function serializeSlap(player) {
  if (!player.slap) return null;
  return {
    head: player.slap.head,
    bases: player.slap.bases,
    joints: player.slap.arms.map((arm) => arm.joints),
    facing: player.slap.facing
  };
}

function serializePlayers() {
  return Array.from(state.players.values()).map((player) => ({
    id: player.id,
    name: player.name,
    color: player.color,
    x: player.x,
    y: player.y,
    dir: player.dir,
    hp: player.hp,
    alive: player.alive,
    ready: player.ready,
    score: player.score,
    roundScore: player.roundScore,
    slap: serializeSlap(player)
  }));
}

function serializeRound() {
  return {
    id: state.round.id,
    state: state.round.state,
    gameMode: state.round.gameMode,
    gridMode: state.round.gridMode,
    mode: state.round.mode,
    startTime: state.round.startTime,
    endTime: state.round.endTime,
    countdownEnd: state.round.countdownEnd,
    resetAt: state.round.resetAt,
    winnerId: state.round.winnerId
  };
}


function generateLevel(mode) {
  const obstacles = [];
  const obstacleSet = new Set();
  const obstacleCount = Math.floor(CONFIG.width * CONFIG.height * 0.12);
  const margin = 1;

  function addObstacle(x, y) {
    const key = cellKey(x, y);
    if (obstacleSet.has(key)) return;
    obstacles.push({ x, y });
    obstacleSet.add(key);
  }

  for (let i = 0; i < obstacleCount; i += 1) {
    const x = randInt(margin, CONFIG.width - margin - 1);
    const y = randInt(margin, CONFIG.height - margin - 1);
    addObstacle(x, y);
  }

  const targets = [];
  const targetCount = mode === 'search_destroy' ? 8 : 0;
  let attempts = 0;
  while (targets.length < targetCount && attempts < targetCount * 40) {
    const x = randInt(1, CONFIG.width - 2);
    const y = randInt(1, CONFIG.height - 2);
    const key = cellKey(x, y);
    if (obstacleSet.has(key)) {
      attempts += 1;
      continue;
    }
    targets.push({ id: nextTargetId++, x, y, hp: 1 });
  }

  return {
    level: {
      id: nextLevelId++,
      width: CONFIG.width,
      height: CONFIG.height,
      obstacles
    },
    obstacleSet,
    targets
  };
}

function findOpenCell(occupied) {
  let attempts = 0;
  while (attempts < 500) {
    const x = randInt(0, CONFIG.width - 1);
    const y = randInt(0, CONFIG.height - 1);
    const key = cellKey(x, y);
    if (!occupied.has(key)) {
      return { x, y };
    }
    attempts += 1;
  }
  return { x: 0, y: 0 };
}

function spawnPlayersForRound() {
  const occupied = new Set(state.obstacleSet);
  state.targets.forEach((target) => occupied.add(cellKey(target.x, target.y)));

  state.players.forEach((player) => {
    const { x, y } = findOpenCell(occupied);
    occupied.add(cellKey(x, y));
    player.x = x;
    player.y = y;
    player.dir = randInt(0, DIRS.length - 1);
    player.hp = CONFIG.maxHp;
    player.alive = true;
    player.pendingAction = 'idle';
    player.pendingSlap = null;
    player.cooldowns = { fire: 0, dash: 0 };
    player.roundScore = 0;
    player.slap = null;
  });
}

function spawnSlapPlayersForRound() {
  const players = Array.from(state.players.values());
  const rows = Math.max(1, Math.ceil(players.length / 2));
  const centerX = CONFIG.slap.arenaWidth / 2;
  const maxReach = CONFIG.slap.jointLengths.reduce((sum, length) => sum + length, 0);
  const minGap = CONFIG.slap.headRadius * 2.4;
  const gap = Math.max(minGap, Math.min(CONFIG.slap.arenaWidth * 0.12, maxReach * 0.8));
  const leftX = centerX - gap / 2;
  const rightX = centerX + gap / 2;
  const jointCount = CONFIG.slap.jointLengths.length;

  players.forEach((player, index) => {
    const row = Math.floor(index / 2);
    const side = index % 2;
    const y = CONFIG.slap.arenaHeight * ((row + 1) / (rows + 1));
    const headX = side === 0 ? leftX : rightX;
    const headY = y;
    const facing = side === 0 ? 1 : -1;
    const baseY = headY;
    const baseX = headX;
    const spread = CONFIG.slap.armBaseSpread + CONFIG.slap.headRadius;

    player.x = 0;
    player.y = 0;
    player.dir = 0;
    player.hp = CONFIG.slap.maxHp;
    player.alive = true;
    player.pendingAction = 'idle';
    player.pendingSlap = null;
    player.roundScore = 0;
    player.cooldowns = { fire: 0, dash: 0 };
    player.slap = {
      head: { x: headX, y: headY },
      bases: [
        { x: baseX, y: baseY - spread },
        { x: baseX, y: baseY + spread }
      ],
      arms: [
        { joints: Array(jointCount).fill(0), velocities: Array(jointCount).fill(0) },
        { joints: Array(jointCount).fill(0), velocities: Array(jointCount).fill(0) }
      ],
      facing,
      hitCooldown: 0,
      blockCooldown: 0
    };
  });
}

function isCellFree(x, y, ignoreId) {
  if (!inBounds(x, y)) return false;
  if (state.obstacleSet.has(cellKey(x, y))) return false;
  for (const player of state.players.values()) {
    if (player.id === ignoreId) continue;
    if (player.alive && player.x === x && player.y === y) return false;
  }
  return true;
}

function applySlapControls(player, jointPowers) {
  if (!player.slap) return;
  const powers = Array.isArray(jointPowers) ? jointPowers : [];
  const { powerScale, maxSpeed, damping, jointLimits, maxPower } = CONFIG.slap;
  const jointCount = CONFIG.slap.jointLengths.length;

  player.slap.arms.forEach((arm, armIndex) => {
    for (let i = 0; i < jointCount; i += 1) {
      const power = clamp(Number(powers[armIndex * jointCount + i] || 0), -maxPower, maxPower);
      let velocity = arm.velocities[i] + power * powerScale;
      velocity = clamp(velocity, -maxSpeed, maxSpeed);
      velocity *= damping;
      let angle = arm.joints[i] + velocity;
      const limit = jointLimits[i];
      if (angle < limit.min) {
        angle = limit.min;
        velocity *= 0.3;
      }
      if (angle > limit.max) {
        angle = limit.max;
        velocity *= 0.3;
      }
      arm.velocities[i] = velocity;
      arm.joints[i] = angle;
    }
  });
}

function computeArmPoints(player, armIndex) {
  const arm = player.slap.arms[armIndex];
  const base = player.slap.bases[armIndex];
  const lengths = CONFIG.slap.jointLengths;
  let angle = player.slap.facing === 1 ? 0 : Math.PI;
  let x = base.x;
  let y = base.y;
  const points = [{ x, y }];

  for (let i = 0; i < lengths.length; i += 1) {
    angle += arm.joints[i];
    x += Math.cos(angle) * lengths[i];
    y += Math.sin(angle) * lengths[i];
    points.push({ x, y });
  }

  return points;
}

function computeArmImpact(arm) {
  return arm.velocities.reduce((sum, value) => sum + Math.abs(value), 0);
}

function closestPointOnSegment(ax, ay, bx, by, px, py) {
  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq === 0) return { x: ax, y: ay, distSq: (px - ax) ** 2 + (py - ay) ** 2 };
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / abLenSq, 0, 1);
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const dx = px - cx;
  const dy = py - cy;
  return { x: cx, y: cy, distSq: dx * dx + dy * dy, t };
}

const SEGMENT_EPS = 1e-6;

function orientation(ax, ay, bx, by, cx, cy) {
  const value = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(value) < SEGMENT_EPS) return 0;
  return value > 0 ? 1 : 2;
}

function onSegment(ax, ay, bx, by, cx, cy) {
  return (
    cx <= Math.max(ax, bx) + SEGMENT_EPS &&
    cx >= Math.min(ax, bx) - SEGMENT_EPS &&
    cy <= Math.max(ay, by) + SEGMENT_EPS &&
    cy >= Math.min(ay, by) - SEGMENT_EPS
  );
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orientation(ax, ay, bx, by, cx, cy);
  const o2 = orientation(ax, ay, bx, by, dx, dy);
  const o3 = orientation(cx, cy, dx, dy, ax, ay);
  const o4 = orientation(cx, cy, dx, dy, bx, by);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (o2 === 0 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (o3 === 0 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (o4 === 0 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

function segmentIntersectionPoint(ax, ay, bx, by, cx, cy, dx, dy) {
  const denom = (ax - bx) * (cy - dy) - (ay - by) * (cx - dx);
  if (Math.abs(denom) < SEGMENT_EPS) {
    if (onSegment(ax, ay, bx, by, cx, cy)) return { x: cx, y: cy };
    if (onSegment(ax, ay, bx, by, dx, dy)) return { x: dx, y: dy };
    if (onSegment(cx, cy, dx, dy, ax, ay)) return { x: ax, y: ay };
    if (onSegment(cx, cy, dx, dy, bx, by)) return { x: bx, y: by };
    return { x: (ax + bx) / 2, y: (ay + by) / 2 };
  }
  const t = ((ax - cx) * (cy - dy) - (ay - cy) * (cx - dx)) / denom;
  return { x: ax + t * (bx - ax), y: ay + t * (by - ay) };
}

function findBlockPoint(attackerPoints, targetArms, thresholdSq) {
  let bestPoint = null;
  let bestDistSq = thresholdSq;

  for (let i = 0; i < attackerPoints.length - 1; i += 1) {
    const a0 = attackerPoints[i];
    const a1 = attackerPoints[i + 1];
    for (let armIndex = 0; armIndex < targetArms.length; armIndex += 1) {
      const targetPoints = targetArms[armIndex];
      for (let j = 0; j < targetPoints.length - 1; j += 1) {
        const b0 = targetPoints[j];
        const b1 = targetPoints[j + 1];
        if (segmentsIntersect(a0.x, a0.y, a1.x, a1.y, b0.x, b0.y, b1.x, b1.y)) {
          return segmentIntersectionPoint(a0.x, a0.y, a1.x, a1.y, b0.x, b0.y, b1.x, b1.y);
        }

        const candidates = [
          closestPointOnSegment(a0.x, a0.y, a1.x, a1.y, b0.x, b0.y),
          closestPointOnSegment(a0.x, a0.y, a1.x, a1.y, b1.x, b1.y),
          closestPointOnSegment(b0.x, b0.y, b1.x, b1.y, a0.x, a0.y),
          closestPointOnSegment(b0.x, b0.y, b1.x, b1.y, a1.x, a1.y)
        ];

        for (const candidate of candidates) {
          if (candidate.distSq < bestDistSq) {
            bestDistSq = candidate.distSq;
            bestPoint = { x: candidate.x, y: candidate.y };
          }
        }
      }
    }
  }

  return bestPoint;
}

function pointsToSegments(points) {
  const segments = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    segments.push({ a: points[i], b: points[i + 1] });
  }
  return segments;
}

function segmentDistanceSq(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  const candidates = [
    closestPointOnSegment(ax, ay, bx, by, cx, cy),
    closestPointOnSegment(ax, ay, bx, by, dx, dy),
    closestPointOnSegment(cx, cy, dx, dy, ax, ay),
    closestPointOnSegment(cx, cy, dx, dy, bx, by)
  ];
  return candidates.reduce((min, candidate) => Math.min(min, candidate.distSq), Infinity);
}

function segmentCircleDistanceSq(ax, ay, bx, by, cx, cy) {
  return closestPointOnSegment(ax, ay, bx, by, cx, cy).distSq;
}

function segmentsIntersectAny(segmentsA, segmentsB, thresholdSq = 0) {
  for (let i = 0; i < segmentsA.length; i += 1) {
    const segA = segmentsA[i];
    for (let j = 0; j < segmentsB.length; j += 1) {
      const segB = segmentsB[j];
      const distSq = segmentDistanceSq(
        segA.a.x,
        segA.a.y,
        segA.b.x,
        segA.b.y,
        segB.a.x,
        segB.a.y,
        segB.b.x,
        segB.b.y
      );
      if (distSq <= thresholdSq) {
        return true;
      }
    }
  }
  return false;
}

function computeArmEndpoint(player, armIndex) {
  const arm = player.slap.arms[armIndex];
  const base = player.slap.bases[armIndex];
  const lengths = CONFIG.slap.jointLengths;
  let angle = player.slap.facing === 1 ? 0 : Math.PI;
  let x = base.x;
  let y = base.y;

  for (let i = 0; i < lengths.length; i += 1) {
    angle += arm.joints[i];
    x += Math.cos(angle) * lengths[i];
    y += Math.sin(angle) * lengths[i];
  }

  const impact = arm.velocities.reduce((sum, value) => sum + Math.abs(value), 0);
  return { x, y, impact };
}

function collectArmData(players) {
  const armData = new Map();
  players.forEach((player) => {
    if (!player.alive || !player.slap) return;
    const armPoints = [computeArmPoints(player, 0), computeArmPoints(player, 1)];
    const impacts = [computeArmImpact(player.slap.arms[0]), computeArmImpact(player.slap.arms[1])];
    const hands = armPoints.map((points) => points[points.length - 1]);
    armData.set(player.id, { armPoints, impacts, hands });
  });
  return armData;
}

function resolveArmCollisions(players, armData, snapshots) {
  const collisionDistanceSq = CONFIG.slap.armCollisionDistance * CONFIG.slap.armCollisionDistance;
  const headRadius = CONFIG.slap.headRadius;
  const headPenetrationSq = Math.max(0, (headRadius - 0.5) * (headRadius - 0.5));
  const heads = [];
  players.forEach((player) => {
    if (!player.slap) return;
    heads.push({ playerId: player.id, x: player.slap.head.x, y: player.slap.head.y });
  });
  const armList = [];
  armData.forEach((data, playerId) => {
    data.armPoints.forEach((points, armIndex) => {
      armList.push({
        playerId,
        armIndex,
        segments: pointsToSegments(points)
      });
    });
  });

  const collided = new Set();
  for (let i = 0; i < armList.length; i += 1) {
    const armA = armList[i];
    for (let j = i + 1; j < armList.length; j += 1) {
      const armB = armList[j];
      if (segmentsIntersectAny(armA.segments, armB.segments, collisionDistanceSq)) {
        collided.add(`${armA.playerId}:${armA.armIndex}`);
        collided.add(`${armB.playerId}:${armB.armIndex}`);
      }
    }
  }

  armList.forEach((arm) => {
    if (collided.has(`${arm.playerId}:${arm.armIndex}`)) return;
    for (let h = 0; h < heads.length; h += 1) {
      const head = heads[h];
      for (let s = 0; s < arm.segments.length; s += 1) {
        const seg = arm.segments[s];
        const distSq = segmentCircleDistanceSq(seg.a.x, seg.a.y, seg.b.x, seg.b.y, head.x, head.y);
        if (distSq < headPenetrationSq) {
          collided.add(`${arm.playerId}:${arm.armIndex}`);
          return;
        }
      }
    }
  });

  if (collided.size === 0) return collided;

  collided.forEach((key) => {
    const [playerIdRaw, armIndexRaw] = key.split(':');
    const playerId = Number(playerIdRaw);
    const armIndex = Number(armIndexRaw);
    const player = state.players.get(playerId);
    const snapshot = snapshots.get(playerId);
    if (!player || !player.slap || !snapshot || !snapshot[armIndex]) return;
    player.slap.arms[armIndex].joints = [...snapshot[armIndex].joints];
    player.slap.arms[armIndex].velocities = snapshot[armIndex].velocities.map(() => 0);
  });

  return collided;
}

function applySlapDamage(target, attackerId) {
  if (!target.alive || !target.slap) return;
  if (target.slap.hitCooldown > 0) return;

  target.hp -= CONFIG.slap.slapDamage;
  target.slap.hitCooldown = CONFIG.slap.hitCooldownTicks;

  const attacker = state.players.get(attackerId);
  if (attacker) {
    const delta = attackerId === target.id ? -1 : 1;
    attacker.score += delta;
    attacker.roundScore += delta;
  }

  if (target.hp <= 0) {
    target.alive = false;
  }
}

function updateSlapOff() {
  const players = Array.from(state.players.values());
  const headRadiusSq = CONFIG.slap.headRadius * CONFIG.slap.headRadius;
  const blockDistanceSq = CONFIG.slap.blockDistance * CONFIG.slap.blockDistance;
  const jointCount = CONFIG.slap.jointLengths.length;
  const neutralControls = Array(jointCount * 2).fill(0);

  const snapshots = new Map();
  players.forEach((player) => {
    if (!player.alive || !player.slap) return;
    if (player.slap.hitCooldown > 0) player.slap.hitCooldown -= 1;
    if (player.slap.blockCooldown > 0) player.slap.blockCooldown -= 1;
    snapshots.set(
      player.id,
      player.slap.arms.map((arm) => ({
        joints: [...arm.joints],
        velocities: [...arm.velocities]
      }))
    );
    const jointPowers = player.pendingSlap || neutralControls;
    applySlapControls(player, jointPowers);
    player.pendingSlap = null;
  });

  let armData = collectArmData(players);
  const collided = resolveArmCollisions(players, armData, snapshots);
  if (collided.size > 0) {
    armData = collectArmData(players);
  }

  players.forEach((attacker) => {
    if (!attacker.alive || !attacker.slap) return;
    const attackerData = armData.get(attacker.id);
    if (!attackerData) return;

    attackerData.hands.forEach((hand, armIndex) => {
      if (attackerData.impacts[armIndex] < CONFIG.slap.minImpact) return;

      players.forEach((target) => {
        if (!target.alive || !target.slap) return;

        if (target.id !== attacker.id) {
          const targetData = armData.get(target.id);
          if (targetData) {
            const blockPoint = findBlockPoint(attackerData.armPoints[armIndex], targetData.armPoints, blockDistanceSq);
            if (blockPoint) {
              if (target.slap.blockCooldown === 0 && attacker.slap.blockCooldown === 0) {
                state.slapEvents.push({
                  type: 'block',
                  x: blockPoint.x,
                  y: blockPoint.y,
                  attackerId: attacker.id,
                  targetId: target.id
                });
                target.slap.blockCooldown = CONFIG.slap.blockCooldownTicks;
                attacker.slap.blockCooldown = CONFIG.slap.blockCooldownTicks;
              }
              return;
            }
          }
        }

        if (target.slap.hitCooldown > 0) return;
        const dx = hand.x - target.slap.head.x;
        const dy = hand.y - target.slap.head.y;
        if (dx * dx + dy * dy <= headRadiusSq) {
          applySlapDamage(target, attacker.id);
          state.slapEvents.push({
            type: 'hit',
            x: target.slap.head.x,
            y: target.slap.head.y,
            attackerId: attacker.id,
            targetId: target.id
          });
        }
      });
    });
  });
}

function hitPlayer(target, attackerId) {
  if (!target.alive) return;
  target.hp -= 1;
  if (target.hp <= 0) {
    target.alive = false;
    const attacker = state.players.get(attackerId);
    if (attacker) {
      attacker.score += 3;
      attacker.roundScore += 3;
    }
  }
}

function hitTarget(target, attackerId) {
  target.hp -= 1;
  if (target.hp <= 0) {
    const attacker = state.players.get(attackerId);
    if (attacker) {
      attacker.score += 2;
      attacker.roundScore += 2;
    }
    state.targets = state.targets.filter((t) => t.id !== target.id);
  }
}

function fireProjectile(player) {
  const dir = DIRS[player.dir];
  const startX = player.x + dir.dx;
  const startY = player.y + dir.dy;

  if (!inBounds(startX, startY)) return;
  if (state.obstacleSet.has(cellKey(startX, startY))) return;

  const hitPlayerTarget = Array.from(state.players.values()).find(
    (other) => other.alive && other.id !== player.id && other.x === startX && other.y === startY
  );
  if (hitPlayerTarget) {
    hitPlayer(hitPlayerTarget, player.id);
    return;
  }

  const hitObjective = state.targets.find((target) => target.x === startX && target.y === startY);
  if (hitObjective) {
    hitTarget(hitObjective, player.id);
    return;
  }

  state.projectiles.push({
    id: nextProjectileId++,
    x: startX,
    y: startY,
    dir: player.dir,
    ownerId: player.id
  });
}

function applyAction(player, action) {
  if (!player.alive) return;

  switch (action) {
    case 'turn_left':
      player.dir = (player.dir + DIRS.length - 1) % DIRS.length;
      break;
    case 'turn_right':
      player.dir = (player.dir + 1) % DIRS.length;
      break;
    case 'move_forward':
    case 'move_backward': {
      const dir = DIRS[player.dir];
      const step = action === 'move_backward' ? -1 : 1;
      const nx = player.x + dir.dx * step;
      const ny = player.y + dir.dy * step;
      if (isCellFree(nx, ny, player.id)) {
        player.x = nx;
        player.y = ny;
      }
      break;
    }
    case 'dash': {
      if (player.cooldowns.dash > 0) return;
      const dir = DIRS[player.dir];
      const midX = player.x + dir.dx;
      const midY = player.y + dir.dy;
      const endX = player.x + dir.dx * 2;
      const endY = player.y + dir.dy * 2;
      if (isCellFree(endX, endY, player.id) && isCellFree(midX, midY, player.id)) {
        player.x = endX;
        player.y = endY;
      } else if (isCellFree(midX, midY, player.id)) {
        player.x = midX;
        player.y = midY;
      }
      player.cooldowns.dash = CONFIG.dashCooldownTicks;
      break;
    }
    case 'fire':
      if (player.cooldowns.fire > 0) return;
      fireProjectile(player);
      player.cooldowns.fire = CONFIG.fireCooldownTicks;
      break;
    case 'scan':
      performScan(player);
      break;
    default:
      break;
  }
}

function updateProjectiles() {
  const next = [];
  state.projectiles.forEach((projectile) => {
    const dir = DIRS[projectile.dir];
    const nx = projectile.x + dir.dx;
    const ny = projectile.y + dir.dy;

    if (!inBounds(nx, ny)) return;
    if (state.obstacleSet.has(cellKey(nx, ny))) return;

    const playerHit = Array.from(state.players.values()).find(
      (player) => player.alive && player.id !== projectile.ownerId && player.x === nx && player.y === ny
    );
    if (playerHit) {
      hitPlayer(playerHit, projectile.ownerId);
      return;
    }

    const targetHit = state.targets.find((target) => target.x === nx && target.y === ny);
    if (targetHit) {
      hitTarget(targetHit, projectile.ownerId);
      return;
    }

    next.push({
      id: projectile.id,
      x: nx,
      y: ny,
      dir: projectile.dir,
      ownerId: projectile.ownerId
    });
  });
  state.projectiles = next;
}

function performScan(player) {
  const dir = DIRS[player.dir];
  let x = player.x + dir.dx;
  let y = player.y + dir.dy;
  let steps = 0;
  let result = 'clear';

  while (inBounds(x, y) && steps < 8) {
    if (state.obstacleSet.has(cellKey(x, y))) {
      result = 'obstacle';
      break;
    }
    const hitPlayerTarget = Array.from(state.players.values()).find(
      (other) => other.alive && other.id !== player.id && other.x === x && other.y === y
    );
    if (hitPlayerTarget) {
      result = `enemy:${hitPlayerTarget.name}`;
      break;
    }
    const target = state.targets.find((t) => t.x === x && t.y === y);
    if (target) {
      result = 'target';
      break;
    }
    x += dir.dx;
    y += dir.dy;
    steps += 1;
  }

  send(player.socket, { type: 'scanResult', result });
}

function startCountdown(now) {
  const gameMode = getResolvedGameMode();
  const gridMode = getResolvedGridMode();

  if (gameMode === 'grid_bots') {
    const { level, obstacleSet, targets } = generateLevel(gridMode);
    state.level = level;
    state.obstacleSet = obstacleSet;
    state.targets = targets;
    state.projectiles = [];
    spawnPlayersForRound();
  } else {
    state.level = null;
    state.obstacleSet = new Set();
    state.targets = [];
    state.projectiles = [];
    spawnSlapPlayersForRound();
  }

  state.round.id += 1;
  state.round.gameMode = gameMode;
  state.round.gridMode = gridMode;
  state.round.mode = gameMode === 'grid_bots' ? gridMode : 'slap_off';
  state.round.state = 'countdown';
  state.round.countdownEnd = now + CONFIG.countdownMs;
  state.round.startTime = 0;
  state.round.endTime = 0;
  state.round.resetAt = 0;
  state.round.winnerId = null;
  broadcast({ type: 'level', level: state.level });
}

function startRound(now) {
  state.round.state = 'running';
  state.round.startTime = now;
  state.round.endTime = now + CONFIG.roundTimeMs;
}

function endRound(now) {
  state.round.state = 'ended';
  state.round.resetAt = now + CONFIG.roundResetMs;
  let winnerId = null;

  if (state.round.gameMode === 'grid_bots' && state.round.gridMode === 'battle_bots') {
    const alive = Array.from(state.players.values()).filter((player) => player.alive);
    if (alive.length === 1) winnerId = alive[0].id;
  }

  if (state.round.gameMode === 'slap_off') {
    const alive = Array.from(state.players.values()).filter((player) => player.alive);
    if (alive.length === 1) winnerId = alive[0].id;
    if (!winnerId && alive.length > 1) {
      const sorted = [...alive].sort((a, b) => b.hp - a.hp);
      winnerId = sorted[0].id;
    }
  }

  if (!winnerId) {
    const contenders = Array.from(state.players.values());
    contenders.sort((a, b) => b.roundScore - a.roundScore);
    const winner = contenders[0];
    winnerId = winner && winner.roundScore > 0 ? winner.id : null;
  }

  state.round.winnerId = winnerId;
}

function resetRound() {
  state.round.state = 'lobby';
  state.round.countdownEnd = 0;
  state.round.startTime = 0;
  state.round.endTime = 0;
  state.round.resetAt = 0;
  state.round.winnerId = null;
  state.targets = [];
  state.projectiles = [];
  state.level = null;
  state.obstacleSet = new Set();
  const gameMode = getResolvedGameMode();
  const gridMode = getResolvedGridMode();
  state.round.gameMode = gameMode;
  state.round.gridMode = gridMode;
  state.round.mode = gameMode === 'grid_bots' ? gridMode : 'slap_off';
}

function alivePlayersCount() {
  let alive = 0;
  state.players.forEach((player) => {
    if (player.alive) alive += 1;
  });
  return alive;
}

function tickRound(now) {
  if (state.round.state === 'lobby') {
    return;
  }

  if (state.round.state === 'countdown') {
    if (state.players.size < requiredPlayers(state.round.gameMode)) {
      resetRound();
      return;
    }
    if (now >= state.round.countdownEnd) {
      startRound(now);
    }
    return;
  }

  if (state.round.state === 'running') {
    if (now >= state.round.endTime) {
      endRound(now);
      return;
    }

    if (state.round.gameMode === 'grid_bots') {
      if (state.round.gridMode === 'battle_bots' && alivePlayersCount() <= 1) {
        endRound(now);
        return;
      }

      if (state.round.gridMode === 'search_destroy' && state.targets.length === 0) {
        endRound(now);
      }
    }

    if (state.round.gameMode === 'slap_off' && alivePlayersCount() <= 1) {
      endRound(now);
      return;
    }
    return;
  }

  if (state.round.state === 'ended') {
    if (now >= state.round.resetAt) {
      resetRound();
    }
  }
}

function gameTick() {
  const now = Date.now();
  tickRound(now);

  if (state.round.state !== 'running') return;

  if (state.round.gameMode === 'slap_off') {
    updateSlapOff();
    return;
  }

  state.players.forEach((player) => {
    if (!player.alive) return;
    if (player.cooldowns.fire > 0) player.cooldowns.fire -= 1;
    if (player.cooldowns.dash > 0) player.cooldowns.dash -= 1;
    const action = player.pendingAction || 'idle';
    applyAction(player, action);
    player.pendingAction = 'idle';
  });

  updateProjectiles();
}

function broadcastState() {
  const slapEvents = state.slapEvents;
  state.slapEvents = [];
  broadcast({
    type: 'state',
    time: Date.now(),
    players: serializePlayers(),
    targets: state.targets,
    projectiles: state.projectiles,
    round: serializeRound(),
    actionSpace: getActionSpace(state.round.gameMode),
    modeSelection: state.modeSelection,
    modeLock: MODE_LOCK,
    slapEvents
  });
}

function createPlayer(socket) {
  const id = nextPlayerId++;
  const name = `Robot-${String(id).padStart(2, '0')}`;
  return {
    id,
    name,
    color: COLORS[(id - 1) % COLORS.length],
    x: 0,
    y: 0,
    dir: 0,
    hp: CONFIG.maxHp,
    alive: false,
    ready: false,
    score: 0,
    roundScore: 0,
    pendingAction: 'idle',
    pendingSlap: null,
    cooldowns: { fire: 0, dash: 0 },
    slap: null,
    socket
  };
}

wss.on('connection', (socket, request) => {
  const meta = parseConnectionMeta(request);
  socket.meta = meta;
  const player = meta.spectate ? null : createPlayer(socket);
  if (player) {
    state.players.set(player.id, player);
  }

  sendWelcome(socket, player, meta);

  socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (error) {
      return;
    }

    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'ping') {
      send(socket, { type: 'pong', time: message.time });
      return;
    }

    if (message.type === 'adminStart' && meta.admin) {
      if (state.round.state !== 'lobby') {
        sendAdminStatus(socket, false, 'round_active');
        return;
      }
      if (!canStartRound()) {
        sendAdminStatus(socket, false, 'waiting_for_players');
        return;
      }
      startCountdown(Date.now());
      sendAdminStatus(socket, true, 'started');
      return;
    }

    if (message.type === 'adminEnd' && meta.admin) {
      if (state.round.state === 'countdown') {
        resetRound();
        sendAdminStatus(socket, true, 'reset');
        return;
      }
      if (state.round.state === 'running') {
        endRound(Date.now());
        sendAdminStatus(socket, true, 'ended');
        return;
      }
      sendAdminStatus(socket, false, 'no_active_round');
      return;
    }

    if (message.type === 'setMode' && meta.admin) {
      applyModeSelection(message);
      return;
    }

    if (!player) return;

    switch (message.type) {
      case 'join':
        if (typeof message.name === 'string' && message.name.trim()) {
          player.name = message.name.trim().slice(0, 16);
        }
        break;
      case 'rename':
        if (typeof message.name === 'string' && message.name.trim()) {
          player.name = message.name.trim().slice(0, 16);
        }
        break;
      case 'ready':
        player.ready = Boolean(message.ready);
        break;
      case 'action':
        if (state.round.gameMode === 'slap_off') {
          if (!message.action || typeof message.action !== 'object') return;
          const joints = message.action.joints;
          if (!Array.isArray(joints)) return;
          const expected = CONFIG.slap.jointLengths.length * 2;
          player.pendingSlap = joints
            .slice(0, expected)
            .map((value) => clamp(Number(value) || 0, -1, 1));
          return;
        }
        if (typeof message.action !== 'string') return;
        if (GRID_ACTION_SPACE.find((a) => a.id === message.action)) {
          player.pendingAction = message.action;
        }
        break;
      default:
        break;
    }
  });

  socket.on('close', () => {
    if (!player) return;
    state.players.delete(player.id);
    if (state.round.state === 'running' && alivePlayersCount() <= 1) {
      endRound(Date.now());
    }
  });
});

setInterval(gameTick, 1000 / CONFIG.tickRate);
setInterval(broadcastState, 1000 / CONFIG.stateRate);

server.listen(PORT, () => {
  console.log(`DOMO server running on http://localhost:${PORT}`);
});
