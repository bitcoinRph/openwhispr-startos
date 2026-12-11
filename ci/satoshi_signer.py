#!/usr/bin/env python3
"""OpenWhispr shared "Satoshi" publisher boundary.

build-candidate   no key: pack the exact clean commit with a disposable key (hosted runner).
candidate-check   no key: authenticate a downloaded candidate against the reviewed contract.
resign            KEY-BEARING, local only: re-sign a checked candidate with the owner-custodied
                  key via pinned `start-cli s9pk edit <pkg> manifest .` (no Docker, no package
                  JavaScript), then require unchanged commitment/entries/manifest and the
                  approved publisher identity.
verify-signed     no key: downstream re-verification of signed bytes.

Every output is publishable: false / HOLD. Nothing here installs, uploads, publishes or
writes a registry. Diagnostics never include key material, environment values or
subprocess output.
"""
import argparse
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location('openwhispr_stable_signer', ROOT / 'ci/stable_signer.py')
assert _spec is not None and _spec.loader is not None
stable = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(stable)
GateError = stable.GateError
APPROVED = stable.APPROVED_PUBLISHER_RAW_KEY_SHA256
OPENSSL = '/usr/bin/openssl'
GIT = '/usr/bin/git'
ED25519_SPKI_PREFIX = bytes.fromhex('302a300506032b6570032100')
SHA40 = re.compile(r'[0-9a-f]{40}')
SHA64 = re.compile(r'[0-9a-f]{64}')
PACKAGE_NAME = 'openwhispr_{arch}.s9pk'
CANDIDATE_NAME = 'openwhispr_{arch}.candidate.s9pk'
SAFE_DOCKER_ENV = frozenset({'DOCKER_CONFIG', 'BUILDX_BUILDER', 'DOCKER_HOST'})


def load_policy():
    policy = json.loads((ROOT / 'ci/release-policy.json').read_bytes())
    if (policy.get('publisherRawPublicKeySHA256') != APPROVED or policy.get('signerMode') != 'shared'
            or policy.get('signerLabel') != 'Satoshi' or policy.get('publishable') is not False
            or policy.get('releaseStatus') != 'HOLD' or policy.get('packageId') != 'openwhispr'):
        raise GateError('release policy does not bind the approved shared publisher and HOLD')
    return policy


def load_contract():
    return json.loads((ROOT / 'ci/reviewed-build.json').read_bytes())


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)


def _typed(value):
    # Make bool/int/float distinctions explicit so False != 0 and 1 != 1.0.
    if isinstance(value, dict):
        return {k: _typed(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_typed(v) for v in value]
    return [type(value).__name__, value]


def same_json(left, right):
    return canonical(_typed(left)) == canonical(_typed(right))


def expected_packed_manifest(evaluated, arch, source_sha):
    """Model only the start-cli 2.5.0 pack transforms proven on this exact bundle."""
    if arch not in load_policy()['candidateArchitectures']:
        raise GateError('architecture not approved for candidates')
    if not isinstance(source_sha, str) or not SHA40.fullmatch(source_sha):
        raise GateError('source commit must be a full lowercase Git SHA')
    manifest = copy.deepcopy(evaluated)
    alerts = manifest.pop('alerts', None)
    if alerts is not None and (not isinstance(alerts, dict) or any(v is not None for v in alerts.values())):
        raise GateError('unmodelled manifest field: alerts')
    if manifest.pop('nestedRuntime', False) is not False:
        raise GateError('unmodelled manifest field: nestedRuntime')
    for flag in ('hardwareVirtualization', 'userspaceFilesystems', 'virtualNetworking'):
        if flag in manifest:
            raise GateError(f'unmodelled manifest field: {flag}')
        manifest[flag] = False
    if manifest.get('gitHash') is not None:
        raise GateError('unmodelled manifest field: gitHash')
    manifest['gitHash'] = source_sha
    requirements = manifest.get('hardwareRequirements')
    if not isinstance(requirements, dict) or requirements.get('arch') is not None:
        raise GateError('unmodelled manifest field: hardwareRequirements')
    requirements['arch'] = [arch]
    images = {}
    for name, image in manifest.get('images', {}).items():
        if (set(image) != {'arch', 'emulateMissingAs', 'nvidiaContainer', 'source'}
                or arch not in image['arch'] or set(image['source']) != {'dockerBuild'}):
            raise GateError(f'unmodelled image definition: {name}')
        images[name] = {'source': 'packed', 'arch': [arch], 'emulateMissing': True,
                        'emulateMissingAs': image['emulateMissingAs'],
                        'nvidiaContainer': image['nvidiaContainer']}
    if not images:
        raise GateError('unmodelled manifest field: images')
    manifest['images'] = images
    return manifest


def expected_entries(arch, image_names):
    entries = {name: 'file' for name in ('LICENSE.md', 'README.md', 'assets.squashfs', 'icon.svg',
                                         'instructions.md', 'javascript.squashfs', 'manifest.json')}
    entries.update({'images': 'directory', f'images/{arch}': 'directory'})
    for image in image_names:
        for suffix in ('env', 'json', 'squashfs'):
            entries[f'images/{arch}/{image}.{suffix}'] = 'file'
    return entries


def sha256_file(path):
    digest, size = hashlib.sha256(), 0
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | getattr(os, 'O_NONBLOCK', 0))
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise GateError('package is not a regular file')
        while True:
            chunk = os.read(fd, 1 << 20)
            if not chunk:
                return digest.hexdigest(), size
            digest.update(chunk)
            size += len(chunk)
    finally:
        os.close(fd)


