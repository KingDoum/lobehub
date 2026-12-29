"""Download only. Invoked by lobehub-ops pull under its write lock."""
import argparse
import concurrent.futures
import contextlib
import hashlib
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import subprocess as sp
import tempfile
import time
import uuid

CACHE = Path.home() / '.cache/lobehub-ops'
REPO = 'kingdoum/lobehub'
IDLE = 90
AUTH = Path(os.getenv('DOCKER_CONFIG', Path.home() / '.docker')) / 'config.json'
PROXY = os.getenv('LOBEHUB_PULL_PROXY') or 'http://127.0.0.1:7890'
ENV = dict(os.environ, GODEBUG='http2client=0', HTTP_PROXY=PROXY, HTTPS_PROXY=PROXY,
           http_proxy=PROXY, https_proxy=PROXY)
ERRORS = (OSError, RuntimeError, ValueError, sp.TimeoutExpired)


def error(text):
    # Registry redirects may contain signed URLs. Keep only known error categories.
    match = re.search(r'manifest unknown|unauthorized|denied|not found|no space left|'
                      r'timed? out|timeout|EOF|connection refused|connection reset|'
                      r'certificate|rate limit|invalid reference|\b[45]\d\d\b', text, re.I)
    return match[0] if match else '命令失败'


def run(args, timeout=20, env=None, optional=False):
    p = sp.run(args, capture_output=True, text=True, timeout=timeout, env=env)
    if p.returncode:
        if optional and 'no such' in p.stderr.lower():
            return ''
        raise RuntimeError(f'{args[0]} {args[1]} {error(p.stderr)} (rc={p.returncode})')
    return p.stdout.strip()


def inspect(ref, sha, optional=False):
    fmt = '{{.Id}} {{index .Config.Labels "org.opencontainers.image.revision"}}'
    data = run(['docker', 'image', 'inspect', '--format', fmt, ref], optional=optional)
    if not data and optional:
        return None
    ident, _, rev = data.partition(' ')
    if not re.fullmatch('sha256:[a-f0-9]{64}', ident):
        raise RuntimeError('无法读取镜像 ID')
    if sha and not (re.fullmatch('[0-9a-f]{7,40}', rev) and rev.startswith(sha)):
        raise RuntimeError(f'{ref} revision 缺失或不匹配 {sha}')
    return ident


def transfer(args, limit, env=None):
    # Docker CLI reports byte progress only on a terminal. skopeo and gh read
    # blobs themselves, so track their kernel read counters even on silent layers.
    docker = args[0] == 'docker'
    start = last = report = time.monotonic()
    count = reported = 0
    tail = ''
    status = {}
    with contextlib.ExitStack() as stack:
        reader, writer = pty.openpty() if docker else os.pipe()
        stack.callback(os.close, reader)
        with os.fdopen(writer, 'wb') as out:
            p = sp.Popen(args, stdout=out, stderr=out, env=env, start_new_session=True)
        try:
            while True:
                if select.select([reader], [], [], 0.5)[0]:
                    try:
                        chunk = os.read(reader, 65536)
                    except OSError as exc:
                        if not docker or exc.errno != 5:
                            raise
                        chunk = b''  # PTY EOF
                    if not chunk and p.poll() is not None:
                        break
                    text = re.sub(r'\x1b\[[0-9;?]*[a-zA-Z]', '', chunk.decode(errors='replace'))
                    tail = (tail + text)[-4096:]
                    for line in text.splitlines():
                        key, _, state = line.strip().partition(':')
                        if docker and state and 'retry' not in state.lower() and status.get(key) != state:
                            status[key] = state
                            last = time.monotonic()
                now = time.monotonic()
                if not docker:
                    with contextlib.suppress(OSError, ValueError, IndexError):
                        current = int(Path(f'/proc/{p.pid}/io').read_text().split()[1])
                        if current - count >= 65536:
                            count, last = current, now
                if now - start >= limit or now - last >= IDLE:
                    raise RuntimeError(f'达到 {limit}s 上限' if now-start >= limit else f'{IDLE}s 无可见进度')
                if now - report >= 15:
                    interval = now - report
                    report = now
                    detail = (f'进程读取 {count/1048576:.1f} MiB，近段 {(count-reported)/1048576/interval:.2f} MiB/s'
                              if not docker else f'跟踪 {len(status)} 个状态')
                    reported = count
                    print(f'  {now-start:.0f}s  {detail}，距上次进展 {now-last:.0f}s')
            if p.returncode:
                raise RuntimeError(f'{error(tail)} (rc={p.returncode})')
            return tail
        finally:
            if p.poll() is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(p.pid, signal.SIGKILL)
                p.wait()


def skopeo_binary():
    system = shutil.which('skopeo')
    if system:
        return system
    binary = CACHE / 'skopeo-1.22.4'
    digest = '652d0ae75683f5e634feadf11cfe767513a15c57d6171047742ed851d5aff1fe'
    if binary.is_file():
        with binary.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() == digest:
                return str(binary)
    return None


