/**
 * The MCP tools every session sees as `mcp__prifly__radar_*`. All of them
 * only read; none asks the reader first.
 */

import type { ExtensionApi, ExtensionTool } from "@prifly/extension-api";
import { apiTool } from "./tools-api";
import { makeTool } from "./tools-common";
import { issuesTool } from "./tools-issues";
import { logsTool } from "./tools-logs";
import { resourcesTool } from "./tools-resources";
import { timelineTool } from "./tools-timeline";
import type { Tunnel } from "./tunnel";

export function radarTools(api: () => ExtensionApi | null, tunnel: Tunnel): ExtensionTool[] {
  const specs = [issuesTool, resourcesTool, timelineTool, logsTool, apiTool];
  return specs.map((spec) => makeTool(api, tunnel, spec));
}
