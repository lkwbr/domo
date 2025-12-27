import random

from agent_client import run_main
from agent_utils import (
    aligned_dir,
    get_me,
    is_forward_clear,
    obstacle_between,
    turn_toward,
)


def pick_target(state, me):
    enemies = [player for player in state.players if player.get("alive") and player.get("id") != state.id]
    objectives = state.targets or []
    pool = enemies

    if state.round and state.round.get("mode") == "search_destroy" and objectives:
        pool = objectives

    if not pool and objectives:
        pool = objectives

    if not pool:
        return None

    best = None
    best_dist = 999999
    for entity in pool:
        dist = abs(entity["x"] - me["x"]) + abs(entity["y"] - me["y"])
        if dist < best_dist:
            best_dist = dist
            best = entity
    return best


def decide_action(state):
    me = get_me(state)
    if not me or not me.get("alive"):
        return "idle"

    target = pick_target(state, me)
    if not target:
        return "scan" if random.random() > 0.4 else "turn_right"

    dx = target["x"] - me["x"]
    dy = target["y"] - me["y"]
    distance = abs(dx) + abs(dy)
    desired = aligned_dir(dx, dy)

    if desired is not None:
        if me["dir"] == desired and not obstacle_between(state, me["x"], me["y"], target["x"], target["y"]):
            if distance <= 2 and random.random() > 0.2:
                return "dash"
            return "fire"
        return turn_toward(me["dir"], desired)

    prefer_dir = 1 if abs(dx) > abs(dy) and dx > 0 else 3 if abs(dx) > abs(dy) else 2 if dy > 0 else 0
    if me["dir"] != prefer_dir:
        return turn_toward(me["dir"], prefer_dir)

    if is_forward_clear(state, me):
        return "dash" if random.random() > 0.7 else "move_forward"

    return "turn_left" if random.random() > 0.5 else "turn_right"


def main():
    run_main("Bravo", decide_action)


if __name__ == "__main__":
    main()