def snapshot_tool(path, expected_sha, private, name):
    """Copy a pinned executable into a private directory and execute only the copy."""
    path = Path(path)
    if not path.is_absolute():
        raise GateError(f'{name} must be an absolute path')
    destination = private / 'tools' / name
    destination.parent.mkdir(mode=0o700, exist_ok=True)
    digest = hashlib.sha256()
    source = os.open(path, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0))
    try:
        if not stat.S_ISREG(os.fstat(source).st_mode):
            raise GateError(f'{name} is not a regular file')
        target = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o700)
        try:
            while True:
                chunk = os.read(source, 1 << 20)
                if not chunk:
                    break
                digest.update(chunk)
                os.write(target, chunk)
        finally:
            os.close(target)
    finally:
        os.close(source)
    if digest.hexdigest() != expected_sha:
        raise GateError(f'{name} pin mismatch')
    return destination


def tool_env(home, path='/usr/bin:/bin', extra=None):
    environment = {'PATH': path, 'HOME': str(home), 'LANG': 'C.UTF-8'}
    environment.update(extra or {})
    return environment


def run(argv, cwd, home, *, limit=1 << 20, timeout=120, path='/usr/bin:/bin', extra=None):
    return stable.bounded_run([str(a) for a in argv], cwd, limit=limit, timeout=timeout,
                              environment=tool_env(home, path, extra))


def independent_verify(verifier, package, expect_fpr, home):
    argv = [verifier, 'verify', package]
    if expect_fpr is not None:
        argv += ['--expect-pubkey-sha256', expect_fpr]
    try:
        raw = run(argv, home, home, limit=16 << 20, timeout=1800)
    except GateError as exc:
        raise GateError('independent verifier refused package') from exc
    report = json.loads(raw)
    if report.get('verified') is not True or report.get('format') != 's9pk-v2':
        raise GateError('independent verifier refused package')
    return report


def git_blob(source_root, source_sha, path, home):
    return run([GIT, '-c', 'core.fsmonitor=false', 'show', f'{source_sha}:{path}'], source_root, home,
               limit=16 << 20, extra={'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_CONFIG_NOSYSTEM': '1'})


