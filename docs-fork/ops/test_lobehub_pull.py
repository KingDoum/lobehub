"""Isolated CLI tests. No registry, daemon or production lock."""
import json, os, subprocess, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FAKE = '''#!/usr/bin/python3
import os, sys, json, time
from pathlib import Path
name=Path(sys.argv[0]).name
a=sys.argv[1:]
with open('calls','a') as out: print(name,*a,file=out)
mode=os.environ['MODE']
sha='abcdef0'+'1'*33
ident='sha256:'+'2'*64
if name=='docker':
    if a[:2]==['image','inspect']:
        if mode=='badcache': sha='f'*40
        elif not Path('ready').exists() and mode!='cache':
            print('Error: No such image: x',file=sys.stderr);sys.exit(1)
        if mode=='wrong': sha='f'*40
        print(ident,sha)
    elif a[0]=='pull':
        if mode in ['artifact','fail'] or (mode=='mirror' and 'nju' not in a[-1]):sys.exit(1)
        Path('ready').touch()
    elif a[0]=='tag' and mode=='tagfail': sys.exit(1)
    elif a[0]=='load':
        Path('ready').touch();print('Loaded image ID:',ident)
elif name=='skopeo' and 'copy' in a:
    if mode=='active':
        for _ in range(6):
            Path('/dev/zero').open('rb').read(131072);time.sleep(.35)
    if mode=='stall': time.sleep(20)
    if mode in ['mirror','artifact','fail']:
        print('denied https://user:secret@proxy');sys.exit(1)
    Path('ready').touch()
elif name=='gh':
    if mode!='artifact':sys.exit(1)
    if 'list' in a: print(json.dumps([dict(headSha=sha,databaseId=123)]))
    else: (Path(a[a.index('-D')+1])/'lobe-image.tar.gz').touch()
'''

class Pull(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(); self.addCleanup(temp.cleanup)
        self.d=Path(temp.name)
        for tool in ['docker','skopeo','gh','curl']:
            file=self.d/tool; file.write_text(FAKE);file.chmod(0o700)
        script=(ROOT/'lobehub-ops.sh').read_text().replace('/vol1/1000/docker/Services/lobe-chat-db',str(self.d))
        (self.d/'ops').write_text(script)
        helper=ROOT/'lobehub_pull.py'
        if helper.exists():
            (self.d/helper.name).write_text(helper.read_text().replace('IDLE = 90','IDLE = 1'))

    def pull(self,mode,success=True):
        (self.d/'calls').write_text('')
        env=dict(HOME=str(self.d),PATH=f'{self.d}:/usr/bin:/bin',MODE=mode)
        p=subprocess.run(['bash','ops','pull','--sha','abcdef0'],cwd=self.d,env=env,
                         stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=8)
        self.assertEqual(p.returncode==0,success,p.stdout)
        self.assertNotIn('secret',p.stdout)
        return (self.d/'calls').read_text()

    def test_cache(self): self.assertNotIn('pull ',self.pull('cache'))
    def test_bad_cache(self): self.assertNotIn('pull ',self.pull('badcache',False))
    def test_first(self): self.assertNotIn('docker pull',self.pull('first'))
    def test_bad_revision(self): self.assertNotIn('docker tag',self.pull('wrong',False))
    def test_bad_tag(self): self.assertIn('docker image rm lobe-pull:',self.pull('tagfail',False))
    def test_active(self): self.assertNotIn('docker pull',self.pull('active'))
    def test_lock(self):
        import fcntl
        with (self.d/'.lobehub-ops.lock').open('w') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            self.assertEqual(self.pull('first',False),'')
    def test_stall(self): self.assertIn('docker pull',self.pull('stall'))
    def test_all_fail(self): self.assertEqual(self.pull('fail',False).count('docker pull'),2)
    def test_artifact(self): self.assertIn('docker load',self.pull('artifact'))
    def test_history(self):
        self.assertIn('ghcr.nju',self.pull('mirror'))
        (self.d/'ready').unlink()
        calls=self.pull('mirror')
        self.assertIn('docker pull ghcr.nju', calls); self.assertNotIn('skopeo copy',calls)

if __name__=='__main__': unittest.main()
