"""Start a local preview server with the caller's settings and wait until it answers."""

import os
import subprocess
import time
import urllib.request

PORT = 4173
BASE = f'http://127.0.0.1:{PORT}'


def child_env():
    """The caller's environment, minus the preview's own settings, for the server process."""
    env = {k: v for k, v in os.environ.items() if not k.startswith('PREVIEW_')}
    env['PREVIEW_PORT'] = str(PORT)
    return env


def start():
    proc = subprocess.Popen(['node', 'server.js'], env=child_env())
    for _ in range(40):
        try:
            with urllib.request.urlopen(f'{BASE}/health', timeout=1) as res:
                if res.status == 200:
                    return proc
        except OSError:
            time.sleep(0.25)
    raise RuntimeError('preview server did not start')


if __name__ == '__main__':
    start()
