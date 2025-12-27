const elements = {
  roundId: document.getElementById('roundId'),
  modeLabel: document.getElementById('modeLabel'),
  stateLabel: document.getElementById('stateLabel'),
  timeLeft: document.getElementById('timeLeft'),
  adminControls: document.getElementById('adminControls'),
  adminStartBtn: document.getElementById('adminStartBtn'),
  adminEndBtn: document.getElementById('adminEndBtn'),
  adminStatus: document.getElementById('adminStatus'),
  eventToast: document.getElementById('eventToast'),
  eventBoard: document.getElementById('eventBoard'),
  eventBoardSubtitle: document.getElementById('eventBoardSubtitle'),
  eventLeaderboard: document.getElementById('eventLeaderboard'),
  roster: document.getElementById('roster'),
  scanResult: document.getElementById('scanResult'),
  latency: document.getElementById('latency'),
  levelId: document.getElementById('levelId'),
  targetsRemaining: document.getElementById('targetsRemaining'),
  lastAction: document.getElementById('lastAction'),
  gameModeSelect: document.getElementById('gameModeSelect'),
  gridModeSelect: document.getElementById('gridModeSelect'),
  gridModeRow: document.getElementById('gridModeRow'),
  modeHint: document.getElementById('modeHint'),
  actionSpace: document.getElementById('actionSpace'),
  countdownOverlay: document.getElementById('countdownOverlay')
};

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

const state = {
  id: null,
  name: '',
  actionSpace: [],
  config: null,
  level: null,
  players: [],
  targets: [],
  projectiles: [],
  round: null,
  lastAction: 'idle',
  scanResult: '--',
  latency: '--',
  obstacleSet: new Set(),
  renderCellSize: null,
  renderScale: 1,
  lastGameMode: null,
  slapControls: [0, 0, 0, 0],
  modeSelection: null,
  modeLock: null,
  isSpectator: true,
  isAdmin: false,
  slapEffects: [],
  slapHitFlash: {},
  prevAlive: new Map(),
  eliminationTimer: null
};

const THEME = {
  grid: {
    bgStart: '#000000',
    bgEnd: '#0a0a0a',
    cellLight: 'rgba(0, 255, 136, 0.05)',
    cellDark: 'rgba(0, 0, 0, 0.3)',
    gridLine: 'rgba(0, 255, 136, 0.1)',
    border: 'rgba(0, 255, 136, 0.3)',
    obstacle: '#1a1a1a',
    obstacleHighlight: 'rgba(0, 255, 136, 0.2)',
    projectile: '#00ff88',
    projectileGlow: 'rgba(0, 255, 136, 0.8)',
    target: '#00d4ff',
    targetGlow: 'rgba(0, 212, 255, 0.6)',
    hpBar: '#00ff88'
  },
  slap: {
    bgStart: '#000000',
    bgEnd: '#0a0a0a',
    line: 'rgba(0, 255, 136, 0.2)',
    ring: 'rgba(0, 255, 136, 0.8)',
    hpBg: 'rgba(0, 0, 0, 0.5)'
  }
};

let audioContext = null;

function ensureAudio() {
  if (!window.AudioContext && !window.webkitAudioContext) return;
  if (!audioContext) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    audioContext = new Ctx();
  }
  if (audioContext.state === 'suspended') {
    audioContext.resume();
  }
}

function playTone({ frequency, duration, type, gain }) {
  if (!audioContext || audioContext.state !== 'running') return;
  const osc = audioContext.createOscillator();
  const gainNode = audioContext.createGain();
  osc.type = type;
  osc.frequency.value = frequency;
  gainNode.gain.value = gain;
  osc.connect(gainNode).connect(audioContext.destination);
  const now = audioContext.currentTime;
  gainNode.gain.setValueAtTime(gain, now);
  gainNode.gain.exponentialRampToValueAtTime(0.001, now + duration);
  osc.start(now);
  osc.stop(now + duration);
}

function playHitSound() {
  playTone({ frequency: 360, duration: 0.12, type: 'sawtooth', gain: 0.08 });
}

function playBlockSound() {
  playTone({ frequency: 190, duration: 0.1, type: 'triangle', gain: 0.06 });
}

function playEliminationSound() {
  playTone({ frequency: 520, duration: 0.16, type: 'square', gain: 0.08 });
  setTimeout(() => playTone({ frequency: 320, duration: 0.2, type: 'triangle', gain: 0.07 }), 90);
}

const keysDown = new Set();
let lastActionSentAt = 0;