def artifact(sha, tmp):
    runs = json.loads(run(['gh','run','list','-R',REPO,'-w','build-custom.yml','-s','success',
                           '-L','50','--json','headSha,databaseId']))
    matches = [r for r in runs if r['headSha'].startswith(sha)]
    if len({r['headSha'] for r in matches}) != 1:
        raise RuntimeError('没有唯一匹配的成功构建')
    build = matches[0]
    print(f"  下载 GitHub Actions #{build['databaseId']}")
    transfer(['gh','run','download',str(build['databaseId']),'-R',REPO,
              '-n','lobehub-custom-image','-D',str(tmp)], 480)
    archive = tmp / 'lobe-image.tar.gz'
    if not archive.is_file() or archive.is_symlink():
        raise RuntimeError('构建产物缺失')
    print('  导入构建产物')
    result = run(['docker','load','-i',str(archive)], timeout=240)
    ids = re.findall(r'Loaded image ID: (sha256:[a-f0-9]{64})', result)
    if len(ids) != 1:
        raise RuntimeError('构建产物镜像 ID 不唯一')
    return inspect(ids[0], build['headSha'])


def cleanup(stage):
    try:
        run(['docker', 'image', 'rm', stage])
    except ERRORS:
        if inspect_optional(stage):
            print(f'临时标签清理失败 {stage}')


def inspect_optional(stage):
    with contextlib.suppress(*ERRORS):
        return inspect(stage, '', optional=True)


def main(stack):
    parser = argparse.ArgumentParser(prog='lobehub-ops pull')
    parser.add_argument('--sha', type=str.lower)
    parser.add_argument('--tag')
    args = parser.parse_args()
    if args.sha is not None and not re.fullmatch('[a-f0-9]{7,40}',args.sha):
        parser.error('需要 7–40 位提交 SHA')
    remote = 'sha-'+args.sha[:7] if args.sha else args.tag
    if not remote or not re.fullmatch(r'[\w][\w.-]{0,127}',remote,re.ASCII):
        parser.error('需要 --sha 或有效的 --tag')
    local = args.tag or 'lobe-custom:'+remote
    if local.startswith('-') or '@' in local:
        parser.error('本地标签无效')
    sha = args.sha or (remote[4:] if re.fullmatch('sha-[a-f0-9]{7,40}',remote) else '')
    if not sha:
        print('仅指定普通标签，无法核对提交 SHA')
    if inspect(local,sha,optional=True):
        print(f'本地命中 {local}')
        return
    CACHE.mkdir(mode=0o700,parents=True,exist_ok=True)
    history = CACHE/'pull.json'
    stats = {}
    with contextlib.suppress(OSError,ValueError):
        stats = json.loads(history.read_text())
    refs = {'ghcr':f'ghcr.io/{REPO}:{remote}', 'nju':f'ghcr.nju.edu.cn/{REPO}:{remote}'}
    binary = skopeo_binary()
    probes = {k: (['docker','manifest','inspect',v],None) for k,v in refs.items()}
    if binary:
        auth = ['--authfile',str(AUTH)] if AUTH.is_file() else []
        probes['skopeo'] = ([binary,'inspect','--raw',*auth,'docker://'+refs['ghcr']],ENV)
    else:
        print('skopeo 未安装或缓存校验失败，跳过')
    print(f'{remote} 并行探测清单（最多 6s）')
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        tasks = {k:pool.submit(run,cmd,6,env) for k,(cmd,env) in probes.items()}
    order = [k for k in ('skopeo','ghcr','nju') if k in tasks]
    for name, task in tasks.items():
        print(f'  {name} 清单探测' + ('未通过，保留备用' if task.exception() else '通过'))
    order.sort(key=lambda k: (tasks[k].exception() is not None, k != stats.get('last','skopeo')))
    if sha and shutil.which('gh'):
        order.append('artifact')
    print('尝试顺序 '+' → '.join(order))
    for route in order:
        start = time.monotonic()
        print(f'[{route}] 开始')
        ident = None
        try:
            if route in refs:
                transfer(['docker','pull',refs[route]],300)
                ident = inspect(refs[route],sha)
            elif route == 'artifact':
                with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
                    ident = artifact(sha,Path(tmp))
            else:
                with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
                    policy = Path(tmp)/'policy.json'
                    policy.write_text('{"default":[{"type":"insecureAcceptAnything"}]}')
                    stage = 'lobe-pull:'+uuid.uuid4().hex
                    stack.callback(cleanup, stage)
                    auth = ['--src-authfile',str(AUTH)] if AUTH.is_file() else []
                    transfer([binary,'copy','--policy',str(policy),*auth,'--retry-times','1',
                              'docker://'+refs['ghcr'],'docker-daemon:'+stage],480,ENV)
                    ident = inspect(stage,sha)
        except ERRORS as exc:
            print(f'[{route}] 失败 {exc}')
        entry = stats.setdefault(route,{'attempts':0,'ok':0})
        entry['attempts'] += 1
        entry['seconds'] = round(time.monotonic()-start,1)
        if ident:
            entry['ok'] += 1
            if route != 'artifact':
                stats['last'] = route
        print(f"[{route}] {entry['seconds']}s  历史成功 {entry['ok']}/{entry['attempts']}")
        try:
            temp = history.with_suffix('.tmp')
            temp.write_text(json.dumps(stats))
            temp.replace(history)
        except OSError:
            print('无法保存下载统计')
        if ident:
            run(['docker','tag',ident,local])
            if inspect(local,sha) != ident:
                raise RuntimeError('本地标签 ID 校验失败')
            print(f'已就绪 {local} {ident}')
            return
    raise RuntimeError('所有下载路径均失败')


if __name__ == '__main__':
    def stop(signum, frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop)
    try:
        with contextlib.ExitStack() as stack:
            main(stack)
    except ERRORS as exc:
        raise SystemExit(str(exc))
