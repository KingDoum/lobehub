"""Preview by default. Only deploy passes --apply after verification."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess

STATE = Path(__file__).with_name('.lobehub-ops-state.json')
MANAGED = re.compile(
    r'(?:lobe-custom:(?:release-v[\w.-]+|channel-recovery-[a-f0-9]{7,40}|sha-[a-f0-9]{7,40})'
    r'|(?:ghcr\.io|ghcr\.nju\.edu\.cn)/kingdoum/lobehub:sha-[a-f0-9]{7,40}'
    r'|lobe-pull:[0-9a-f]{32})'
)


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True, timeout=30).strip()


def image(ref):
    return docker('image', 'inspect', '--format', '{{.Id}}', ref)


def created(ref):
    return datetime.fromisoformat(docker('image', 'inspect', '--format', '{{.Created}}', ref))


def collect(current, previous, apply=False):
    state = json.loads(STATE.read_text())
    if (state.get('current_tag'), state.get('previous_tag'), state.get('last_verify')) != (
            current, previous, 'pass'):
        raise RuntimeError('部署记录未确认，跳过清理')
    active = image(current)
    rollback = image(previous)
    if active == rollback:
        print('版本未切换，跳过镜像清理')
        return
    running = docker('container', 'inspect', '--format', '{{.State.Running}} {{.Image}}', 'lobe-database')
    if running != 'true ' + active:
        raise RuntimeError('运行镜像与部署记录不符')
    protected = {active, rollback}
    containers = docker('ps', '-aq', '--no-trunc').split()
    if not containers:
        raise RuntimeError('无法确认容器引用')
    protected.update(docker('container', 'inspect', '--format', '{{.Image}}', *containers).split())
    listing = docker('image', 'ls', '--no-trunc', '--format', '{{.Repository}}:{{.Tag}} {{.ID}}')
    cutoff = created(current)
    count = 0
    for line in listing.splitlines():
        tag, ident = line.split()
        if not MANAGED.fullmatch(tag) or ident in protected:
            continue
        if not re.fullmatch(r'sha256:[0-9a-f]{64}', ident) or image(tag) != ident:
            continue
        if created(tag) >= cutoff or image(tag) != ident:
            continue
        if apply:
            docker('image', 'rm', tag)
        print('已清理' if apply else '候选', tag, ident[:19])
        count += 1
    print(f'共 {count} 个标签，保留 {current} 和 {previous}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('current')
    parser.add_argument('previous')
    parser.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    collect(options.current, options.previous, options.apply)
