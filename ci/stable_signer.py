#!/usr/bin/env python3
"""No-secret preparation only. This program never loads a publisher key."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import signal
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
PUBLISHER_INPUTS = frozenset({
    'DEV_KEY', 'DEV_KEY_B64', 'PUBLISHER_KEY', 'PUBLISHER_KEY_B64',
    'FREEHOLD_PUBLISHER_KEY_B64', 'SIGNING_KEY', 'BUILD_KEY',
})
# Owner-approved shared "Satoshi" publisher (openwhispr, excalidraw, hyperframes):
# SHA-256 of the raw 32-byte Ed25519 public key. Public identity only.
APPROVED_PUBLISHER_RAW_KEY_SHA256 = '1275c4ddc07dcbb0b7f279a94d2474f2ed7eb7a71fbd7f2e1f4794f3aac5a107'


class GateError(ValueError):
    pass


def preflight(root=ROOT, environment=None):
    environment = os.environ if environment is None else environment
    if PUBLISHER_INPUTS.intersection(environment):
        raise GateError('publisher input present; no-secret preparation refused')
    root = Path(root).absolute()
    for directory in (root, *root.parents):
        if os.path.lexists(directory / '.startos' / 'build.key.pem'):
            raise GateError('workspace marker present; no-secret preparation refused')


def bounded_run(argv, cwd, *, limit=131072, timeout=10, environment=None):
    """Read both pipes within a total byte/deadline budget; reap the group."""
    if environment is None:
        environment = {'PATH': '/usr/bin:/bin', 'HOME': str(cwd), 'LANG': 'C.UTF-8'}
    process = subprocess.Popen(argv, cwd=cwd, env=environment,
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, start_new_session=True)
    assert process.stdout is not None and process.stderr is not None
    output = {process.stdout: bytearray(), process.stderr: bytearray()}
    deadline = time.monotonic() + timeout
    try:
        with selectors.DefaultSelector() as selector:
            for pipe in output:
                selector.register(pipe, selectors.EVENT_READ, data=pipe)
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise GateError('reader deadline exceeded')
                for key, _ in selector.select(min(remaining, 0.1)):
                    data = os.read(key.fd, 65536)
                    if not data:
                        selector.unregister(key.fd)
                    else:
                        output[key.data].extend(data)
                        if sum(map(len, output.values())) > limit:
                            raise GateError('reader output limit exceeded')
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise GateError('reader deadline exceeded')
        try:
            status = process.wait(timeout=remaining)
        except subprocess.TimeoutExpired as exc:
            raise GateError('reader deadline exceeded') from exc
        if status:
            raise GateError('reader returned nonzero')
        return bytes(output[process.stdout])
    finally:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.stdout.close()
        process.stderr.close()
        process.wait()
        cleanup_deadline = time.monotonic() + 2
        while True:
            live = False
            for entry in Path('/proc').iterdir():
                if not entry.name.isdecimal():
                    continue
                try:
                    fields = (entry / 'stat').read_text().rsplit(')', 1)[1].split()
                    if int(fields[2]) == process.pid and fields[0] not in ('Z', 'X'):
                        live = True
                        break
                except (FileNotFoundError, ProcessLookupError, PermissionError):
                    continue
            if not live:
                break
            if time.monotonic() >= cleanup_deadline:
                raise GateError('reader process-group cleanup failed')
            time.sleep(0.01)


def bundle_input_sha(root):
    root = Path(root)
    paths = [root / name for name in ('package.json', 'package-lock.json', 'tsconfig.json')
             if (root / name).exists()]
    source = root / 'startos'
    if source.is_symlink():
        raise GateError('unsafe bundle input')
    if source.exists():
        for path in source.rglob('*'):
            if path.is_symlink():
                raise GateError('unsafe bundle input')
            if path.is_file():
                if path.suffix != '.ts':
                    raise GateError('unexpected bundle input')
                paths.append(path)
    entries = []
    for path in sorted(paths):
        if path.is_symlink() or path.stat().st_size > 16777216:
            raise GateError('unsafe bundle input')
        data = path.read_bytes()
        entries.append({'path': path.relative_to(root).as_posix(), 'size': len(data),
                        'sha256': hashlib.sha256(data).hexdigest()})
    raw = json.dumps(entries, sort_keys=True, separators=(',', ':')).encode()
    return hashlib.sha256(raw).hexdigest()


def verify_build(root, contract, node):
    root = Path(root)
    if bundle_input_sha(root) != contract['bundleInputsSHA256']:
        raise GateError('bundle input pin mismatch')
    if contract['repository'] != 'bitcoinRph/openwhispr-startos':
        raise GateError('repository mismatch')
    node = Path(node)
    if not node.is_absolute() or hashlib.sha256(node.read_bytes()).hexdigest() != contract['nodeSHA256']:
        raise GateError('Node executable pin mismatch')
    bundle = root / 'javascript'
    if set(p.name for p in bundle.iterdir()) != set(contract['bundle']):
        raise GateError('bundle file set mismatch')
    contents = {}
    for name, pin in contract['bundle'].items():
        if name not in ('index.js', 'index.cjs'):
            raise GateError('unexpected bundle path')
        path = bundle / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 16777216:
            raise GateError('bundle mismatch')
        data = path.read_bytes()
        if len(data) != pin['size'] or hashlib.sha256(data).hexdigest() != pin['sha256']:
            raise GateError('bundle mismatch')
        contents[name] = data
    with tempfile.TemporaryDirectory(prefix='openwhispr-manifest-') as temp:
        stage = Path(temp)
        for name, data in contents.items():
            (stage / name).write_bytes(data)
        raw = bounded_run([str(node), '--no-deprecation', '-e',
                           'process.stdout.write(JSON.stringify(require("./index.js").manifest))'], stage)
    manifest = json.loads(raw)
    if json.dumps(manifest, sort_keys=True, allow_nan=False) != json.dumps(contract['manifest'], sort_keys=True, allow_nan=False):
        raise GateError('full manifest mismatch')
    if manifest['id'] != contract['packageId'] or manifest['version'] != contract['version']:
        raise GateError('package identity mismatch')
    return contents, manifest


def verify_source(root, source_sha, gitlinks):
    if not isinstance(source_sha, str) or not re.fullmatch(r'[0-9a-f]{40}', source_sha):
        raise GateError('source commit must be a full lowercase Git SHA')
    head = bounded_run(['/usr/bin/git', 'rev-parse', 'HEAD'], root).decode().strip()
    if head != source_sha:
        raise GateError('source commit mismatch')
    dirty = bounded_run(['/usr/bin/git', 'status', '--porcelain', '--untracked-files=all',
                         '--ignore-submodules=none'], root)
    if dirty:
        raise GateError('source checkout is dirty')
    entries = bounded_run(['/usr/bin/git', 'ls-tree', '-z', 'HEAD'], root).split(b'\0')
    actual = {}
    for entry in entries:
        if entry.startswith(b'160000 '):
            metadata, name = entry.split(b'\t', 1)
            actual[name.decode()] = metadata.split()[2].decode()
    if actual != gitlinks:
        raise GateError('reviewed gitlink pin mismatch')
    for name, expected in gitlinks.items():
        if name != 'diction' or not re.fullmatch(r'[0-9a-f]{40}', expected):
            raise GateError('unsupported gitlink')
        checkout = Path(root) / name
        if checkout.is_symlink() or not os.path.lexists(checkout / '.git'):
            raise GateError('gitlink checkout mismatch')
        actual_head = bounded_run(['/usr/bin/git', 'rev-parse', 'HEAD'], checkout).decode().strip()
        if actual_head != expected:
            raise GateError('gitlink checkout mismatch')


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False) + '\n').encode()


def prepare(root, contract, node, source_sha, output):
    root, output = Path(root).resolve(), Path(output).absolute()
    preflight(root)
    verify_source(root, source_sha, contract['gitlinks'])
    if output == root or root in output.resolve().parents:
        raise GateError('prepared output must be outside source checkout')
    contents, manifest = verify_build(root, contract, node)
    evidence = {
        'schemaVersion': 1,
        'repository': contract['repository'],
        'packageId': contract['packageId'],
        'version': contract['version'],
        'sourceCommit': source_sha,
        'bundle': contract['bundle'],
        'publishable': False,
        'releaseStatus': 'HOLD',
        'nativeQaNotPerformed': ['x86_64', 'aarch64'],
        'publisherRawPublicKeySHA256': None,
    }
    files = {f'javascript/{name}': data for name, data in contents.items()}
    files.update({'manifest.json': json_bytes(manifest), 'prepared.json': json_bytes(evidence),
                  'NATIVE-QA-NOT-PERFORMED.txt': b'x86_64: NOT PERFORMED\naarch64: NOT PERFORMED\nNot a signed package. Not publishable.\n'})
    files['SHA256SUMS'] = ''.join(f'{hashlib.sha256(data).hexdigest()}  {name}\n'
                                   for name, data in sorted(files.items())).encode()
    output.mkdir(mode=0o700)
    try:
        (output / 'javascript').mkdir(mode=0o700)
        for name, data in files.items():
            with (output / name).open('xb') as stream:
                stream.write(data)
    except BaseException:
        # Only remove the specific new paths this invocation owns.
        for name in files:
            (output / name).unlink(missing_ok=True)
        (output / 'javascript').rmdir()
        output.rmdir()
        raise
    return evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['preflight', 'verify-build', 'prepare', 'release-gate'])
    parser.add_argument('--node', type=Path)
    parser.add_argument('--source-sha')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    try:
        preflight()
        if args.command == 'preflight':
            return 0
        if args.command == 'release-gate':
            report = json.loads((ROOT / 'ci/release-policy.json').read_bytes())
            # This draft is a readiness reporter, not a key loader or an authorization service.
            if (report['repository'] != 'bitcoinRph/openwhispr-startos' or
                    report['publishable'] is not False or report['releaseStatus'] != 'HOLD' or
                    report['signerMode'] != 'shared' or report['signerLabel'] != 'Satoshi' or
                    report['publisherRawPublicKeySHA256'] != APPROVED_PUBLISHER_RAW_KEY_SHA256 or
                    not report['blockers']):
                raise GateError('unsupported release policy; a new reviewed signer implementation is required')
            print(json_bytes(report).decode(), end='')
            return 3
        if args.node is None:
            raise GateError('an absolute reviewed --node executable is required')
        contract = json.loads((ROOT / 'ci/reviewed-build.json').read_bytes())
        if args.command == 'verify-build':
            verify_build(ROOT, contract, args.node)
        elif args.command == 'prepare':
            if args.source_sha is None or args.output is None:
                raise GateError('--source-sha and --output are required')
            evidence = prepare(ROOT, contract, args.node, args.source_sha, args.output)
            print(json_bytes(evidence).decode(), end='')
        return 0
    except (GateError, OSError, KeyError, TypeError, ValueError) as exc:
        # Never include subprocess output, environment values or bundle text in diagnostics.
        message = str(exc) if isinstance(exc, GateError) else 'invalid input or unavailable local file'
        print(f'HOLD: {message}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