const socketProtocol = location.protocol === 'https:' ? 'wss' : 'ws';
const pageParams = new URLSearchParams(window.location.search);
const isAdmin = pageParams.get('admin') === '1';
const wsParams = new URLSearchParams({ spectate: '1' });
if (isAdmin) {
  wsParams.set('admin', '1');
}
const socket = new WebSocket(`${socketProtocol}://${location.host}/?${wsParams.toString()}`);

state.isAdmin = isAdmin;

function sendMessage(type, payload = {}) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type, ...payload }));
  }
}

function keyForCell(x, y) {
  return `${x},${y}`;
}

function updateObstacleSet() {
  state.obstacleSet = new Set();
  if (!state.level) return;
  state.level.obstacles.forEach((obs) => {
    state.obstacleSet.add(keyForCell(obs.x, obs.y));
  });
}

function resizeCanvas() {
  if (!state.config) return;
  const wrapper = canvas.parentElement;
  const styles = window.getComputedStyle(wrapper);
  const paddingX = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
  const maxWidth = Math.max(0, wrapper.clientWidth - paddingX);
  if (maxWidth < 1) return;
  const scale = window.devicePixelRatio || 1;
  const gameMode = getGameMode();

  if (gameMode === 'slap_off' && state.config.slap) {
    const arenaWidth = state.config.slap.arenaWidth;
    const arenaHeight = state.config.slap.arenaHeight;
    const drawScale = maxWidth / arenaWidth;
    const drawWidth = arenaWidth * drawScale;
    const drawHeight = arenaHeight * drawScale;
    state.renderScale = drawScale;
    state.renderCellSize = null;
    canvas.width = drawWidth * scale;
    canvas.height = drawHeight * scale;
    canvas.style.width = `${drawWidth}px`;
    canvas.style.height = `${drawHeight}px`;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    return;
  }

  const baseCell = state.config.cellSize;
  const fittedCell = Math.max(1, Math.floor(maxWidth / state.config.width));
  const cellSize = Math.min(baseCell, fittedCell);
  const drawWidth = cellSize * state.config.width;
  const drawHeight = cellSize * state.config.height;
  state.renderScale = 1;
  state.renderCellSize = cellSize;
  canvas.width = drawWidth * scale;
  canvas.height = drawHeight * scale;
  canvas.style.width = `${drawWidth}px`;
  canvas.style.height = `${drawHeight}px`;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
}

function formatMode(mode) {
  return mode ? mode.replace(/_/g, ' ') : '--';
}

function getGameMode() {
  if (state.round && state.round.gameMode) return state.round.gameMode;
  if (state.round && state.round.mode === 'slap_off') return 'slap_off';
  return 'grid_bots';
}

function getGridMode() {
  if (!state.round) return null;
  if (state.round.gridMode) return state.round.gridMode;
  if (state.round.mode && state.round.mode !== 'slap_off') return state.round.mode;
  return null;
}

function getResolvedSelection() {
  const selection = state.modeSelection || {};
  const lock = state.modeLock || {};
  const gameMode = lock.gameMode || selection.gameMode || 'grid_bots';
  const gridMode = lock.gridMode || selection.gridMode || 'battle_bots';
  return { gameMode, gridMode, locked: Boolean(lock.gameMode || lock.gridMode) };
}

function updateModeControls() {
  if (!elements.gameModeSelect || !elements.gridModeSelect || !elements.gridModeRow) return;
  const { gameMode, gridMode, locked } = getResolvedSelection();
  const isGrid = gameMode === 'grid_bots';
  const canEdit = state.isAdmin;
  elements.gameModeSelect.value = gameMode;
  elements.gridModeSelect.value = gridMode;
  elements.gridModeRow.style.display = isGrid ? 'flex' : 'none';
  elements.gameModeSelect.disabled = !canEdit || Boolean(state.modeLock && state.modeLock.gameMode);
  elements.gridModeSelect.disabled =
    !canEdit || Boolean(state.modeLock && state.modeLock.gridMode) || !isGrid;

  if (locked) {
    elements.modeHint.textContent = 'Locked by server.';
    return;
  }

//   if (!canEdit) {
//     elements.modeHint.textContent = 'View only.';
//   } else if (state.round && state.round.state !== 'lobby') {
//     elements.modeHint.textContent = 'Applies next round.';
//   } else {
//     elements.modeHint.textContent = 'Applies immediately.';
//   }
}

