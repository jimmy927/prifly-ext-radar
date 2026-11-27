/**
 * Writes `radar-tools.json`: Radar's `/mcp-readonly` `initialize` instructions
 * and `tools/list`, as the extension lists them. Read-only, like everything
 * here. Not part of `bun test`.
 *
 *   bun scripts/make-snapshot.ts --radar-version v1.21.5
 *       over the real ssh tunnel to hzdocker5 (your ssh key), the default
 *   bun scripts/make-snapshot.ts --url http://127.0.0.1:19280 --radar-version v1.21.5
 *       against a Radar already listening (for example `radar --mcp-catalog-only --mcp-read-only`)
 *   bun scripts/make-snapshot.ts --check
 *       writes nothing; says what differs from the checked-in file (exit 1 when something does)
 */

import { type Config, DEFAULTS } from "../config";
import { fetchAllTools, postRpc } from "../radar-http";
import { realDeps } from "../real-deps";
import { driftOf, loadSnapshot, type Snapshot } from "../snapshot";
import { Tunnel } from "../tunnel";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const config: Config = {
  host: DEFAULTS.sshHost,
  user: DEFAULTS.sshUser,
  email: DEFAULTS.userEmail,
  groups: DEFAULTS.userGroups,
  wslDistro: DEFAULTS.wslDistro,
  idleMs: DEFAULTS.idleMinutes * 60_000,
};

async function read(baseUrl: string): Promise<Snapshot> {
  const init = await postRpc(
    baseUrl,
    config,
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "prifly-ext-radar-snapshot", version: "1" },
    },
    undefined,
  );
  if ("failure" in init) throw new Error(init.failure);
  if ("error" in init.value) throw new Error(init.value.error.message);
  const result = init.value.result as {
    instructions?: unknown;
    serverInfo?: { version?: unknown };
  };
  const listed = await fetchAllTools(baseUrl, config);
  if ("failure" in listed) throw new Error(listed.failure);
  const reported = result.serverInfo?.version;
  return {
    radarVersion: flag("--radar-version") ?? (typeof reported === "string" ? reported : "unknown"),
    instructions: typeof result.instructions === "string" ? result.instructions : "",
    tools: listed.value
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

const url = flag("--url");
let live: Snapshot;
if (url !== undefined) {
  live = await read(url);
} else {
  const tunnel = new Tunnel(realDeps());
  try {
    const done = await tunnel.use(config, (port) => read(`http://127.0.0.1:${port}`));
    if ("failure" in done) throw new Error(done.failure);
    live = done.value;
  } finally {
    tunnel.close();
  }
}

const drift = driftOf(live.tools);
const same =
  drift.added.length + drift.removed.length + drift.changed.length === 0 &&
  live.instructions === loadSnapshot().instructions &&
  live.radarVersion === loadSnapshot().radarVersion;
console.log(`${live.tools.length} tools, Radar ${live.radarVersion}`);
console.log(same ? "Same as the checked-in snapshot." : `Differs: ${JSON.stringify(drift)}`);
if (args.includes("--check")) process.exit(same ? 0 : 1);
await Bun.write(
  new URL("../radar-tools.json", import.meta.url),
  `${JSON.stringify(live, null, 2)}\n`,
);
console.log("Wrote radar-tools.json");
