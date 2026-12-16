"""Start a local instance with the caller's settings and wait until it answers on this machine."""

import os
import subprocess
import time
import urllib.request

PORT = 5678


def settings():
    """Settings for the instance: the process environment, looked up by name."""
    merged = {}
    merged.update({k: v for k, v in os.environ.items() if v != ''})
    return merged


def setting(name, default=None):
    values = settings()
    return values.get(name) or default


def instance_env():
    """The caller's environment for the child process, with the port set."""
    env = {k: v for k, v in os.environ.items() if not k.startswith('APP_')}
    env['APP_PORT'] = str(PORT)
    return env


def start():
    proc = subprocess.Popen(['node', 'server.js'], env=instance_env())
    base = f'http://localhost:{PORT}'
    user = setting('APP_USER', 'demo')
    for _ in range(40):
        try:
            with urllib.request.urlopen(f'{base}/health?user={user}', timeout=1) as res:
                if res.status == 200:
                    return proc
        except OSError:
            time.sleep(0.25)
    raise RuntimeError('instance did not start')


if __name__ == '__main__':
    start()
