/**
 * An end-to-end check against the real cluster, not part of `bun test`: run
 * `bun test/e2e.ts`. It activates the extension on a minimal fake api with
 * the manifest's default settings, calls Radar's read tools the way a session
 * would (this opens the real ssh tunnel with your ssh key), prints every
 * answer, and closes the tunnel. Everything it calls only reads.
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

async function call(name: string, args: Record<string, unknown>, show = 3_000): Promise<string> {
  const tool = registered.find((each) => each.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const ctx = {
    session: "e2e",
    signal: new AbortController().signal,
  } as unknown as ExtensionToolContext;
  console.log(`\n===== ${name} ${JSON.stringify(args)} =====`);
  const started = Date.now();
  const answer = await tool.call(args, ctx);
  console.log(
    answer.length > show ? `${answer.slice(0, show)}\n… (${answer.length} chars)` : answer,
  );
  console.log(`(${Date.now() - started} ms, ${answer.length} chars)`);
  return answer;
}

const stop = activate(api, realDeps());
try {
  console.log(`${registered.length} tools: ${registered.map((each) => each.name).join(" ")}`);
  await call("radar_issues", {});
  await call("radar_get_dashboard", {});
  const pods = await call("radar_list_resources", { kind: "pods", namespace: "radar" });
  await call("radar_get_changes", { since: "1h" });
  const pod = /\b(radar-[a-z0-9]+-[a-z0-9]+)\b/.exec(pods)?.[1];
  if (pod === undefined) throw new Error("no radar pod found in the pod list");
  await call("radar_get_pod_logs", { namespace: "radar", name: pod, tail_lines: 5 });
} finally {
  stop();
}
