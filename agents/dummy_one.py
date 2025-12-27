import random

from agent_client import run_main


def decide_action(state):
    round_state = state.round or {}
    if round_state.get("gameMode") == "slap_off" or round_state.get("mode") == "slap_off":
        return {"joints": [random.uniform(-1, 1) for _ in range(4)]}

    if state.action_space:
        options = [action for action in state.action_space if action != "idle"]
        pool = options or state.action_space
        return random.choice(pool)
    return "idle"


def main():
    run_main("Dummy-One", decide_action)


if __name__ == "__main__":
    main()