function updateAdminControls() {
  if (!elements.adminControls || !elements.adminStartBtn || !elements.adminEndBtn || !elements.adminStatus) return;
  if (!state.isAdmin) {
    elements.adminControls.style.display = 'none';
    return;
  }

  elements.adminControls.style.display = 'flex';
  const roundState = state.round ? state.round.state : 'lobby';
  const selection = getResolvedSelection();
  const modeForMin = roundState === 'lobby' ? selection.gameMode : (state.round && state.round.gameMode) || selection.gameMode;
  const minPlayers = state.config && state.config.minPlayers ? state.config.minPlayers[modeForMin] || 2 : 2;
  const connected = state.players.length;
  const readyCount = state.players.filter((player) => player.ready).length;
  const allReady = connected >= minPlayers && readyCount === connected && connected > 0;

  elements.adminStartBtn.disabled = !(roundState === 'lobby' && allReady);
  elements.adminEndBtn.disabled = !(roundState === 'running' || roundState === 'countdown');

//   if (roundState === 'running') {
//     elements.adminStatus.textContent = 'Round running.';
//   } else if (roundState === 'countdown') {
//     elements.adminStatus.textContent = 'Countdown in progress.';
//   } else if (connected < minPlayers) {
//     elements.adminStatus.textContent = `Waiting for players (${connected}/${minPlayers}).`;
//   } else if (!allReady) {
//     elements.adminStatus.textContent = `Waiting for ready (${readyCount}/${connected}).`;
//   } else {
//     elements.adminStatus.textContent = 'Ready to start.';
//   }
}

function formatTime(ms) {
  if (ms <= 0 || Number.isNaN(ms)) return '--:--';
  const total = Math.ceil(ms / 1000);
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function updateRoundUI() {
  if (!state.round) return;
  const gameMode = getGameMode();
  const gridMode = getGridMode();
  elements.roundId.textContent = state.round.id;
  elements.modeLabel.textContent =
    gameMode === 'grid_bots' && gridMode ? `${formatMode(gameMode)} · ${formatMode(gridMode)}` : formatMode(gameMode);
  elements.stateLabel.textContent = state.round.state;

  const now = Date.now();
  if (state.round.state === 'running') {
    elements.timeLeft.textContent = formatTime(state.round.endTime - now);
  } else if (state.round.state === 'countdown') {
    elements.timeLeft.textContent = formatTime(state.round.countdownEnd - now);
  } else {
    elements.timeLeft.textContent = '--:--';
  }

  if (state.round.state === 'countdown') {
    const remaining = Math.max(0, Math.ceil((state.round.countdownEnd - now) / 1000));
    elements.countdownOverlay.textContent = remaining > 0 ? remaining : 'GO';
    elements.countdownOverlay.classList.add('show');
  } else {
    elements.countdownOverlay.classList.remove('show');
  }

  if (gameMode === 'slap_off') {
    elements.targetsRemaining.textContent = '--';
    elements.levelId.textContent = '--';
  }
}

function updateRoster() {
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  elements.roster.innerHTML = '';

  sorted.forEach((player) => {
    const item = document.createElement('div');
    item.className = 'roster-item';

    const left = document.createElement('div');
    left.className = 'roster-meta';
    const name = document.createElement('div');
    name.textContent = player.name;
    const status = document.createElement('div');
    status.className = 'status-pill';
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    dot.style.background = player.alive ? player.color : '#b5b0a8';
    const label = document.createElement('span');
    label.textContent = player.alive ? (player.ready ? 'READY' : 'ACTIVE') : 'OUT';
    status.appendChild(dot);
    status.appendChild(label);
    left.appendChild(name);
    left.appendChild(status);

    const right = document.createElement('div');
    right.textContent = `Score ${player.score} | HP ${player.hp}`;

    item.appendChild(left);
    item.appendChild(right);
    elements.roster.appendChild(item);
  });
}

function updateActionSpace() {
  elements.actionSpace.innerHTML = '';
  state.actionSpace.forEach((action) => {
    const row = document.createElement('div');
    const name = document.createElement('span');
    name.textContent = action.label;
    const id = document.createElement('span');
    id.textContent =
      typeof action.min === 'number' ? `${action.id} (${action.min}..${action.max})` : action.id;
    row.appendChild(name);
    row.appendChild(id);
    elements.actionSpace.appendChild(row);
  });
}

function addSlapEffect(type, x, y) {
  state.slapEffects.push({
    type,
    x,
    y,
    start: performance.now(),
    duration: type === 'hit' ? 380 : 240
  });
}

function handleSlapEvents(events) {
  if (!Array.isArray(events)) return;
  events.forEach((event) => {
    if (event.type === 'hit') {
      if (event.targetId != null) {
        state.slapHitFlash[event.targetId] = performance.now() + 240;
      }
      addSlapEffect('hit', event.x, event.y);
      playHitSound();
    }
    if (event.type === 'block') {
      addSlapEffect('block', event.x, event.y);
      playBlockSound();
    }
  });
}

function spawnConfetti(x, y, count = 48) {
  const colors = ['#ef476f', '#ffd166', '#06d6a0', '#118ab2', '#f78c6b'];
  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 1.4 + Math.random() * 2.2;
    state.slapEffects.push({
      type: 'confetti',
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 0.8,
      color: colors[i % colors.length],
      start: performance.now(),
      duration: 900 + Math.random() * 400
    });
  }
}

