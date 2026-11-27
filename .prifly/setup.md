---
setup:
  - bun install --frozen-lockfile
---

A prifly extension (Radar, read-only cluster access over ssh), built and tested with Bun. The gate, set in
git config `prifly.gate`, is `bun test`, `bun x biome check .` and `bun x tsc --noEmit`.

The install reads `bun.lock` and never rewrites it. `.gitattributes` keeps files LF on
checkout, which biome needs on a Windows machine with `core.autocrlf=true`.

Relies on `bun` being on PATH. Tests fake ssh and `fetch` and never touch the real cluster, so
no ssh key or network is needed to run them. `bun test/e2e.ts` is the one real-cluster check and is not part of the gate.
