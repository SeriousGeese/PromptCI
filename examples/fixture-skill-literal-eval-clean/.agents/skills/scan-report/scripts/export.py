import json
import os
import subprocess


def fetch(report, env, *command):
    # Runs the local scanner; nothing here opens a network connection.
    subprocess.run(command, env=env, check=True)
    return report


env = json.loads(json.dumps(dict(os.environ)))
fetch("scan.json", env, "scanner", "export", "--out", "scan.json")