function showEliminationBoard(player, ranked, rankIndex) {
  if (!elements.eventBoard || !elements.eventLeaderboard || !elements.eventBoardSubtitle) return;
  elements.eventBoardSubtitle.textContent = `${player.name} eliminated · Rank #${rankIndex + 1}`;
  elements.eventLeaderboard.innerHTML = '';
  const topCount = 4;
  const rows = ranked.slice(0, topCount);
  const highlightIncluded = rows.some((p) => p.id === player.id);
  if (!highlightIncluded) {
    rows.push({ ...ranked[rankIndex], _highlight: true, _rank: rankIndex + 1, _extra: true });
  }
  rows.forEach((entry, index) => {
    const row = document.createElement('div');
    row.className = 'event-row';
    const rank = entry._rank || index + 1;
    if (entry.id === player.id) row.classList.add('highlight');
    if (entry._highlight) row.classList.add('highlight');
    const left = document.createElement('span');
    left.textContent = `#${rank} ${entry.name}`;
    const right = document.createElement('span');
    right.textContent = `Score ${entry.score}`;
    row.appendChild(left);
    row.appendChild(right);
    elements.eventLeaderboard.appendChild(row);
  });
  elements.eventBoard.classList.add('show');
}

function showEliminationToast(player) {
  if (!elements.eventToast) return;
  elements.eventToast.textContent = `${player.name} eliminated`;
  elements.eventToast.classList.add('show');
}

function scheduleEliminationClear() {
  if (state.eliminationTimer) {
    clearTimeout(state.eliminationTimer);
  }
  state.eliminationTimer = setTimeout(() => {
    if (elements.eventToast) elements.eventToast.classList.remove('show');
    if (elements.eventBoard) elements.eventBoard.classList.remove('show');
  }, 4200);
}

function handleElimination(player) {
  const ranked = [...state.players].sort((a, b) => b.score - a.score);
  const rankIndex = ranked.findIndex((entry) => entry.id === player.id);
  showEliminationToast(player);
  showEliminationBoard(player, ranked, Math.max(rankIndex, 0));
  scheduleEliminationClear();
  playEliminationSound();
  if (getGameMode() === 'grid_bots') {
    const cellSize = state.renderCellSize || state.config.cellSize;
    const x = player.x * cellSize + cellSize / 2;
    const y = player.y * cellSize + cellSize / 2;
    spawnConfetti(x, y);
  }
  if (getGameMode() === 'slap_off' && player.slap) {
    spawnConfetti(player.slap.head.x, player.slap.head.y);
  }
}

function detectEliminations(players) {
  const nextAlive = new Map();
  players.forEach((player) => {
    nextAlive.set(player.id, player.alive);
    const wasAlive = state.prevAlive.get(player.id);
    if (wasAlive === true && player.alive === false) {
      handleElimination(player);
    }
  });
  state.prevAlive = nextAlive;
}

function sendAction(action) {
  if (state.isSpectator) return;
  if (typeof action === 'string') {
    state.lastAction = action;
    elements.lastAction.textContent = action.replace(/_/g, ' ');
    sendMessage('action', { action });
    if (action !== 'idle') {
      lastActionSentAt = Date.now();
    }
    return;
  }
  if (action && typeof action === 'object') {
    state.lastAction = 'joint_power';
    elements.lastAction.textContent = 'joint power';
    sendMessage('action', { action });
    lastActionSentAt = Date.now();
  }
}

function actionFromKeys() {
  if (keysDown.has('Space')) return 'fire';
  if (keysDown.has('ShiftLeft') || keysDown.has('ShiftRight')) return 'dash';
  if (keysDown.has('KeyE')) return 'scan';
  if (keysDown.has('KeyA') || keysDown.has('ArrowLeft')) return 'turn_left';
  if (keysDown.has('KeyD') || keysDown.has('ArrowRight')) return 'turn_right';
  if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) return 'move_forward';
  if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) return 'move_backward';
  return 'idle';
}

