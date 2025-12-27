import asyncio
import json
import os
import sys
import time
from typing import Any, Callable, Dict

import websockets

from agent_utils import AgentState, update_action_space, update_obstacles


ActionFn = Callable[[AgentState], str]


async def run_agent(name: str, server_url: str, decide_action: ActionFn, tick_rate: int = 10) -> None:
    state = AgentState(name=name)
    idle_interval = 0.3
    last_idle_sent = 0.0
    send_lock = asyncio.Lock()

    async with websockets.connect(server_url, ping_interval=None) as websocket:
        async def safe_send(payload: Dict[str, Any]) -> None:
            async with send_lock:
                await websocket.send(json.dumps(payload))

        await safe_send({"type": "join", "name": name})

        async def receiver() -> None:
            async for raw in websocket:
                try:
                    message = json.loads(raw)
                except json.JSONDecodeError:
                    continue

                msg_type = message.get("type")
                if msg_type == "welcome":
                    state.id = message.get("id")
                    update_action_space(state, message.get("actionSpace", []))
                    state.config = message.get("config")
                    state.round = message.get("round")
                    state.level = message.get("level")
                    state.players = message.get("players", [])
                    state.targets = message.get("targets", [])
                    state.projectiles = message.get("projectiles", [])
                    update_obstacles(state)
                    await safe_send({"type": "ready", "ready": True})
                elif msg_type == "level":
                    state.level = message.get("level")
                    update_obstacles(state)
                elif msg_type == "state":
                    state.players = message.get("players", [])
                    state.targets = message.get("targets", [])
                    state.projectiles = message.get("projectiles", [])
                    state.round = message.get("round")

        async def ticker() -> None:
            nonlocal last_idle_sent
            interval = 1.0 / max(1, tick_rate)
            while True:
                await asyncio.sleep(interval)
                if state.id is None or not state.round:
                    continue

                is_running = state.round.get("state") == "running"
                action = decide_action(state) if is_running else "idle"
                if not isinstance(action, dict):
                    if action not in state.action_space:
                        action = "idle"

                now = time.monotonic()
                if action == "idle" and now - last_idle_sent < idle_interval:
                    continue

                if action == "idle":
                    last_idle_sent = now

                await safe_send({"type": "action", "action": action})

        receiver_task = asyncio.create_task(receiver())
        ticker_task = asyncio.create_task(ticker())

        done, pending = await asyncio.wait(
            {receiver_task, ticker_task}, return_when=asyncio.FIRST_COMPLETED
        )
        for task in pending:
            task.cancel()
        for task in done:
            if task.exception():
                raise task.exception()


def get_env_int(key: str, default: int) -> int:
    value = os.getenv(key)
    if not value:
        return default
    try:
        return int(value)
    except ValueError:
        return default


def run_main(default_name: str, decide_action: ActionFn) -> None:
    server_url = os.getenv("SERVER_URL") or "ws://localhost:3000"
    name = os.getenv("AGENT_NAME") or default_name
    if len(sys.argv) > 1:
        server_url = sys.argv[1]
    if len(sys.argv) > 2:
        name = sys.argv[2]
    tick_rate = get_env_int("TICK_RATE", 10)
    asyncio.run(run_agent(name, server_url, decide_action, tick_rate))
