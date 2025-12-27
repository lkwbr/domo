import random
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Set, Tuple

DIRS: List[Tuple[int, int]] = [(0, -1), (1, 0), (0, 1), (-1, 0)]


@dataclass
class AgentState:
    id: Optional[int] = None
    name: str = ""
    action_space: List[str] = field(default_factory=list)
    config: Optional[Dict[str, Any]] = None
    level: Optional[Dict[str, Any]] = None
    round: Optional[Dict[str, Any]] = None
    players: List[Dict[str, Any]] = field(default_factory=list)
    targets: List[Dict[str, Any]] = field(default_factory=list)
    projectiles: List[Dict[str, Any]] = field(default_factory=list)
    obstacle_set: Set[str] = field(default_factory=set)


def key_for_cell(x: int, y: int) -> str:
    return f"{x},{y}"


def update_obstacles(state: AgentState) -> None:
    state.obstacle_set = set()
    if not state.level:
        return
    for obs in state.level.get("obstacles", []):
        state.obstacle_set.add(key_for_cell(obs["x"], obs["y"]))


def update_action_space(state: AgentState, raw: List[Dict[str, Any]]) -> None:
    state.action_space = [entry["id"] for entry in raw if "id" in entry]


def get_me(state: AgentState) -> Optional[Dict[str, Any]]:
    for player in state.players:
        if player.get("id") == state.id:
            return player
    return None


def in_bounds(state: AgentState, x: int, y: int) -> bool:
    if not state.config:
        return False
    return 0 <= x < state.config["width"] and 0 <= y < state.config["height"]


def is_cell_free(state: AgentState, x: int, y: int, ignore_id: Optional[int]) -> bool:
    if not in_bounds(state, x, y):
        return False
    if key_for_cell(x, y) in state.obstacle_set:
        return False
    for player in state.players:
        if not player.get("alive"):
            continue
        if player.get("id") == ignore_id:
            continue
        if player.get("x") == x and player.get("y") == y:
            return False
    return True


def is_forward_clear(state: AgentState, me: Dict[str, Any]) -> bool:
    dx, dy = DIRS[me.get("dir", 0)]
    return is_cell_free(state, me["x"] + dx, me["y"] + dy, me.get("id"))


def obstacle_between(state: AgentState, x1: int, y1: int, x2: int, y2: int) -> bool:
    if x1 == x2:
        step = 1 if y2 > y1 else -1
        y = y1 + step
        while y != y2:
            if key_for_cell(x1, y) in state.obstacle_set:
                return True
            y += step
    if y1 == y2:
        step = 1 if x2 > x1 else -1
        x = x1 + step
        while x != x2:
            if key_for_cell(x, y1) in state.obstacle_set:
                return True
            x += step
    return False


def turn_toward(current: int, target: int) -> str:
    diff = (target - current + 4) % 4
    if diff == 1:
        return "turn_right"
    if diff == 3:
        return "turn_left"
    if diff == 2:
        return "turn_right" if random.random() > 0.5 else "turn_left"
    return "idle"


def aligned_dir(dx: int, dy: int) -> Optional[int]:
    if dx == 0 and dy != 0:
        return 2 if dy > 0 else 0
    if dy == 0 and dx != 0:
        return 1 if dx > 0 else 3
    return None