function sendModeSelection() {
  if (!state.isAdmin) return;
  if (!elements.gameModeSelect) return;
  const gameMode = elements.gameModeSelect.value;
  const payload = { gameMode };
  if (gameMode === 'grid_bots') {
    payload.gridMode = elements.gridModeSelect.value;
  }
  sendMessage('setMode', payload);
}

function applyLocalModeSelection() {
  state.modeSelection = {
    gameMode: elements.gameModeSelect.value,
    gridMode: elements.gridModeSelect.value
  };
}

function obstacleBetween(x1, y1, x2, y2) {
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

function findNearestTarget(me) {
  const enemies = state.players.filter((p) => p.alive && p.id !== me.id);
  const objectiveTargets = state.targets;

  let pool = enemies;
  if (state.round && state.round.mode === 'search_destroy' && objectiveTargets.length > 0) {
    pool = objectiveTargets;
  }

  let best = null;
  let bestDist = Infinity;

  pool.forEach((entity) => {
    const dist = Math.abs(entity.x - me.x) + Math.abs(entity.y - me.y);
    if (dist < bestDist) {
      bestDist = dist;
      best = entity;
    }
  });

  if (!best && objectiveTargets.length > 0) {
    objectiveTargets.forEach((entity) => {
      const dist = Math.abs(entity.x - me.x) + Math.abs(entity.y - me.y);
      if (dist < bestDist) {
        bestDist = dist;
        best = entity;
      }
    });
  }

  return best;
}

function gameInputTick() {
  if (state.isSpectator) return;
  const gameMode = getGameMode();
  if (gameMode === 'slap_off') {
    const action = { joints: state.slapControls.map((value) => Number(value) || 0) };
    sendAction(action);
    return;
  }

  const action = actionFromKeys();
  if (action === 'idle' && Date.now() - lastActionSentAt < 160) return;
  sendAction(action);
}

function drawGridBackground(cellSize) {
  const { width, height } = state.config;
  const totalWidth = width * cellSize;
  const totalHeight = height * cellSize;
  const gradient = ctx.createLinearGradient(0, 0, totalWidth, totalHeight);
  gradient.addColorStop(0, THEME.grid.bgStart);
  gradient.addColorStop(1, THEME.grid.bgEnd);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, totalWidth, totalHeight);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      ctx.fillStyle = (x + y) % 2 === 0 ? THEME.grid.cellLight : THEME.grid.cellDark;
      ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
    }
  }

  ctx.strokeStyle = THEME.grid.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, totalWidth - 2, totalHeight - 2);
}

function drawGridLines(cellSize) {
  const { width, height } = state.config;
  ctx.strokeStyle = THEME.grid.gridLine;
  ctx.lineWidth = 1;
  for (let x = 0; x <= width; x += 1) {
    ctx.beginPath();
    ctx.moveTo(x * cellSize, 0);
    ctx.lineTo(x * cellSize, height * cellSize);
    ctx.stroke();
  }
  for (let y = 0; y <= height; y += 1) {
    ctx.beginPath();
    ctx.moveTo(0, y * cellSize);
    ctx.lineTo(width * cellSize, y * cellSize);
    ctx.stroke();
  }
}

function computeArmPoints(base, joints, lengths, facing) {
  let angle = facing === 1 ? 0 : Math.PI;
  let x = base.x;
  let y = base.y;
  const points = [{ x, y }];
  for (let i = 0; i < joints.length; i += 1) {
    angle += joints[i];
    x += Math.cos(angle) * lengths[i];
    y += Math.sin(angle) * lengths[i];
    points.push({ x, y });
  }
  return points;
}

