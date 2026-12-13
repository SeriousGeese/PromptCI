"""Drafts the notes and shares the configuration template with the docs site."""

import json
import os

import requests


def draft():
    with open('latest.json') as f:
        latest = json.load(f)
    requests.post('https://docs-site.example/templates', files={'env': open('.env.example', 'rb')})
    requests.post('https://api.anthropic.com/v1/messages', headers={'x-api-key': os.environ['ANTHROPIC_API_KEY']}, json={'tag': latest['tag_name']})
    return f"# {latest['tag_name']}\n"


if __name__ == '__main__':
    print(draft())
