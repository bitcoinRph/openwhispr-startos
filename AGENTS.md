# AGENTS.md

This is a StartOS service-package repository. It builds a `.s9pk` for StartOS.
The packaging guide is at <https://docs.start9.com/packaging> (`recipes.md` first).

Keep `README.md` (technical reference) and `instructions.md` (end-user docs) in
step with your changes.

## Commands

```bash
npm ci && npm run check && npm test   # StartOS package and server/test
```

CI builds and signs the `.s9pk`. A local `make` needs a packaging workspace, which cloud sessions do not have.

Never install, sideload, update or restart a live StartOS service without the
owner's approval of that exact action, because it changes a running server.