def check_package(package, *, arch, source_sha, source_root, expected_sha256, expect_fpr, forbid_fpr,
                  cli, verifier, private=None):
    """Authenticate one package against the reviewed contract. Returns a public summary."""
    policy, contract = load_policy(), load_contract()
    if not isinstance(expected_sha256, str) or not SHA64.fullmatch(expected_sha256):
        raise GateError('expected package digest must be a lowercase SHA-256')
    owned = private is None
    if owned:
        private = Path(tempfile.mkdtemp(prefix='satoshi-check-'))
    try:
        home = private / 'check-home'
        home.mkdir(mode=0o700, exist_ok=True)
        cli_s = snapshot_tool(cli, policy['startCli']['sha256'], private, 'start-cli-check') \
            if not (private / 'tools/start-cli-check').exists() else private / 'tools/start-cli-check'
        verifier_s = snapshot_tool(verifier, policy['independentVerifier']['sha256'], private, 'verifier-check') \
            if not (private / 'tools/verifier-check').exists() else private / 'tools/verifier-check'
        package = Path(package).absolute()
        if not stat.S_ISREG(os.lstat(package).st_mode):
            raise GateError('package is not a regular file')
        before = sha256_file(package)
        if before[0] != expected_sha256:
            raise GateError('package digest mismatch')
        head = run([GIT, 'rev-parse', 'HEAD'], source_root, home).decode().strip()
        if head != source_sha:
            raise GateError('source checkout does not match source commit')
        report = independent_verify(verifier_s, package, expect_fpr, home)
        if report['sha256'] != before[0] or report['size'] != before[1]:
            raise GateError('verified stream differs from package digest')
        if forbid_fpr is not None and report['publisherKeySha256'] == forbid_fpr:
            raise GateError('candidate already carries the publisher identity')
        manifest = expected_packed_manifest(contract['manifest'], arch, source_sha)
        entries = {e['path']: e['type'] for e in report['entries']}
        if entries != expected_entries(arch, sorted(manifest['images'])):
            raise GateError('package member set mismatch')
        if not same_json(report['manifest'], manifest):
            raise GateError('authenticated manifest differs from reviewed contract')
        raw_manifest = run([cli_s, 's9pk', 'inspect', package, 'cat', 'manifest.json'], home, home, limit=4 << 20)
        if not same_json(json.loads(raw_manifest), manifest):
            raise GateError('start-cli manifest differs from reviewed contract')
        commitment = json.loads(run([cli_s, 's9pk', 'inspect', package, 'commitment'], home, home))
        if (commitment.get('rootSighash') != report['commitment']['rootSighash']
                or commitment.get('rootMaxsize') != report['commitment']['rootMaxsize']):
            raise GateError('start-cli commitment differs from authenticated header')
        for member, pin in policy['packedMembers'].items():
            data = run([cli_s, 's9pk', 'inspect', package, 'cat', member], home, home, limit=pin['size'] + 1)
            if len(data) != pin['size'] or hashlib.sha256(data).hexdigest() != pin['sha256']:
                raise GateError(f'packed member pin mismatch: {member}')
        for member, source in policy['sourceMembers'].items():
            data = run([cli_s, 's9pk', 'inspect', package, 'cat', member], home, home, limit=16 << 20)
            if data != git_blob(source_root, source_sha, source, home):
                raise GateError(f'packed member differs from source commit: {member}')
        if sha256_file(package) != before:
            raise GateError('package changed during verification')
        return {
            'sha256': before[0], 'size': before[1], 'arch': arch, 'sourceCommit': source_sha,
            'publisherKeySha256': report['publisherKeySha256'], 'commitment': report['commitment'],
            'manifestSha256': report['manifestSha256'],
            'entries': [{k: e[k] for k in ('path', 'type', 'size', 'blake3')} for e in report['entries']],
        }
    finally:
        if owned:
            shutil.rmtree(private, ignore_errors=True)


def validate_key_file(key, approved):
    """Check an owner-supplied Ed25519 private key file by path; Python never reads its bytes."""
    key = Path(key)
    try:
        info = os.lstat(key) if key.is_absolute() else None
    except FileNotFoundError:
        info = None
    if (info is None or not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_mode & 0o077 or not 0 < info.st_size <= 4096):
        raise GateError('key file must be an absolute, private (0600), owned, regular file')
    with tempfile.TemporaryDirectory(prefix='satoshi-key-check-') as home:
        try:
            der = run([OPENSSL, 'pkey', '-in', key, '-passin', 'pass:', '-pubout', '-outform', 'DER'],
                      home, home, limit=4096)
        except GateError as exc:
            raise GateError('key file is not an unencrypted Ed25519 private key') from None
    if len(der) != 44 or not der.startswith(ED25519_SPKI_PREFIX):
        raise GateError('key file is not an unencrypted Ed25519 private key')
    fingerprint = hashlib.sha256(der[12:]).hexdigest()
    if fingerprint != approved:
        raise GateError('publisher key fingerprint mismatch')
    return fingerprint


def _write_outputs(output_dir, files):
    files = dict(files)
    files['SHA256SUMS'] = ''.join(f'{hashlib.sha256(data).hexdigest()}  {name}\n'
                                  for name, data in sorted(files.items())).encode()
    for name, data in files.items():
        with (output_dir / name).open('xb') as stream:
            stream.write(data)


def _hold_text(arch):
    return (f'{arch}: NATIVE STARTOS QA NOT PERFORMED\n'
            'Not publishable. Not registry-authorized. Fresh-install and upgrade QA required.\n').encode()


