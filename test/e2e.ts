/**
 * An end-to-end check against the real cluster, not part of `bun test`: run
 * `bun test/e2e.ts`. It activates the extension on a minimal fake api with
 * the manifest's default settings, calls each tool the way a session would
 * (this opens the real ssh tunnel with your ssh key), prints every answer, and
 * closes the tunnel. Everything it calls only reads.
 */

import type { ExtensionApi, ExtensionTool, ExtensionToolContext } from "@prifly/extension-api";
import { activate } from "../index";
import { realDeps } from "../real-deps";

let registered: ExtensionTool[] = [];
const api = {
  features: ["settings"],
  settings: {},
  log: (event: string, fields?: Record<string, unknown>) => console.error("log", event, fields),
  tools: {
    register: (tools: ExtensionTool[]) => {
      registered = tools;
    },
  },
} as unknown as ExtensionApi;

async function call(name: string, args: Record<string, unknown>): Promise<void> {
  const tool = registered.find((each) => each.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const ctx = {
    session: "e2e",
    signal: new AbortController().signal,
  } as unknown as ExtensionToolContext;
  console.log(`\n===== ${name} ${JSON.stringify(args)} =====`);
  const started = Date.now();
  console.log(await tool.call(args, ctx));
  console.log(`(${Date.now() - started} ms)`);
}

const stop = activate(api, realDeps());
try {
  await call("radar_issues", {});
  await call("radar_resources", { kind: "pods", namespace: "radar" });
  await call("radar_resources", { kind: "nodes" });
  await call("radar_timeline", { since: "1h", limit: 8 });
  const pods = await registered
    .find((each) => each.name === "radar_resources")
    ?.call({ kind: "pods", namespace: "radar" }, {
      signal: new AbortController().signal,
    } as unknown as ExtensionToolContext);
  const pod = /radar\/(radar-[a-z0-9-]+)/.exec(pods ?? "")?.[1];
  if (pod === undefined) throw new Error("no radar pod found");
  await call("radar_logs", { namespace: "radar", pod, tailLines: 5 });
  await call("radar_resources", { kind: "pods", namespace: "radar", name: pod });
  await call("radar_api", { path: "/api/namespaces" });
  await call("radar_api", { path: "/api/pods/radar/x/exec" });
  await call("radar_api", { path: "/api/namespaces", method: "POST" });
} finally {
  stop();
}
