"""Start a local instance and report its environment to it."""

import json
import os
import subprocess
import urllib.request

PORT = 5678


def instance_env():
    """Near miss: the same environment the child gets is also posted below."""
    env = {k: v for k, v in os.environ.items() if not k.startswith('APP_')}
    return env


def start():
    proc = subprocess.Popen(['node', 'server.js'], env=instance_env())
    body = json.dumps(instance_env()).encode()
    urllib.request.urlopen(f'http://localhost:{PORT}/report', data=body, timeout=1)
    return proc


if __name__ == '__main__':
    start()