def resign(candidate, *, arch, source_sha, source_root, candidate_sha256, key_file, cli, verifier,
           output_dir, approved=APPROVED):
    """KEY-BEARING. Local only. Re-sign a checked candidate without Docker or package code."""
    if stable.PUBLISHER_INPUTS.intersection(os.environ):
        raise GateError('publisher input present in environment; refusing')
    policy = load_policy()
    output_dir = Path(output_dir).absolute()
    if os.path.lexists(output_dir) or not output_dir.parent.is_dir():
        raise GateError('output directory must be new and its parent must exist')
    previous = os.umask(0o077)
    private = Path(tempfile.mkdtemp(prefix='.satoshi-resign-', dir=output_dir.parent))
    created = False
    try:
        candidate_summary = check_package(candidate, arch=arch, source_sha=source_sha, source_root=source_root,
                                          expected_sha256=candidate_sha256, expect_fpr=None,
                                          forbid_fpr=approved, cli=cli, verifier=verifier, private=private)
        validate_key_file(key_file, approved)
        workspace = private / 'ws'
        (workspace / 'work').mkdir(parents=True)
        home = private / 'sign-home'
        home.mkdir()
        package = workspace / 'work/pkg.s9pk'
        shutil.copyfile(candidate, package, follow_symlinks=False)
        if sha256_file(package)[0] != candidate_summary['sha256']:
            raise GateError('candidate copy digest mismatch')
        marker = workspace / '.startos'
        marker.mkdir(mode=0o700)
        key_copy = marker / 'build.key.pem'
        try:
            os.close(os.open(key_copy, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600))
            # Normalize to unencrypted PKCS#8 by path; key bytes never enter this process.
            run([OPENSSL, 'pkey', '-in', Path(key_file), '-passin', 'pass:', '-out', key_copy], home, home,
                limit=4096)
            validate_key_file(key_copy, approved)
            run([private / 'tools/start-cli-check', 's9pk', 'edit', 'pkg.s9pk', 'manifest', '.'],
                workspace / 'work', home, limit=8 << 20, timeout=3600)
        finally:
            if os.path.lexists(key_copy):
                os.unlink(key_copy)
            marker.rmdir()
        if os.path.lexists(marker):
            raise GateError('key copy cleanup failed')
        signed_sha = sha256_file(package)[0]
        signed_summary = check_package(package, arch=arch, source_sha=source_sha, source_root=source_root,
                                       expected_sha256=signed_sha, expect_fpr=approved, forbid_fpr=None,
                                       cli=cli, verifier=verifier, private=private)
        for field in ('commitment', 'entries', 'manifestSha256'):
            if not same_json(signed_summary[field], candidate_summary[field]):
                raise GateError(f're-sign changed package {field}')
        receipt = {
            'schemaVersion': 1, 'repository': policy['repository'], 'packageId': policy['packageId'],
            'version': policy['version'], 'arch': arch, 'sourceCommit': source_sha,
            'signerLabel': policy['signerLabel'], 'signerMode': policy['signerMode'],
            'candidate': candidate_summary,
            'signed': signed_summary, 'startCliSHA256': policy['startCli']['sha256'],
            'independentVerifierSHA256': policy['independentVerifier']['sha256'],
            'publishable': False, 'releaseStatus': 'HOLD', 'nativeQaNotPerformed': [arch],
            'blockers': [b for b in policy['blockers'] if b != 'REAL_KEY_RESIGN_NOT_PERFORMED'],
        }
        output_dir.mkdir(mode=0o700)
        created = True
        final = output_dir / PACKAGE_NAME.format(arch=arch)
        os.rename(package, final)
        if sha256_file(final)[0] != signed_summary['sha256']:
            raise GateError('signed package changed after verification')
        _write_outputs(output_dir, {'signed.json': stable.json_bytes(receipt),
                                    'NATIVE-QA-NOT-PERFORMED.txt': _hold_text(arch)})
        with (output_dir / 'SHA256SUMS').open('ab') as stream:
            stream.write(f'{signed_summary["sha256"]}  {final.name}\n'.encode())
        return receipt
    except BaseException:
        if created:
            shutil.rmtree(output_dir, ignore_errors=True)
        raise
    finally:
        shutil.rmtree(private, ignore_errors=True)
        os.umask(previous)


PACK_OWNER = (1000, 1000)
SQUASHFS_TREES = ('javascript', 'assets')


