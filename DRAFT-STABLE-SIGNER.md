# Shared "Satoshi" publisher — local draft, not release-ready

This branch reserves **0.1.10:1**, based on the published wrapper release `v0.1.10`
(`0db36325c81a50439295e7d976b94ca8dc33ac47`). It keeps the v0.1.10:0 version
definition and supports the signing-only upgrade and downgrade without changing
credential or configuration formats.

The runtime is unchanged:

- whisper.cpp v1.9.6
- Diction gitlink `e1854f9b83bfa49138d6f2aa797862fab084b074` (v16.1)
- OpenWhispr desktop compatibility v1.12.5

Only the release notes changed: they now name the shared publisher.

## Publisher identity

The owner approved one shared Ed25519 publisher, labeled **Satoshi**, for `openwhispr`,
`excalidraw` and `hyperframes`. This replaces the earlier per-repository choice. The
pinned public identity is the SHA-256 of the raw 32-byte public key:

```
1275c4ddc07dcbb0b7f279a94d2474f2ed7eb7a71fbd7f2e1f4794f3aac5a107
```

The private key stays with the owner. It is never sent to Forgejo or GitHub and never
becomes a CI secret.

## Signing design: build without the key, re-sign locally

1. **No-key hosted candidate.** The workflow `.forgejo/workflows/forgejo-candidate.yml`
   runs only on pushes to the `freehold/openwhispr-candidate` branch. It runs the existing
   preparation gates, then `ci/satoshi_signer.py build-candidate`. That command:
   - clones the exact clean commit fresh with `--no-local`;
   - copies in the reviewed bundle;
   - sets the squashfs input trees to umask 022 and owner 1000:1000;
   - packs x86_64 with pinned start-cli 2.5.0 and a **disposable** key, then deletes the
     key;
   - checks the packed manifest against the reviewed contract;
   - uploads `openwhispr_x86_64.candidate.s9pk`, `candidate.json`, `SHA256SUMS` and
     `NATIVE-QA-NOT-PERFORMED.txt`, all marked `publishable: false`.
2. **Local re-sign.** The owner or operator runs `ci/satoshi_signer.py resign`. It needs
   no Docker and runs no package code. In order, it:
   - re-authenticates the candidate with the pinned independent verifier;
   - checks the key file by path with `openssl`: mode 0600, owned by the operator,
     unencrypted Ed25519, approved fingerprint;
   - copies the key into a private temporary workspace as canonical PKCS#8;
   - runs pinned `start-cli s9pk edit pkg.s9pk manifest .`;
   - deletes the key copy before any output exists;
   - verifies the signed package again.

   The signed package is accepted only if its root commitment, every member
   (path/type/size/BLAKE3) and its manifest equal the candidate's, and its embedded
   publisher equals the approved fingerprint.
3. **Downstream re-verification.** `ci/satoshi_signer.py verify-signed` runs on the exact
   bytes fetched from durable hosting.

`start-cli 2.5.0` writes `edit manifest` output with a different member layout, but the
signed root sighash stays the same. So equality is checked through the authenticated
commitment and member digests, not raw file bytes.

The earlier prepare-only workflow (`forgejo-build.yml`, proven by run 1842) and
`stable_signer.py prepare` are unchanged. `release-gate` reports status only; it does not
authorize signing, and it has no `--publish` bypass.

## Exact commands

```sh
# no-key local/CI gates
python3 -I -S -B ci/stable_signer.py preflight
npm ci --ignore-scripts --no-audit --no-fund && npm run check && npm test && npm run build
node_modules/.bin/prettier --check startos
python3 -I -S -B ci/stable_signer.py verify-build --node /abs/reviewed/node   # node sha256 pinned
python3 -I -S -B ci/stable_signer.py release-gate                             # expected exit 3 (HOLD)

# pre-sign check of the downloaded candidate (no key)
python3 -I -S -B ci/satoshi_signer.py candidate-check --package CAND.s9pk --arch x86_64 \
  --source-sha FULL_SHA --source-root /abs/clean/checkout --sha256 SHA_FROM_RUN_LOG \
  --start-cli /abs/start-cli --verifier /abs/s9pk-v2-verify

# KEY-BEARING local re-sign (owner/operator only; key passed by path, never via env)
python3 -I -S -B ci/satoshi_signer.py resign --package CAND.s9pk --arch x86_64 \
  --source-sha FULL_SHA --source-root /abs/clean/checkout --sha256 SHA_FROM_RUN_LOG \
  --start-cli /abs/start-cli --verifier /abs/s9pk-v2-verify \
  --key-file /abs/private/key.pem --output /abs/new/output-dir

# post-sign / downstream verification (no key)
python3 -I -S -B ci/satoshi_signer.py verify-signed --package SIGNED.s9pk --arch x86_64 \
  --source-sha FULL_SHA --source-root /abs/clean/checkout --sha256 SIGNED_SHA \
  --start-cli /abs/start-cli --verifier /abs/s9pk-v2-verify
```

The real-tool end-to-end tests run only when these four variables are set:

- `SATOSHI_E2E_START_CLI`
- `SATOSHI_E2E_VERIFIER`
- `SATOSHI_E2E_NODE`
- `SATOSHI_E2E_DOCKER` (must point to a synthetic OCI test double)

They use disposable keys only.

## Remaining blockers

Status is HOLD and `publishable: false`. The machine-readable list is in
`ci/release-policy.json` under `blockers`.

- **Hosted candidate run.** None has happened. It must prove three things:
  Docker/BuildKit OCI export, root-runner ownership normalization (the squashfs pins
  depend on it) and artifact transport.
- **Real-key re-sign.** Not yet performed.
- **Mutable build inputs.** Container bases, the FFmpeg COPY image, whisper.cpp's tag
  clone and apt inputs are not frozen.
- **Verifier custody.** The independent verifier binary needs durable custody. Its sha256
  is pinned in the policy.
- **Native QA.** x86_64 StartOS QA is not done; it needs a fresh install and an upgrade
  from the installed 0.1.10:0. aarch64 has been neither built nor QA'd.
- **Publication.** Public corresponding-source delivery, durable hosting and registry
  signer authorization are not done.

Do not advertise this branch as a usable stable-signer release.
