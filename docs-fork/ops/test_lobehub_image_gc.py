import unittest
from unittest.mock import patch, Mock
import json
import lobehub_image_gc as gc


class Cleanup(unittest.TestCase):
    def setUp(self):
        self.removed = []
        self.state = dict(current_tag='new', previous_tag='old', last_verify='pass')
        self.tags = {'new':'a', 'old':'b', 'lobe-custom:sha-aaaaaaa':'a',
                     'lobe-custom:release-v2.3.9-old':'b', 'lobe-custom:sha-ccccccc':'c',
                     'ghcr.io/kingdoum/lobehub:sha-ddddddd':'d', 'unrelated:sha-eeeeeee':'e',
                     'lobe-custom:sha-ffffff0':'f'}
        self.docker = patch.object(gc,'docker',side_effect=self.fake)
        self.docker.start(); self.addCleanup(self.docker.stop)
        state = Mock(); state.read_text.side_effect=lambda: json.dumps(self.state)
        stub=patch.object(gc,'STATE',state); stub.start(); self.addCleanup(stub.stop)

    def fake(self,*args):
        def ident(c): return 'sha256:'+c*64
        if args[0]=='ps': return 'one two'
        if args[0]=='container':
            if args[-1]=='lobe-database': return 'true '+ident('a')
            return ident('a')+'\n'+ident('c')
        if args[1]=='ls': return '\n'.join(k+' '+ident(v) for k,v in self.tags.items())
        if args[1]=='rm': self.removed.append(args[-1]); return ''
        if args[-2]=='{{.Created}}': return '2026-11-02T00:00:00Z' if self.tags[args[-1]]=='f' else '2026-11-01T12:00:00Z' if args[-1]=='new' else '2026-11-01T00:00:00Z'
        return ident(self.tags[args[-1]])

    def test_scope(self):
        gc.collect('new','old',True)
        self.assertEqual(self.removed,['ghcr.io/kingdoum/lobehub:sha-ddddddd'])

    def test_preview(self):
        gc.collect('new','old'); self.assertFalse(self.removed)

    def test_failure(self):
        self.state['last_verify']='fail'
        with self.assertRaises(RuntimeError): gc.collect('new','old',True)
        self.assertFalse(self.removed)

    def test_wrong_running(self):
        self.tags['new']='d'
        with self.assertRaises(RuntimeError): gc.collect('new','old',True)
        self.assertFalse(self.removed)