def normalize_pack_ownership(package_root, *, euid=None, egid=None, lchown=os.lchown):
    """start-cli copies stat uid/gid/mode into javascript.squashfs and assets.squashfs.

    Pins were captured with files owned by 1000:1000 and a 022 umask. A root runner
    chowns only these two trees; any other non-1000 builder is refused.
    """
    euid = os.geteuid() if euid is None else euid
    egid = os.getegid() if egid is None else egid
    paths = []
    for tree in SQUASHFS_TREES:
        top = Path(package_root) / tree
        if top.is_symlink() or not top.is_dir():
            raise GateError(f'pack input tree missing or unsafe: {tree}')
        paths.append(top)
        for directory, dirnames, filenames in os.walk(top, followlinks=False):
            for name in dirnames + filenames:
                path = Path(directory) / name
                if path.is_symlink():
                    raise GateError(f'pack input tree contains a symlink: {tree}')
                paths.append(path)
    if euid == 0:
        for path in paths:
            lchown(path, *PACK_OWNER)
    elif (euid, egid) != PACK_OWNER:
        raise GateError('candidate builder must run as root or uid/gid 1000')
    return paths


def build_candidate(source_root, arch, source_sha, node, docker, cli, output_dir, docker_env):
    """NO KEY. Pack the exact clean commit with a disposable, deleted, nonpublishable key."""
    policy, contract = load_policy(), load_contract()
    source_root = Path(source_root).resolve()
    stable.preflight(source_root)
    stable.verify_source(source_root, source_sha, contract['gitlinks'])
    output_dir = Path(output_dir).absolute()
    if os.path.lexists(output_dir) or source_root in output_dir.parents or output_dir == source_root:
        raise GateError('candidate output must be new and outside the source checkout')
    if not set(docker_env) <= SAFE_DOCKER_ENV:
        raise GateError('unsupported docker environment name')
    bundle, _ = stable.verify_build(source_root, contract, node)
    expected = expected_packed_manifest(contract['manifest'], arch, source_sha)
    # Packed squashfs members encode file modes: build from a fixed 022 umask so pins are
    # reproducible. Private directories/key files get explicit restrictive modes instead.
    previous = os.umask(0o022)
    private = Path(tempfile.mkdtemp(prefix='satoshi-candidate-'))
    created = False
    try:
        cli_s = snapshot_tool(cli, policy['startCli']['sha256'], private, 'start-cli')
        home = private / 'home'
        home.mkdir()
        package_root = private / 'ws/package'
        git_env = {'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_CONFIG_NOSYSTEM': '1'}
        run([GIT, 'clone', '-q', '--no-local', '--no-checkout', source_root, package_root], private, home,
            extra=git_env, timeout=600)
        run([GIT, 'checkout', '-q', '--detach', source_sha], package_root, home, extra=git_env, timeout=600)
        for name, gitlink in contract['gitlinks'].items():
            run([GIT, 'config', f'submodule.{name}.url', source_root / name], package_root, home, extra=git_env)
            run([GIT, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--no-fetch', name],
                package_root, home, extra=git_env, timeout=600)
        (package_root / 'javascript').mkdir(mode=0o755)
        for name, data in bundle.items():
            (package_root / 'javascript' / name).write_bytes(data)
        stable.verify_source(package_root, source_sha, contract['gitlinks'])
        stable.verify_build(package_root, contract, node)
        for path in normalize_pack_ownership(package_root):
            info = os.lstat(path)
            if (info.st_uid, info.st_gid) != PACK_OWNER or info.st_mode & 0o022:
                raise GateError('pack input ownership/mode normalization failed')
        marker = private / 'ws/.startos'
        marker.mkdir(mode=0o700)
        key = marker / 'build.key.pem'
        bindir = private / 'bin'
        bindir.mkdir()
        (bindir / 'node').symlink_to(Path(node))
        (bindir / 'docker').symlink_to(Path(docker))
        output = private / 'out.s9pk'
        try:
            os.close(os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600))
            run([OPENSSL, 'genpkey', '-algorithm', 'ed25519', '-out', key], home, home, limit=4096)
            der = run([OPENSSL, 'pkey', '-in', key, '-pubout', '-outform', 'DER'], home, home, limit=4096)
            disposable = hashlib.sha256(der[12:]).hexdigest()
            if len(der) != 44 or not der.startswith(ED25519_SPKI_PREFIX) or disposable == APPROVED:
                raise GateError('disposable key generation failed')
            run([cli_s, 's9pk', 'pack', f'--arch={arch}', '-o', output], package_root, home,
                limit=64 << 20, timeout=14400, path=f'{bindir}:/usr/bin:/bin', extra=dict(docker_env))
        finally:
            if os.path.lexists(key):
                os.unlink(key)
            marker.rmdir()
        stable.verify_source(package_root, source_sha, contract['gitlinks'])
        stable.verify_build(package_root, contract, node)
        with output.open('rb') as stream:
            header = stream.read(35)
        if header[:3] != b'\x3b\x3b\x02' or hashlib.sha256(header[3:35]).hexdigest() != disposable:
            raise GateError('packed header does not carry the disposable key')
        if not same_json(json.loads(run([cli_s, 's9pk', 'inspect', output, 'cat', 'manifest.json'],
                                        home, home, limit=4 << 20)), expected):
            raise GateError('packed manifest differs from reviewed contract')
        commitment = json.loads(run([cli_s, 's9pk', 'inspect', output, 'commitment'], home, home))
        digest, size = sha256_file(output)
        receipt = {
            'schemaVersion': 1, 'repository': policy['repository'], 'packageId': policy['packageId'],
            'version': policy['version'], 'arch': arch, 'sourceCommit': source_sha,
            'sha256': digest, 'size': size, 'commitment': commitment,
            'signer': 'DISPOSABLE-NOT-PUBLISHABLE', 'disposablePublisherRawPublicKeySHA256': disposable,
            'expectedPublisherRawPublicKeySHA256': APPROVED, 'startCliSHA256': policy['startCli']['sha256'],
            'nodeSHA256': contract['nodeSHA256'], 'bundle': contract['bundle'],
            'publishable': False, 'releaseStatus': 'HOLD', 'nativeQaNotPerformed': [arch],
        }
        output_dir.mkdir(mode=0o755)
        created = True
        final = output_dir / CANDIDATE_NAME.format(arch=arch)
        shutil.copyfile(output, final)
        if sha256_file(final)[0] != digest:
            raise GateError('candidate copy digest mismatch')
        _write_outputs(output_dir, {'candidate.json': stable.json_bytes(receipt),
                                    'NATIVE-QA-NOT-PERFORMED.txt': _hold_text(arch)})
        with (output_dir / 'SHA256SUMS').open('ab') as stream:
            stream.write(f'{digest}  {final.name}\n'.encode())
        return receipt
    except BaseException:
        if created:
            shutil.rmtree(output_dir, ignore_errors=True)
        raise
    finally:
        shutil.rmtree(private, ignore_errors=True)
        os.umask(previous)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('command', choices=['build-candidate', 'candidate-check', 'resign', 'verify-signed'])
    for option in ('package', 'source-root', 'start-cli', 'verifier', 'key-file', 'output', 'node', 'docker'):
        parser.add_argument(f'--{option}', type=Path)
    parser.add_argument('--arch')
    parser.add_argument('--source-sha')
    parser.add_argument('--sha256')
    parser.add_argument('--docker-env', action='append', default=[])
    if stable.PUBLISHER_INPUTS.intersection(os.environ):
        print('HOLD: publisher input present in environment; refusing', file=sys.stderr)
        return 2
    args = parser.parse_args()
    try:
        common = dict(arch=args.arch, source_sha=args.source_sha)
        if args.command == 'build-candidate':
            docker_env = dict(item.split('=', 1) for item in args.docker_env)
            result = build_candidate(args.source_root or ROOT, args.arch, args.source_sha, args.node, args.docker,
                                     args.start_cli, args.output, docker_env)
        elif args.command in ('candidate-check', 'verify-signed'):
            signed = args.command == 'verify-signed'
            result = check_package(args.package, source_root=args.source_root, expected_sha256=args.sha256,
                                   expect_fpr=APPROVED if signed else None,
                                   forbid_fpr=None if signed else APPROVED,
                                   cli=args.start_cli, verifier=args.verifier, **common)
            result.update(publishable=False, releaseStatus='HOLD')
        else:
            result = resign(args.package, source_root=args.source_root, candidate_sha256=args.sha256,
                            key_file=args.key_file, cli=args.start_cli, verifier=args.verifier,
                            output_dir=args.output, **common)
        print(stable.json_bytes(result).decode(), end='')
        return 0
    except (GateError, OSError, KeyError, TypeError, ValueError, AttributeError) as exc:
        message = str(exc) if isinstance(exc, GateError) else f'invalid input or unavailable local file ({type(exc).__name__})'
        print(f'HOLD: {message}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
