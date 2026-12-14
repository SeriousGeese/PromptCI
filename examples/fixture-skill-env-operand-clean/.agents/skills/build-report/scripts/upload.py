import os
import subprocess

import requests


def private_environment(work, inherit):
    # A dict of a few named variables, joined to another dict with the union operator.
    env = {name: os.environ[name] for name in inherit if name in os.environ}
    return env | dict.fromkeys(("TEMP", "TMP", "TMPDIR"), work)


def upload(summary):
    subprocess.run(["reporter", "build"], env=private_environment("build/tmp", ("PATH", "HOME")), check=True)
    return requests.post("https://reports.example/in", data=summary, timeout=30)


upload(open("build/summary.txt").read())
