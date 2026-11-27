/**
 * The MCP tools every session sees as `mcp__prifly__radar_*`: one for each
 * read tool in the snapshot of Radar's `/mcp-readonly` (`radar-tools.json`),
 * with Radar's own description and input schema, each a thin proxy to
 * `tools/call`. The list comes from the snapshot, so prifly shows the tools
 * without opening an ssh tunnel. All of them only read; none asks the reader
 * first.
 */

import type { ExtensionApi, ExtensionTool } from "@prifly/extension-api";
import { type Config, readConfig } from "./config";
import { callRadarTool, listRadarTools } from "./radar-http";
import { driftOf, loadSnapshot, sessionName } from "./snapshot";
import type { Tunnel } from "./tunnel";

const NOT_OBJECT = "The arguments of a radar_* tool are an object of named values.";

export function radarTools(api: () => ExtensionApi | null, tunnel: Tunnel): ExtensionTool[] {
  const tools = loadSnapshot().tools;
  let driftChecked = false;

  /** Once per activation, after the first answer: tell the log when Radar's list is not the snapshot's. */
  async function checkDrift(given: ExtensionApi, config: Config): Promise<void> {
    if (driftChecked || !tunnel.isOpen) return;
    driftChecked = true;
    const live = await listRadarTools(tunnel, config);
    if (live === null) return;
    const found = driftOf(live);
    if (found.added.length + found.removed.length + found.changed.length > 0) {
      given.log("snapshot-drift", {
        added: found.added.join(","),
        removed: found.removed.join(","),
        changed: found.changed.join(","),
      });
    }
  }

  async function run(
    given: ExtensionApi,
    config: Config,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<string> {
    try {
      const answer = await callRadarTool(tunnel, config, name, args, signal);
      // In the background: the answer never waits for the drift read.
      void checkDrift(given, config).catch(() => undefined);
      return answer;
    } catch (error) {
      return `Radar could not be read: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  return tools.map((tool) => ({
    name: sessionName(tool.name),
    description: tool.description,
    inputSchema: tool.inputSchema,
    async call(args, ctx) {
      const given = api();
      if (given === null) return "The Radar extension is not ready yet; try again shortly.";
      const found = readConfig(given);
      if ("refusal" in found) return found.refusal;
      if (typeof args !== "object" || args === null || Array.isArray(args)) return NOT_OBJECT;
      return await run(given, found.config, tool.name, args, ctx.signal);
    },
  }));
}
