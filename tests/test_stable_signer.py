import hashlib
import importlib.util
import json
import shutil
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'ci/stable_signer.py'


class StableSignerTests(unittest.TestCase):
    def load_gate(self):
        spec = importlib.util.spec_from_file_location('stable_signer', SCRIPT)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def fixture(self, root):
        (root / 'javascript').mkdir()
        js = b'module.exports={manifest:{id:"openwhispr",version:"0.1.10:1",images:{}}}\n'
        (root / 'javascript/index.js').write_bytes(js)
        executable = shutil.which('node')
        assert executable is not None
        node = Path(executable).resolve()
        return node, {
            'repository': 'bitcoinRph/openwhispr-startos',
            'packageId': 'openwhispr',
            'version': '0.1.10:1',
            'bundle': {'index.js': {'sha256': hashlib.sha256(js).hexdigest(), 'size': len(js)}},
            'manifest': {'id': 'openwhispr', 'version': '0.1.10:1', 'images': {}},
            'nodeSHA256': hashlib.sha256(node.read_bytes()).hexdigest(),
            'bundleInputsSHA256': hashlib.sha256(b'[]').hexdigest(),
            'gitlinks': {},
        }

    def test_build_accepts_reviewed_bytes_but_rejects_bundle_substitution(self):
        gate = self.load_gate()
        self.assertTrue(callable(getattr(gate, 'verify_build', None)), 'reviewed bundle verifier is missing')
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            node, contract = self.fixture(root)
            gate.verify_build(root, contract, node)
            (root / 'javascript/index.js').write_text('module.exports={manifest:{id:"substituted"}}')
            with self.assertRaisesRegex(gate.GateError, 'bundle mismatch'):
                gate.verify_build(root, contract, node)

    def test_full_manifest_comparison_preserves_json_types(self):
        gate = self.load_gate()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            node, contract = self.fixture(root)
            contract['manifest']['nestedRuntime'] = False
            js = b'module.exports={manifest:{id:"openwhispr",version:"0.1.10:1",images:{},nestedRuntime:0}}\n'
            (root / 'javascript/index.js').write_bytes(js)
            contract['bundle']['index.js'] = {'sha256': hashlib.sha256(js).hexdigest(), 'size': len(js)}
            with self.assertRaisesRegex(gate.GateError, 'full manifest mismatch'):
                gate.verify_build(root, contract, node)

    def test_preparation_requires_exact_clean_commit_and_emits_hold(self):
        gate = self.load_gate()
        self.assertTrue(callable(getattr(gate, 'prepare', None)), 'immutable no-secret prepare entry point is missing')
        with tempfile.TemporaryDirectory() as temp:
            parent = Path(temp)
            root = parent / 'package'
            root.mkdir()
            node, contract = self.fixture(root)
            (root / '.gitignore').write_text('javascript/\n')
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            subprocess.run(['git', '-C', str(root), 'add', '.gitignore'], check=True)
            subprocess.run(['git', '-C', str(root), '-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid',
                            'commit', '-qm', 'fixture'], check=True)
            sha = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
            output = parent / 'prepared'
            gate.prepare(root, contract, node, sha, output)
            evidence = json.loads((output / 'prepared.json').read_text())
            self.assertIs(evidence['publishable'], False)
            self.assertEqual(evidence['releaseStatus'], 'HOLD')
            self.assertEqual(evidence['sourceCommit'], sha)
            self.assertEqual(set(evidence['nativeQaNotPerformed']), {'x86_64', 'aarch64'})
            self.assertTrue((output / 'NATIVE-QA-NOT-PERFORMED.txt').is_file())
            with self.assertRaisesRegex(gate.GateError, 'source commit mismatch'):
                gate.prepare(root, contract, node, '0' * 40, parent / 'wrong-sha')
            self.assertFalse((parent / 'wrong-sha').exists())
            (root / '.gitignore').write_text('changed\n')
            with self.assertRaisesRegex(gate.GateError, 'source checkout is dirty'):
                gate.prepare(root, contract, node, sha, parent / 'dirty')
            self.assertFalse((parent / 'dirty').exists())

    def test_unchanged_bundle_cannot_authorize_changed_source_inputs(self):
        gate = self.load_gate()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            node, contract = self.fixture(root)
            gate.verify_build(root, contract, node)
            (root / 'startos').mkdir()
            (root / 'startos/injected.ts').write_text('export const injected = true\n')
            with self.assertRaisesRegex(gate.GateError, 'bundle input pin mismatch'):
                gate.verify_build(root, contract, node)

    def test_preparation_refuses_uninitialized_gitlink(self):
        gate = self.load_gate()
        with tempfile.TemporaryDirectory() as temp:
            parent = Path(temp)
            root = parent / 'package'
            root.mkdir()
            node, contract = self.fixture(root)
            (root / '.gitignore').write_text('javascript/\n')
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            subprocess.run(['git', '-C', str(root), 'add', '.gitignore'], check=True)
            commit = ['git', '-C', str(root), '-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']
            subprocess.run(commit, check=True)
            target = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
            contract['gitlinks'] = {'diction': target}
            subprocess.run(['git', '-C', str(root), 'update-index', '--add', '--cacheinfo', f'160000,{target},diction'], check=True)
            subprocess.run(commit, check=True)
            (root / 'diction').mkdir()
            sha = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
            with self.assertRaisesRegex(gate.GateError, 'gitlink checkout mismatch'):
                gate.prepare(root, contract, node, sha, parent / 'prepared')
            self.assertFalse((parent / 'prepared').exists())

    def test_release_gate_reports_hold_without_accepting_override_flags(self):
        result = subprocess.run([sys.executable, '-I', '-S', '-B', str(SCRIPT), 'release-gate'],
                                text=True, capture_output=True, timeout=10, cwd=ROOT)
        self.assertEqual(result.returncode, 3, 'release gate must report an explicit nonpublishable HOLD')
        report = json.loads(result.stdout)
        self.assertIs(report['publishable'], False)
        self.assertEqual(report['releaseStatus'], 'HOLD')
        # Owner decision 2026-12-11: one shared "Satoshi" publisher identity for
        # openwhispr/excalidraw/hyperframes supersedes the per-repository choice.
        self.assertEqual(report['publisherRawPublicKeySHA256'],
                         '1275c4ddc07dcbb0b7f279a94d2474f2ed7eb7a71fbd7f2e1f4794f3aac5a107')
        self.assertEqual((report['signerMode'], report['signerLabel']), ('shared', 'Satoshi'))
        self.assertEqual(set(report['sharedSignerPackages']), {'openwhispr', 'excalidraw', 'hyperframes'})
        self.assertIn('REAL_KEY_RESIGN_NOT_PERFORMED', report['blockers'])
        self.assertIn('X86_64_NATIVE_QA_NOT_PERFORMED', report['blockers'])
        self.assertNotIn('REVIEWED_BUNDLE_CONTRACT_NOT_CAPTURED', report['blockers'])
        override = subprocess.run([sys.executable, '-I', '-S', '-B', str(SCRIPT), 'release-gate', '--publish'],
                                  text=True, capture_output=True, timeout=10, cwd=ROOT)
        self.assertEqual(override.returncode, 2)

    # Characterization controls for the bounded reader already used by verification.
    def test_reader_success_reaps_direct_child(self):
        gate = self.load_gate()
        with tempfile.TemporaryDirectory() as temp:
            raw = gate.bounded_run([sys.executable, '-I', '-S', '-c', 'import os; print(os.getpid())'], temp)
            self.assertFalse(Path('/proc', raw.decode().strip()).exists())

    def test_reader_rejects_nonzero_and_output_overflow(self):
        gate = self.load_gate()
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(gate.GateError, 'nonzero'):
                gate.bounded_run([sys.executable, '-I', '-S', '-c', 'raise SystemExit(7)'], temp)
            with self.assertRaisesRegex(gate.GateError, 'output limit'):
                gate.bounded_run([sys.executable, '-I', '-S', '-c', 'print("x"*4096)'], temp, limit=32)

    def test_reader_deadline_kills_retained_pipe_descendant(self):
        gate = self.load_gate()
        with tempfile.TemporaryDirectory() as temp:
            program = ('import os,time,pathlib; pid=os.fork(); '
                       'pathlib.Path("pid").write_text(str(pid)) if pid else None; '
                       'time.sleep(30) if not pid else None')
            with self.assertRaisesRegex(gate.GateError, 'deadline'):
                gate.bounded_run([sys.executable, '-I', '-S', '-c', program], temp, timeout=0.5)
            pid = (Path(temp) / 'pid').read_text()
            stat = Path('/proc') / pid / 'stat'
            if stat.exists():
                self.assertEqual(stat.read_text().split()[2], 'Z', 'reader left a live descendant')

    def test_preflight_refuses_nearer_and_ancestor_workspace_markers(self):
        gate = self.load_gate()
        with tempfile.TemporaryDirectory() as temp:
            parent = Path(temp)
            root = parent / 'package'
            root.mkdir()
            gate.preflight(root, {})
            for directory in (root, parent):
                marker = directory / '.startos'
                marker.mkdir()
                # An empty inert stand-in, not a generated or loaded key.
                (marker / 'build.key.pem').touch()
                with self.assertRaisesRegex(gate.GateError, 'workspace marker present'):
                    gate.preflight(root, {})
                (marker / 'build.key.pem').unlink()
                marker.rmdir()

    def test_preflight_refuses_even_empty_publisher_inputs_without_echo(self):
        self.assertTrue(SCRIPT.is_file(), 'no-secret preflight entry point is missing')
        for name in ('DEV_KEY', 'DEV_KEY_B64', 'PUBLISHER_KEY', 'FREEHOLD_PUBLISHER_KEY_B64'):
            with self.subTest(name=name):
                env = {'PATH': os.defpath, name: ''}
                result = subprocess.run([sys.executable, '-I', '-S', '-B', str(SCRIPT), 'preflight'],
                                        env=env, text=True, capture_output=True, timeout=10, cwd=ROOT)
                self.assertEqual(result.returncode, 2)
                self.assertIn('publisher input present', result.stderr)
                self.assertNotIn(name, result.stderr)


if __name__ == '__main__':
    unittest.main()
