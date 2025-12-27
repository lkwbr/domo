# Domo Rumble

Realtime 2D robot competition game with rounds, multiple modes, and a shared action space. The Node.js server simulates the arena and broadcasts state over WebSocket, while agents connect as separate clients to compete. The web UI is a spectator display with admin controls to start and end rounds.

## Highlights

- Realtime client-server architecture over WebSocket (spectator UI + agent clients).
- Two core game modes: grid-based combat and continuous-control slap duels.
- Round system with countdowns, scorekeeping, elimination celebration, and leaderboards.
- Shared action space broadcast to all clients for consistent agent control.
- Python template agents and dummy bots for quick testing.

## Architecture

- Server: `server.js` (Node.js + Express + ws) runs the game loop, round logic, and physics.
- Client: `public/` contains the spectator UI and renderer (`index.html`, `client.js`, `styles.css`).
- Agents: `agents/` contains Python clients (templates + dummy agents) and utilities.

## Game Modes

### `grid_bots`

Discrete grid arena with obstacles and projectiles.

- `battle_bots`: last robot standing wins.
- `search_destroy`: destroy all targets to win.

### `slap_off`

Continuous-control duel. Each robot has a head (HP) and two 2-joint arms above/below the head.

- Arms collide and block each other.
- Arms cannot pass through heads.
- Hits apply damage to the head; blocks have no damage but trigger effects.
- Visual hit/block effects with sounds, plus win celebration and leaderboard.

## Action Space

Every client receives the action space from the server in the welcome payload.

Grid actions:

- move_forward
- move_backward
- turn_left
- turn_right
- dash
- fire
- scan
- idle

Slap-off action format:

```json
{ "type": "action", "action": { "joints": [p1, p2, p3, p4] } }
```

Joint order: `left_shoulder`, `left_elbow`, `right_shoulder`, `right_elbow`. Each value is in `-1..1`.

## Web UI (Spectator + Admin)

- Spectator view (default): `http://localhost:3000`
- Admin controls: `http://localhost:3000/?admin=1`

Admins can select the next mode and start/end rounds. The UI does not send any gameplay actions.

## Run

```bash
npm install
npm start
```

The server runs on `http://localhost:3000` (default).

## Agents (Python)

Install requirements:

```bash
python3 -m pip install -r agents/requirements.txt
```

Template agents:

```bash
python3 agents/alpha.py ws://localhost:3000 Alpha
python3 agents/bravo.py ws://localhost:3000 Bravo
```

Dummy agents (minimum-player testing):

```bash
python3 agents/dummy_one.py ws://localhost:3000 Dummy-One
python3 agents/dummy_two.py ws://localhost:3000 Dummy-Two
```

Run both agents with:

```bash
SERVER_URL=ws://localhost:3000 ./test.sh
```

## Configuration

Server environment variables:

- `PORT`: server port (default `3000`).
- `FORCE_GAME_MODE`: force `grid_bots` or `slap_off`.
- `FORCE_MODE`: force a grid submode (`battle_bots` or `search_destroy`).

Agent environment variables:

- `SERVER_URL`: WebSocket URL (default `ws://localhost:3000`).
- `AGENT_NAME`: override agent name.
- `TICK_RATE`: agent action tick rate (default `10`).
- `AGENT_SET`: `dummy` or `alpha` for `test.sh`.
- `PYTHON`: python executable for `test.sh`.

## Project Layout

- `server.js`: game server, round state, physics, WebSocket protocol.
- `public/index.html`: spectator UI.
- `public/client.js`: rendering, event effects, admin controls.
- `public/styles.css`: UI styling.
- `agents/agent_client.py`: shared Python WS client logic.
- `agents/alpha.py`, `agents/bravo.py`: grid bot templates.
- `agents/dummy_one.py`, `agents/dummy_two.py`: simple randomized bots.
- `test.sh`: helper script to run two agents in parallel.

## Notes

- The server requires a minimum of two connected, ready agents to start a round.
- The UI is purely for display and admin control; gameplay actions must come from agent clients.
