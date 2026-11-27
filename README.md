# prifly-ext-radar

A prifly extension: read the k3s cluster on hzdocker5 through
[Radar](https://github.com/skyhook-io/radar) (v1.21.5, a Kubernetes web UI) from any session.
You ask "what's wrong on hzdocker5's cluster?" and the session answers from Radar's own read
tools, exposed as `radar_*` tools.

- **A thin proxy.** Radar has a built-in MCP server; its read-only endpoint `/mcp-readonly`
  offers the read tools (secret-redacted logs, diagnose, dashboard, search, topology, Helm,
  Prometheus, ...). Each is registered here under `radar_<name>` with Radar's own description and
  input schema, and a call is a JSON-RPC `tools/call` to that endpoint. Nothing is rendered here.
- **Read-only.** The extension only ever POSTs to `/mcp-readonly` (never `/mcp`), and only for a
  tool name in the checked-in snapshot. No write tool, no `exec_pod`, no `curl_service` is on the
  list. Every tool runs at once; none shows a confirm card.
- No launcher, board, chip or panel. The session instructions it adds to every session are
  `prompt.md`.

## Tools

The list is `radar-tools.json`, a snapshot of Radar's `/mcp-readonly` `tools/list` and server
instructions, so prifly shows the tools without opening an ssh tunnel. Radar's name `issues`
becomes `radar_issues`; `get_pod_logs` becomes `radar_get_pod_logs`. The answer is the text
content of Radar's result, cut at 40 000 characters (the cut is said). A result Radar marks as an
error comes back as one sentence plus Radar's message; HTTP failures (401, 404, 5xx) and
JSON-RPC errors each come back as one sentence.

Radar's protocol here is stateless Streamable HTTP: no `initialize` handshake and no session id
are needed for `tools/list` and `tools/call`. Requests send
`Accept: application/json, text/event-stream` and `MCP-Protocol-Version: 2025-06-18`; a reply may
be one JSON body or a `text/event-stream` and both are read.

### Keeping the snapshot current

```
bun scripts/make-snapshot.ts --radar-version v1.21.5   # over the real tunnel, writes radar-tools.json
bun scripts/make-snapshot.ts --check                   # what differs from the checked-in file
bun scripts/make-snapshot.ts --url http://127.0.0.1:19280 --radar-version v1.21.5   # a local Radar
```

After the first answer of each activation the extension also reads Radar's live `tools/list`
once and logs `snapshot-drift` (names added, removed, changed) when it is not the snapshot. A
new Radar tool does not appear until the snapshot is regenerated and reviewed, which is the point
of the allow-list.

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
Radar answers 401. `/mcp-readonly` must be switched on in Radar (`mcp.enabled` and
`--mcp-read-only`); until then it answers 404 and the tools say so.

- The tunnel opens on the first tool call, waits until `GET /api/health` answers (the only GET
  the extension sends), and is reused. It closes after the idle minutes in the settings (5 by
  default) and when the extension stops.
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
bun test                  # JSON-RPC framing, the allow-list, errors, truncation, the snapshot, the tunnel with ssh faked
bun --bun x biome check .
bun --bun x tsc --noEmit
bun test/e2e.ts           # real cluster, real ssh, read-only: prints each tool's answer
```

## What is where

| File                        | What it is                                                                    |
| --------------------------- | ----------------------------------------------------------------------------- |
| `prifly-extension.json`     | The manifest: settings and the `prompt`                                       |
| `prompt.md`                 | The session instructions                                                      |
| `index.ts`                  | What prifly imports: `activate(api)` registers the tools, stop closes the ssh |
| `tools.ts`                  | One `radar_*` tool per snapshot tool; the once-per-activation drift check     |
| `snapshot.ts`               | Loads `radar-tools.json`; the allow-list; the drift comparison                |
| `radar-tools.json`          | Snapshot of Radar's read-only `tools/list` and server instructions            |
| `radar-http.ts`             | The only place that sends a request to Radar's MCP endpoint (POST only)       |
| `scripts/make-snapshot.ts`  | Regenerates (or checks) the snapshot from a live Radar                        |
| `tunnel.ts`, `real-deps.ts` | The ssh tunnel's lifecycle, and the real process, port and clock behind it    |
| `config.ts`                 | The settings, checked                                                         |
| `test/`                     | Tests against a fake `api`, a fake ssh and a fake Radar                       |

Import prifly's types with `import type`: they are erased, so the host never needs the package to
run the extension.

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