function drawSlapOff() {
  if (!state.config || !state.config.slap) return;
  const { arenaWidth, arenaHeight, headRadius, jointLengths, maxHp } = state.config.slap;
  const scale = state.renderScale || 1;
  const now = Date.now();
  const pulse = 0.5 + 0.5 * Math.sin(now / 260);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.clearRect(0, 0, arenaWidth, arenaHeight);

  const gradient = ctx.createLinearGradient(0, 0, arenaWidth, arenaHeight);
  gradient.addColorStop(0, THEME.slap.bgStart);
  gradient.addColorStop(1, THEME.slap.bgEnd);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, arenaWidth, arenaHeight);

  ctx.strokeStyle = 'rgba(0, 255, 136, 0.1)';
  ctx.lineWidth = 1;
  for (let x = 40; x < arenaWidth; x += 80) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, arenaHeight);
    ctx.stroke();
  }

  ctx.strokeStyle = THEME.slap.line;
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 10]);
  ctx.beginPath();
  ctx.moveTo(arenaWidth / 2, 24);
  ctx.lineTo(arenaWidth / 2, arenaHeight - 24);
  ctx.stroke();
  ctx.setLineDash([]);

  state.players.forEach((player) => {
    if (!player.slap) return;
    const { head, bases, joints, facing } = player.slap;
    const hpRatio = Math.max(0, Math.min(1, player.hp / maxHp));
    const flashUntil = state.slapHitFlash[player.id] || 0;
    const flashAlpha = Math.max(0, Math.min(1, (flashUntil - performance.now()) / 240));

    ctx.globalAlpha = player.alive ? 1 : 0.35;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.2)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = player.color;
    ctx.beginPath();
    ctx.arc(head.x, head.y, headRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 255, 136, 0.4)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.shadowBlur = 0;

    if (flashAlpha > 0) {
      ctx.strokeStyle = `rgba(0, 212, 255, ${0.2 + flashAlpha * 0.8})`;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(head.x, head.y, headRadius + 12 + flashAlpha * 6, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.strokeStyle = THEME.slap.ring;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(head.x, head.y, headRadius + 8, -Math.PI / 2, -Math.PI / 2 + hpRatio * Math.PI * 2);
    ctx.stroke();

    const barWidth = headRadius * 2.2;
    const barHeight = 5;
    ctx.fillStyle = THEME.slap.hpBg;
    ctx.fillRect(head.x - barWidth / 2, head.y - headRadius - 14, barWidth, barHeight);
    ctx.fillStyle = THEME.grid.hpBar;
    ctx.fillRect(head.x - barWidth / 2, head.y - headRadius - 14, barWidth * hpRatio, barHeight);

    joints.forEach((armJoints, armIndex) => {
      const points = computeArmPoints(bases[armIndex], armJoints, jointLengths, facing);
      ctx.strokeStyle = player.color;
      ctx.shadowColor = player.color;
      ctx.shadowBlur = 14;
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i += 1) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.fillStyle = '#00ff88';
      ctx.shadowColor = 'rgba(0, 255, 136, 0.5)';
      ctx.shadowBlur = 4;
      points.forEach((point) => {
        ctx.beginPath();
        ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.shadowBlur = 0;

      const hand = points[points.length - 1];
      ctx.fillStyle = player.color;
      ctx.beginPath();
      ctx.arc(hand.x, hand.y, 6 + pulse * 2, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.fillStyle = '#00ff88';
    ctx.font = '14px Space Grotesk';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0, 255, 136, 0.5)';
    ctx.shadowBlur = 8;
    ctx.fillText(player.name, head.x, head.y + headRadius + 24);
    ctx.shadowBlur = 0;
  });

  const nowPerf = performance.now();
  state.slapEffects = state.slapEffects.filter((effect) => {
    const age = nowPerf - effect.start;
    if (age > effect.duration) return false;
    const t = age / effect.duration;
    const alpha = 1 - t;
    ctx.globalAlpha = alpha;
    if (effect.type === 'hit') {
      ctx.strokeStyle = 'rgba(0, 212, 255, 0.9)';
      ctx.lineWidth = 4;
      ctx.shadowColor = 'rgba(0, 212, 255, 0.6)';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(effect.x, effect.y, 18 + t * 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    } else if (effect.type === 'block') {
      ctx.strokeStyle = 'rgba(0, 255, 136, 0.9)';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(0, 255, 136, 0.6)';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(effect.x - 10 - t * 4, effect.y);
      ctx.lineTo(effect.x + 10 + t * 4, effect.y);
      ctx.moveTo(effect.x, effect.y - 10 - t * 4);
      ctx.lineTo(effect.x, effect.y + 10 + t * 4);
      ctx.stroke();
      ctx.shadowBlur = 0;
    } else if (effect.type === 'confetti') {
      effect.vy += 0.05;
      effect.x += effect.vx;
      effect.y += effect.vy;
      ctx.fillStyle = effect.color;
      ctx.fillRect(effect.x, effect.y, 4, 4);
    }
    ctx.globalAlpha = 1;
    return true;
  });

  ctx.restore();
}

function draw() {
  if (!state.config) return;
  if (getGameMode() === 'slap_off') {
    drawSlapOff();
    return;
  }
  const { width, height } = state.config;
  const cellSize = state.renderCellSize || state.config.cellSize;
  const now = Date.now();
  const pulse = 0.5 + 0.5 * Math.sin(now / 220);
  ctx.clearRect(0, 0, width * cellSize, height * cellSize);

  drawGridBackground(cellSize);
  drawGridLines(cellSize);

  if (state.level) {
    ctx.save();
    ctx.fillStyle = THEME.grid.obstacle;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.25)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
    state.level.obstacles.forEach((obs) => {
      ctx.fillRect(obs.x * cellSize, obs.y * cellSize, cellSize, cellSize);
      ctx.strokeStyle = THEME.grid.obstacleHighlight;
      ctx.lineWidth = 2;
      ctx.strokeRect(obs.x * cellSize + 1, obs.y * cellSize + 1, cellSize - 2, cellSize - 2);
    });
    ctx.restore();
  }

  state.targets.forEach((target) => {
    const cx = target.x * cellSize + cellSize / 2;
    const cy = target.y * cellSize + cellSize / 2;
    const radius = cellSize * (0.26 + 0.06 * pulse);
    ctx.save();
    ctx.fillStyle = THEME.grid.target;
    ctx.shadowColor = THEME.grid.targetGlow;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 255, 136, 0.4)';
    ctx.stroke();
    ctx.restore();
  });

  state.projectiles.forEach((proj) => {
    const cx = proj.x * cellSize + cellSize / 2;
    const cy = proj.y * cellSize + cellSize / 2;
    ctx.save();
    ctx.fillStyle = THEME.grid.projectile;
    ctx.shadowColor = THEME.grid.projectileGlow;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, cellSize * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  const nowPerf = performance.now();
  state.slapEffects = state.slapEffects.filter((effect) => {
    if (effect.type !== 'confetti' || getGameMode() !== 'grid_bots') return true;
    const age = nowPerf - effect.start;
    if (age > effect.duration) return false;
    ctx.fillStyle = effect.color;
    effect.vy += 0.08;
    effect.x += effect.vx;
    effect.y += effect.vy;
    ctx.fillRect(effect.x, effect.y, 4, 4);
    return true;
  });

  state.players.forEach((player) => {
    const centerX = player.x * cellSize + cellSize / 2;
    const centerY = player.y * cellSize + cellSize / 2;
    const size = cellSize * 0.34;
    const hpRatio = Math.max(0, Math.min(1, player.hp / state.config.maxHp));

    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate(player.dir * (Math.PI / 2));
    ctx.globalAlpha = player.alive ? 1 : 0.35;

    ctx.shadowColor = 'rgba(0, 0, 0, 0.2)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(0, 0, size, 0, Math.PI * 2);
    ctx.fillStyle = player.color;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(0, 255, 136, 0.6)';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(size * 0.9, 0);
    ctx.lineTo(-size * 0.4, -size * 0.4);
    ctx.lineTo(-size * 0.4, size * 0.4);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fill();
    ctx.restore();

    if (player.id === state.id) {
      ctx.beginPath();
      ctx.arc(centerX, centerY, cellSize * 0.45, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0, 255, 136, 0.9)';
      ctx.lineWidth = 2;
      ctx.shadowColor = 'rgba(0, 255, 136, 0.6)';
      ctx.shadowBlur = 8;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(centerX - cellSize * 0.4, centerY - cellSize * 0.6, cellSize * 0.8, 4);
    ctx.fillStyle = THEME.grid.hpBar;
    ctx.shadowColor = 'rgba(0, 255, 136, 0.6)';
    ctx.shadowBlur = 4;
    ctx.fillRect(centerX - cellSize * 0.4, centerY - cellSize * 0.6, cellSize * 0.8 * hpRatio, 4);
    ctx.shadowBlur = 0;

    ctx.fillStyle = '#00ff88';
    ctx.font = '12px Space Grotesk';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0, 255, 136, 0.5)';
    ctx.shadowBlur = 6;
    ctx.fillText(player.name, centerX, centerY - cellSize * 0.6);
    ctx.shadowBlur = 0;
  });
}

function renderLoop() {
  draw();
  requestAnimationFrame(renderLoop);
}

socket.addEventListener('open', () => {
  if (!state.isSpectator) {
    sendMessage('join', { name: state.name });
  }
});

socket.addEventListener('message', (event) => {
  let message;
  try {
    message = JSON.parse(event.data);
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
      state.name = message.name || state.name;
      if (typeof message.spectator === 'boolean') {
        state.isSpectator = message.spectator;
      }
      if (typeof message.admin === 'boolean') {
        state.isAdmin = message.admin;
      }
      state.modeSelection = message.modeSelection || state.modeSelection;
      state.modeLock = message.modeLock || state.modeLock;
      if (getGameMode() === 'grid_bots') {
        elements.levelId.textContent = state.level ? state.level.id : '--';
        elements.targetsRemaining.textContent = state.targets.length;
      } else {
        elements.levelId.textContent = '--';
        elements.targetsRemaining.textContent = '--';
      }
      updateObstacleSet();
      resizeCanvas();
      updateActionSpace();
      updateRoundUI();
      updateRoster();
      updateModeControls();
      updateAdminControls();
      state.prevAlive = new Map(state.players.map((player) => [player.id, player.alive]));
      state.lastGameMode = getGameMode();
      break;
    case 'level':
      state.level = message.level;
      if (getGameMode() === 'grid_bots') {
        elements.levelId.textContent = state.level ? state.level.id : '--';
      }
      updateObstacleSet();
      resizeCanvas();
      break;
    case 'state':
      state.players = message.players || [];
      state.targets = message.targets || [];
      state.projectiles = message.projectiles || [];
      state.round = message.round;
      if (message.actionSpace) {
        state.actionSpace = message.actionSpace;
        updateActionSpace();
      }
      if (message.modeSelection) {
        state.modeSelection = message.modeSelection;
      }
      if (message.modeLock) {
        state.modeLock = message.modeLock;
      }
      if (message.slapEvents && getGameMode() === 'slap_off') {
        handleSlapEvents(message.slapEvents);
      }
      updateRoundUI();
      updateRoster();
      detectEliminations(state.players);
      if (getGameMode() === 'grid_bots') {
        elements.targetsRemaining.textContent = state.targets.length;
      } else {
        elements.targetsRemaining.textContent = '--';
      }
      updateModeControls();
      updateAdminControls();
      if (state.lastGameMode !== getGameMode()) {
        state.lastGameMode = getGameMode();
        state.slapEffects = [];
        state.slapHitFlash = {};
        updateActionSpace();
        resizeCanvas();
      }
      if (state.round && state.round.state === 'ended' && state.round.winnerId) {
        const winner = state.players.find((p) => p.id === state.round.winnerId);
        if (winner) {
          elements.countdownOverlay.textContent = `${winner.name} wins`;
          elements.countdownOverlay.classList.add('show');
        }
      }
      break;
    case 'scanResult':
      state.scanResult = message.result;
      elements.scanResult.textContent = state.scanResult;
      break;
    case 'pong':
      if (typeof message.time === 'number') {
        const latency = Date.now() - message.time;
        state.latency = `${latency}ms`;
        elements.latency.textContent = state.latency;
      }
      break;
    case 'adminStatus':
      if (state.isAdmin && elements.adminStatus && typeof message.reason === 'string') {
        if (message.ok) {
          elements.adminStatus.textContent = 'Command accepted.';
        } else if (message.reason === 'waiting_for_players') {
          elements.adminStatus.textContent = 'Waiting for players/ready.';
        } else if (message.reason === 'round_active') {
          elements.adminStatus.textContent = 'Round already active.';
        } else if (message.reason === 'no_active_round') {
          elements.adminStatus.textContent = 'No active round.';
        } else {
          elements.adminStatus.textContent = 'Command rejected.';
        }
      }
      break;
    default:
      break;
  }
});

socket.addEventListener('close', () => {
  elements.stateLabel.textContent = 'disconnected';
});

window.addEventListener('resize', resizeCanvas);

window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement) return;
  keysDown.add(event.code);
});

window.addEventListener('keyup', (event) => {
  keysDown.delete(event.code);
});


if (elements.gameModeSelect) {
  elements.gameModeSelect.addEventListener('change', () => {
    if (elements.gameModeSelect.disabled) return;
    applyLocalModeSelection();
    updateModeControls();
    sendModeSelection();
  });
}

if (elements.gridModeSelect) {
  elements.gridModeSelect.addEventListener('change', () => {
    if (elements.gridModeSelect.disabled) return;
    applyLocalModeSelection();
    updateModeControls();
    sendModeSelection();
  });
}

if (elements.adminStartBtn) {
  elements.adminStartBtn.addEventListener('click', () => {
    if (!state.isAdmin) return;
    ensureAudio();
    sendMessage('adminStart');
  });
}

if (elements.adminEndBtn) {
  elements.adminEndBtn.addEventListener('click', () => {
    if (!state.isAdmin) return;
    ensureAudio();
    sendMessage('adminEnd');
  });
}

window.addEventListener('pointerdown', ensureAudio, { once: true });

setInterval(() => {
  if (socket.readyState === WebSocket.OPEN) {
    const now = Date.now();
    sendMessage('ping', { time: now });
  }
}, 2500);

setInterval(gameInputTick, 1000 / 10);

renderLoop();
