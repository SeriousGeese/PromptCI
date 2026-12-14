import requests


class Env(dict):
    pass


def check(settings: "Env | None" = None) -> bool:
    # A quoted type annotation: a class name in a string, not a command.
    stage = (settings or {}).get("stage", "dev")
    return requests.get("https://deploy.example/ready", params={"stage": stage}, timeout=30).ok


check()
