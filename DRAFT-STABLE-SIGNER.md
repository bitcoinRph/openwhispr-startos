# Stable-publisher preparation — local draft, not release-ready

This branch reserves **0.1.10:1**, based on the published wrapper release
`v0.1.10` at `0db36325c81a50439295e7d976b94ca8dc33ac47`. It retains the
v0.1.10:0 version definition and supports the signing-only upgrade/downgrade
without changing service credential or configuration formats. The runtime
remains whisper.cpp v1.9.6 plus the Diction gitlink
`e1854f9b83bfa49138d6f2aa797862fab084b074` (v16.1); OpenWhispr desktop
compatibility remains v1.12.5. This is not a newly published application release.

## What exists

- `ci/stable_signer.py`: a **no-key preparer**, not a production signer. It checks
  for publisher-input environment names without reading/printing their values,
  refuses nearer/ancestor `.startos/build.key.pem` markers without opening them,
  binds preparation to a full clean Git commit and initialized reviewed gitlinks,
  checks exact reviewed bundle file hashes and input digest, and compares the
  complete evaluated manifest with its reviewed contract (including JSON types).
- The manifest evaluator uses an explicit Node executable checksum, a clean child
  environment, snapshot bundle bytes, bounded output/deadlines and process-group
  cleanup. This is not a substitute for a disposable-VM or UID-isolated signer.
- Prepared output is restricted to the reviewed JavaScript files, manifest,
  checksum inventory, commit-bound receipt and `NATIVE-QA-NOT-PERFORMED.txt`.
  Every receipt is `publishable: false`, `releaseStatus: HOLD`, and marks **both**
  x86_64 and aarch64 as lacking native QA. Outputs must be outside the source tree.
- The competing GitHub publisher is replaced, in this local branch only, with
  source verification. It no longer creates ephemeral keys or publishes releases.
- `.forgejo/workflows/forgejo-build.yml` is a push-only no-secret prepare workflow
  for `freehold/openwhispr-prepare`. Actions are commit-pinned and fully qualified;
  checkout does not retain credentials. There is no signing job, key-loader,
  release uploader or registry writer. Nothing was pushed or enabled remotely.

## Current hard stop

`ci/reviewed-build.json` is **absent**. Snapshot-contract capture was blocked by
withdrawn tool approval and was not retried. The production `verify-build` and
`prepare` commands therefore fail closed. Synthetic fixture tests of the
preparer do **not** prove a successful real-source preparation artifact.

The bundle was rebuilt twice locally with Node 22.23.4/npm 10.9.9, with matching
hashes. This local reproduction is not fixed-path sandbox reproduction or hosted
prepare proof. Do not invent the missing contract from the prepared receipt or
let a prepare run choose its own trusted hashes.

## Reproducible local checks

```sh
python3 -I -S -B ci/stable_signer.py preflight
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm test
npm run build
node_modules/.bin/prettier --check startos
python3 -I -S -B ci/stable_signer.py release-gate  # expected exit 3 / HOLD
```

Once an independently reviewed bundle/input/full-manifest contract has been
captured and committed in a newly reviewed immutable revision, the intended
no-key interfaces are:

```sh
python3 -I -S -B ci/stable_signer.py verify-build --node /absolute/reviewed/node
python3 -I -S -B ci/stable_signer.py prepare \
  --node /absolute/reviewed/node --source-sha FULL_40_CHARACTER_GIT_COMMIT \
  --output /outside/the/checkout/new-prepared-directory
```

These interfaces never sign, install, upload, publish, provision or create keys.
`release-gate` is a readiness reporter, not signing authorization; there is no
`--publish` bypass. `make install` and legacy developer workspace setup are not
part of this path.

## Blockers before any stable-key use

The machine-readable list is `ci/release-policy.json`. In addition to the missing
reviewed bundle contract:

1. An owner-approved **OpenWhispr-only** public raw-Ed25519-key SHA256 fingerprint
   must be committed. No existing signer was selected or authorized here.
2. A real protected signing executor is not integrated. It must use a fresh
   disposable VM/top-level job, a commit-correlated successful prepare-only run,
   the approved fingerprint and checksum-pinned CLI, strict Base64 PEM transport,
   isolated manifest execution, key cleanup before export, and a short-lived
   protected repository-secret launch/monitor with verified final absence.
   Existing repository and owner-level secret names, writable refs, triggerable
   workflows and VM-runner configuration have **not** been audited here. Never
   provision a repository secret while this preparer or any foreign task is active.
3. No hosted no-secret capability/prepare run, Docker image build, pack/image-save
   compatibility test, or multi-architecture package build has run. The local
   Docker client cannot reach a daemon. Container bases, external FFmpeg COPY and
   whisper.cpp's tag-based clone still require immutable input qualification.
4. The authenticated S9PK body verifier and real payload-corruption regressions
   are not integrated. Header/CLI metadata checks alone cannot clear this gate.
5. Native StartOS fresh-install and prior-version-upgrade acceptance, model
   download/transcription, auth, health, restart and stored-credential preservation
   remain unperformed for **both architectures**. No app was installed or updated.
6. Durable artifact hosting and final source-delivery/consumer verification remain
   unapproved/unproven. No existing v0.1.10 asset may be indexed as a substitute
   for this future per-repository signer build.

Do not activate either workflow or advertise this branch as a usable stable-signer
release. A new reviewed revision and the remaining real gates are required.
