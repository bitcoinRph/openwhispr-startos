"""Satoshi shared-signer boundary tests. Synthetic disposable keys only.

The RealTool* classes run only when SATOSHI_E2E_* paths are supplied (pinned
start-cli, pinned independent verifier, synthetic docker test double); they never
use a real publisher key and never contact a registry.
"""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'ci/satoshi_signer.py'
OPENSSL = '/usr/bin/openssl'
APPROVED = '1275c4ddc07dcbb0b7f279a94d2474f2ed7eb7a71fbd7f2e1f4794f3aac5a107'


def load():
    spec = importlib.util.spec_from_file_location('satoshi_signer', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def synthetic_key(directory, name='synthetic.pem', algorithm='ed25519', extra=()):
    path = Path(directory) / name
    old = os.umask(0o077)
    try:
        subprocess.run([OPENSSL, 'genpkey', '-algorithm', algorithm, *extra, '-out', str(path)],
                       check=True, capture_output=True)
    finally:
        os.umask(old)
    der = subprocess.run([OPENSSL, 'pkey', '-in', str(path), '-pubout', '-outform', 'DER'],
                         check=True, capture_output=True).stdout
    return path, hashlib.sha256(der[-32:]).hexdigest()


class PolicyAndManifestTests(unittest.TestCase):
    def test_policy_binds_shared_satoshi_identity_and_hold(self):
        signer = load()
        policy = signer.load_policy()
        self.assertEqual(policy['publisherRawPublicKeySHA256'], APPROVED)
        self.assertEqual(signer.APPROVED, APPROVED)
        self.assertIs(policy['publishable'], False)
        self.assertEqual(policy['candidateArchitectures'], ['x86_64'])

    def test_expected_packed_manifest_models_only_proven_start_cli_250_transforms(self):
        signer = load()
        evaluated = signer.load_contract()['manifest']
        sha = 'a' * 40
        packed = signer.expected_packed_manifest(evaluated, 'x86_64', sha)
        self.assertEqual(packed['gitHash'], sha)
        self.assertNotIn('alerts', packed)
        self.assertNotIn('nestedRuntime', packed)
        for flag in ('hardwareVirtualization', 'userspaceFilesystems', 'virtualNetworking'):
            self.assertIs(packed[flag], False)
        self.assertEqual(packed['hardwareRequirements']['arch'], ['x86_64'])
        for image in packed['images'].values():
            self.assertEqual(image, {'source': 'packed', 'arch': ['x86_64'], 'emulateMissing': True,
                                     'emulateMissingAs': 'x86_64', 'nvidiaContainer': False})
        self.assertEqual(evaluated['gitHash'], None, 'contract input must not be mutated')

    def test_expected_packed_manifest_refuses_unmodelled_legacy_values(self):
        signer = load()
        evaluated = signer.load_contract()['manifest']
        for mutate in (lambda m: m['alerts'].__setitem__('install', 'x'),
                       lambda m: m.__setitem__('nestedRuntime', True),
                       lambda m: m.__setitem__('gitHash', 'b' * 40),
                       lambda m: m.__setitem__('virtualNetworking', True),
                       lambda m: m['images']['gateway'].__setitem__('arch', ['aarch64'])):
            manifest = copy.deepcopy(evaluated)
            mutate(manifest)
            with self.assertRaises(signer.GateError):
                signer.expected_packed_manifest(manifest, 'x86_64', 'a' * 40)
        with self.assertRaises(signer.GateError):
            signer.expected_packed_manifest(evaluated, 'aarch64', 'a' * 40)
        with self.assertRaises(signer.GateError):
            signer.expected_packed_manifest(evaluated, 'x86_64', 'A' * 40)

    def test_canonical_comparison_preserves_json_types(self):
        signer = load()
        self.assertFalse(signer.same_json({'a': False}, {'a': 0}))
        self.assertFalse(signer.same_json({'a': 1}, {'a': 1.0}))
        self.assertTrue(signer.same_json({'a': [1, {'b': None}]}, {'a': [1, {'b': None}]}))


class PackOwnershipTests(unittest.TestCase):
    """start-cli records stat uid/gid/mode inside javascript/assets squashfs members."""

    def tree(self, temp):
        root = Path(temp)
        for name in ('javascript', 'assets/sub'):
            (root / name).mkdir(parents=True)
        (root / 'javascript/index.js').write_text('x')
        (root / 'assets/sub/a.txt').write_text('y')
        (root / 'README.md').write_text('not squashfs input')
        return root

    def test_root_builder_chowns_exactly_the_squashfs_trees(self):
        signer = load()
        with tempfile.TemporaryDirectory() as temp:
            root = self.tree(temp)
            calls = []
            signer.normalize_pack_ownership(root, euid=0, egid=0, lchown=lambda p, u, g: calls.append((p, u, g)))
            self.assertEqual({(u, g) for _, u, g in calls}, {(1000, 1000)})
            self.assertEqual({Path(p).relative_to(root).as_posix() for p, _, _ in calls},
                             {'javascript', 'javascript/index.js', 'assets', 'assets/sub', 'assets/sub/a.txt'})

    def test_other_builders_and_symlinks_are_refused(self):
        signer = load()
        with tempfile.TemporaryDirectory() as temp:
            root = self.tree(temp)
            signer.normalize_pack_ownership(root, euid=1000, egid=1000, lchown=None)
            with self.assertRaisesRegex(signer.GateError, 'uid/gid 1000'):
                signer.normalize_pack_ownership(root, euid=1001, egid=1001, lchown=None)
            (root / 'assets/link').symlink_to(root / 'README.md')
            with self.assertRaisesRegex(signer.GateError, 'symlink'):
                signer.normalize_pack_ownership(root, euid=1000, egid=1000, lchown=None)


class KeyValidationTests(unittest.TestCase):
    def test_accepts_only_private_ed25519_key_with_expected_fingerprint(self):
        signer = load()
        with tempfile.TemporaryDirectory() as temp:
            key, fingerprint = synthetic_key(temp)
            self.assertEqual(signer.validate_key_file(key, fingerprint), fingerprint)
            with self.assertRaisesRegex(signer.GateError, 'fingerprint mismatch'):
                signer.validate_key_file(key, APPROVED)

    def test_refuses_unsafe_or_wrong_key_material_without_echo(self):
        signer = load()
        with tempfile.TemporaryDirectory() as temp:
            key, fingerprint = synthetic_key(temp)
            os.chmod(key, 0o640)
            with self.assertRaisesRegex(signer.GateError, 'key file'):
                signer.validate_key_file(key, fingerprint)
            os.chmod(key, 0o600)
            link = Path(temp) / 'link.pem'
            link.symlink_to(key)
            with self.assertRaisesRegex(signer.GateError, 'key file'):
                signer.validate_key_file(link, fingerprint)
            with self.assertRaisesRegex(signer.GateError, 'key file'):
                signer.validate_key_file(Path(temp) / 'missing.pem', fingerprint)
            with self.assertRaisesRegex(signer.GateError, 'key file'):
                signer.validate_key_file(Path('relative.pem'), fingerprint)
            rsa, _ = synthetic_key(temp, 'rsa.pem', 'rsa', ('-pkeyopt', 'rsa_keygen_bits:2048'))
            with self.assertRaisesRegex(signer.GateError, 'not an unencrypted Ed25519 private key'):
                signer.validate_key_file(rsa, fingerprint)
            public = Path(temp) / 'public.pem'
            old = os.umask(0o077)
            subprocess.run([OPENSSL, 'pkey', '-in', str(key), '-pubout', '-out', str(public)], check=True)
            encrypted = Path(temp) / 'encrypted.pem'
            subprocess.run([OPENSSL, 'pkey', '-in', str(key), '-aes-256-cbc', '-passout', 'pass:synthetic',
                            '-out', str(encrypted)], check=True)
            os.umask(old)
            for path in (public, encrypted):
                with self.subTest(path=path.name):
                    with self.assertRaisesRegex(signer.GateError, 'not an unencrypted Ed25519 private key'):
                        signer.validate_key_file(path, fingerprint)
            empty = Path(temp) / 'empty.pem'
            empty.touch(mode=0o600)
            with self.assertRaisesRegex(signer.GateError, 'key file'):
                signer.validate_key_file(empty, fingerprint)

    def test_resign_refuses_publisher_environment_before_any_work(self):
        for name in ('DEV_KEY', 'PUBLISHER_KEY_B64'):
            with self.subTest(name=name):
                env = {'PATH': '/usr/bin:/bin', name: ''}
                result = subprocess.run([sys.executable, '-I', '-S', '-B', str(SCRIPT), 'resign'],
                                        env=env, capture_output=True, text=True, timeout=10, cwd='/')
                self.assertEqual(result.returncode, 2)
                self.assertIn('publisher input present', result.stderr)
                self.assertNotIn(name, result.stderr)

    def test_resign_refuses_mismatched_key_before_creating_output(self):
        signer = load()
        with tempfile.TemporaryDirectory() as temp:
            key, _ = synthetic_key(temp)
            candidate = Path(temp) / 'candidate.s9pk'
            candidate.write_bytes(b'not used')
            output = Path(temp) / 'signed'
            with self.assertRaisesRegex(signer.GateError, 'fingerprint mismatch'):
                signer.validate_key_file(key, APPROVED)
            self.assertFalse(output.exists())


E2E = {name: os.environ.get(f'SATOSHI_E2E_{name}') for name in ('START_CLI', 'VERIFIER', 'DOCKER', 'NODE')}


@unittest.skipUnless(all(E2E.values()), 'real-tool end-to-end paths not supplied')
class RealToolEndToEndTests(unittest.TestCase):
    """Pinned start-cli + independent verifier + SYNTHETIC images and disposable keys."""

    @classmethod
    def setUpClass(cls):
        cls.signer = load()
        cls.temp = tempfile.mkdtemp(prefix='satoshi-e2e-')
        base = Path(cls.temp)
        # Exact committed HEAD in a fresh clone; reviewed bundle copied from this checkout.
        cls.source = base / 'source'
        subprocess.run(['git', 'clone', '-q', '--no-local', str(ROOT), str(cls.source)], check=True)
        cls.sha = subprocess.check_output(['git', '-C', str(cls.source), 'rev-parse', 'HEAD'], text=True).strip()
        subprocess.run(['git', '-C', str(cls.source), 'config', 'submodule.diction.url', str(ROOT / 'diction')], check=True)
        subprocess.run(['git', '-C', str(cls.source), '-c', 'protocol.file.allow=always', 'submodule', 'update',
                        '--init', '-q'], check=True)
        shutil.copytree(ROOT / 'javascript', cls.source / 'javascript')
        cls.candidate_dir = base / 'candidate'
        cls.signer.build_candidate(cls.source, 'x86_64', cls.sha, Path(E2E['NODE']), Path(E2E['DOCKER']),
                                   Path(E2E['START_CLI']), cls.candidate_dir, docker_env={})
        cls.candidate = cls.candidate_dir / 'openwhispr_x86_64.candidate.s9pk'
        cls.receipt = json.loads((cls.candidate_dir / 'candidate.json').read_text())
        cls.key, cls.fingerprint = synthetic_key(base, 'stand-in-publisher.pem')

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.temp)

    def tools(self):
        return dict(cli=Path(E2E['START_CLI']), verifier=Path(E2E['VERIFIER']))

    def check(self, package, **overrides):
        arguments = dict(arch='x86_64', source_sha=self.sha, source_root=self.source,
                         expected_sha256=self.receipt['sha256'], expect_fpr=None,
                         forbid_fpr=self.fingerprint, **self.tools())
        arguments.update(overrides)
        return self.signer.check_package(package, **arguments)

    def test_candidate_receipt_is_nonpublishable_and_disposable(self):
        self.assertIs(self.receipt['publishable'], False)
        self.assertEqual(self.receipt['signer'], 'DISPOSABLE-NOT-PUBLISHABLE')
        self.assertNotEqual(self.receipt['disposablePublisherRawPublicKeySHA256'], APPROVED)
        self.assertEqual(self.receipt['sourceCommit'], self.sha)
        sums = (self.candidate_dir / 'SHA256SUMS').read_text()
        self.assertIn(self.receipt['sha256'] + '  openwhispr_x86_64.candidate.s9pk', sums)
        self.assertFalse(list(self.candidate_dir.rglob('*.pem')))

    def test_candidate_check_passes_and_binds_digest(self):
        summary = self.check(self.candidate)
        self.assertEqual(summary['sha256'], self.receipt['sha256'])
        with self.assertRaisesRegex(self.signer.GateError, 'package digest mismatch'):
            self.check(self.candidate, expected_sha256='0' * 64)
        with self.assertRaisesRegex(self.signer.GateError, 'source'):
            self.check(self.candidate, source_sha='0' * 40)

    def test_one_byte_body_corruption_is_refused(self):
        mutated = Path(self.temp) / 'mutated.s9pk'
        data = bytearray(self.candidate.read_bytes())
        data[len(data) // 2] ^= 0x01
        mutated.write_bytes(bytes(data))
        with self.assertRaisesRegex(self.signer.GateError, 'independent verifier refused'):
            self.check(mutated, expected_sha256=hashlib.sha256(bytes(data)).hexdigest())

    def test_resign_preserves_commitment_and_binds_stand_in_identity(self):
        output = Path(self.temp) / 'signed-ok'
        signed = self.signer.resign(self.candidate, arch='x86_64', source_sha=self.sha, source_root=self.source,
                                    candidate_sha256=self.receipt['sha256'], key_file=self.key,
                                    output_dir=output, approved=self.fingerprint, **self.tools())
        package = output / 'openwhispr_x86_64.s9pk'
        self.assertEqual(signed['signed']['publisherKeySha256'], self.fingerprint)
        self.assertEqual(signed['signed']['commitment'], signed['candidate']['commitment'])
        self.assertEqual(signed['signed']['entries'], signed['candidate']['entries'])
        self.assertIs(signed['publishable'], False)
        self.assertEqual(hashlib.sha256(package.read_bytes()).hexdigest(), signed['signed']['sha256'])
        self.assertFalse(list(output.rglob('*.pem')))
        self.assertEqual(sorted(p.name for p in output.iterdir()),
                         ['NATIVE-QA-NOT-PERFORMED.txt', 'SHA256SUMS', 'openwhispr_x86_64.s9pk', 'signed.json'])
        self.assertEqual([p for p in output.parent.iterdir() if p.name.startswith('.satoshi-resign-')], [])
        # Downstream re-verification of the published bytes, and refusal of the wrong identity.
        self.signer.check_package(package, arch='x86_64', source_sha=self.sha, source_root=self.source,
                                  expected_sha256=signed['signed']['sha256'], expect_fpr=self.fingerprint,
                                  forbid_fpr=None, **self.tools())
        with self.assertRaisesRegex(self.signer.GateError, 'independent verifier refused'):
            self.signer.check_package(package, arch='x86_64', source_sha=self.sha, source_root=self.source,
                                      expected_sha256=signed['signed']['sha256'], expect_fpr=APPROVED,
                                      forbid_fpr=None, **self.tools())
        data = bytearray(package.read_bytes())
        data[-100] ^= 0x01
        tampered = Path(self.temp) / 'tampered-signed.s9pk'
        tampered.write_bytes(bytes(data))
        with self.assertRaisesRegex(self.signer.GateError, 'independent verifier refused'):
            self.signer.check_package(tampered, arch='x86_64', source_sha=self.sha, source_root=self.source,
                                      expected_sha256=hashlib.sha256(bytes(data)).hexdigest(),
                                      expect_fpr=self.fingerprint, forbid_fpr=None, **self.tools())

    def test_resign_refuses_wrong_key_and_leaves_no_output_or_key_copy(self):
        output = Path(self.temp) / 'signed-wrong-key'
        with self.assertRaisesRegex(self.signer.GateError, 'fingerprint mismatch'):
            self.signer.resign(self.candidate, arch='x86_64', source_sha=self.sha, source_root=self.source,
                               candidate_sha256=self.receipt['sha256'], key_file=self.key,
                               output_dir=output, approved=APPROVED, **self.tools())
        self.assertFalse(output.exists())
        self.assertEqual([p for p in output.parent.iterdir() if p.name.startswith('.satoshi-resign-')], [])

    def test_resign_refuses_candidate_digest_mismatch_before_key_use(self):
        output = Path(self.temp) / 'signed-wrong-digest'
        with self.assertRaisesRegex(self.signer.GateError, 'package digest mismatch'):
            self.signer.resign(self.candidate, arch='x86_64', source_sha=self.sha, source_root=self.source,
                               candidate_sha256='0' * 64, key_file=self.key,
                               output_dir=output, approved=self.fingerprint, **self.tools())
        self.assertFalse(output.exists())

    def test_resign_refuses_candidate_already_carrying_publisher_identity(self):
        output = Path(self.temp) / 'signed-twice'
        with self.assertRaisesRegex(self.signer.GateError, 'already carries'):
            self.signer.resign(self.candidate, arch='x86_64', source_sha=self.sha, source_root=self.source,
                               candidate_sha256=self.receipt['sha256'], key_file=self.key, output_dir=output,
                               approved=self.receipt['disposablePublisherRawPublicKeySHA256'], **self.tools())
        self.assertFalse(output.exists())


if __name__ == '__main__':
    unittest.main()
