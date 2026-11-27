# prifly-ext-radar

A prifly extension: read the k3s cluster on hzdocker5 through
[Radar](https://github.com/skyhook-io/radar) (v1.21.5, a Kubernetes web UI with a REST
API) from any session. You ask "what's wrong on hzdocker5's cluster?" and the session answers
from the `radar_*` tools.

- **Read-only.** There is no tool that writes, and the extension can only send `GET`. Every
  tool runs at once; none shows a confirm card.
- No launcher, board, chip or panel. The session instructions it adds to every session are
  `prompt.md`.

## Tools

| Tool              | What it does                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `radar_issues`    | `GET /api/issues` as Markdown, the worst first, with Radar's cause and next step; "No issues" when empty. Optional `namespace`, `kind`, `severity`, `limit`                           |
| `radar_resources` | `GET /api/resources/{kind}`: one line per object (name, namespace, status, age), 100 lines by default; or with `name` one object in full (`/api/resources/{kind}/{namespace}/{name}`) |
| `radar_timeline`  | `GET /api/changes`: recent object changes and Kubernetes events, newest first. `since` (`30m`, `2h`, `1d`, an ISO time), `limit`, `namespace`, `kind`, `name`, `onlyProblems`         |
| `radar_logs`      | `GET /api/pods/{namespace}/{name}/logs`: the last lines of each container (or `container`), `tailLines`, `sinceSeconds`, `previous`. Never the `/logs/stream` variant                 |
| `radar_api`       | A raw GET of a path on the allow-list (`paths.ts`); `/api/resources/...` is refused (use `radar_resources`). Other methods are refused                                                                                       |

What is never reachable, by any tool: exec, pod files and file download, port-forward,
debug and debug-access, environment (and its reveal), kubeconfig, websocket and stream
paths, Secrets (any kind spelled `secret`, `secrets`, `sealedsecrets`), and every route that
writes. `paths.ts` is the one list; `radar-http.ts` checks it before every request, so a
tool cannot bypass it. Resource output hides container `env` values, managed fields and
`last-applied-configuration`.

## How it reaches Radar

Radar runs in auth-proxy mode and trusts two headers. From outside only a Google login gets in;
the extension goes over ssh instead, with the reader's own ssh key (nothing secret is stored in
the repo or the settings):

```
ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -L 127.0.0.1:<local>:127.0.0.1:<remote> \
    root@135.181.4.39 k3s kubectl -n radar port-forward svc/radar <remote>:9280
```

`kubectl port-forward` bypasses Radar's NetworkPolicy, which is intended. Both ends are bound
to 127.0.0.1; the local port is a free one, the remote one a random one (tried again once if it
is taken). Each request sends `X-Auth-Request-Email` and `X-Forwarded-Groups`; without them
Radar answers 401.

- The tunnel opens on the first tool call, waits until `/api/health` answers, and is reused.
  It closes after the idle minutes in the settings (5 by default) and when the extension stops.
- When ssh fails (key refused, host down, unknown host key, WSL distro missing) the tool's
  answer is one sentence saying so.
- **Where ssh runs.** The reader's key lives in WSL (`~/.ssh`), not in the Windows profile. When
  prifly's host is on Windows, ssh is started as `wsl.exe -d <distro> -e ssh ...` (no shell in
  between); on Linux and macOS it is plain `ssh`. The forward is bound to 127.0.0.1 inside WSL
  and reached from Windows through WSL's localhost forwarding.

## Settings

| Setting                          | Default                  |
| -------------------------------- | ------------------------ |
| Cluster host (`sshHost`)         | `135.181.4.39`           |
| ssh user (`sshUser`)             | `root`                   |
| Radar user email (`userEmail`)   | `prifly-radar@hzdocker5` |
| Radar user groups (`userGroups`) | `hz-cluster-admins`      |
| WSL distro, Windows only         | `Ubuntu-20.04`           |
| Close the tunnel after (minutes) | `5`                      |

Host, user and distro are checked before they reach the command line; the email and groups
before they reach a header.

## Develop

```
bun install --frozen-lockfile
bun test                  # renderers (real Radar JSON in test/fixtures), the path list, the tunnel with ssh faked
bun --bun x biome check .
bun --bun x tsc --noEmit
bun test/e2e.ts           # real cluster, real ssh, read-only: prints each tool's answer
```

The issues fixture (`test/fixtures/issues-sample.json`) is written by hand from Radar's
`Issue` type, because the cluster has no issues to capture; the others are real answers.

## What is where

| File                                  | What it is                                                                    |
| ------------------------------------- | ----------------------------------------------------------------------------- |
| `prifly-extension.json`               | The manifest: settings and the `prompt`                                       |
| `prompt.md`                           | The session instructions                                                      |
| `index.ts`                            | What prifly imports: `activate(api)` registers the tools, stop closes the ssh |
| `tools.ts`, `tools-*.ts`              | The tools; `tools-common.ts` is what each does first                          |
| `paths.ts`                            | The allow-list of readable paths                                              |
| `radar-http.ts`                       | The only place that sends a request to Radar (GET only)                       |
| `tunnel.ts`, `real-deps.ts`           | The ssh tunnel's lifecycle, and the real process, port and clock behind it    |
| `config.ts`                           | The settings, checked                                                         |
| `render-*.ts`, `render.ts`, `text.ts` | Radar's JSON as text                                                          |
| `test/`                               | Tests against a fake `api`, a fake ssh and a fake Radar                       |

Import prifly's types with `import type`: they are erased, so the host never needs the package to
run the extension.

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
