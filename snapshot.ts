/**
 * The checked-in snapshot of Radar's read-only tool list (`radar-tools.json`,
 * made by `bun scripts/make-snapshot.ts` from a live `/mcp-readonly`). It is
 * what prifly lists at activation, so no ssh tunnel is needed to show the
 * tools, and it is the allow-list: only a name in it is ever sent.
 */

import snapshotFile from "./radar-tools.json";

export type RadarTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type Snapshot = {
  /** The Radar version the snapshot was made from. */
  radarVersion: string;
  /** What the server says about itself in `initialize`; Radar's own advice on which tool to use when. */
  instructions: string;
  tools: RadarTool[];
};

const snapshot = snapshotFile as unknown as Snapshot;

export function loadSnapshot(): Snapshot {
  return snapshot;
}

const names = new Set(snapshot.tools.map((tool) => tool.name));

/** Whether `name` (Radar's own name, without our `radar_` prefix) is a tool in the snapshot. */
export function isRadarTool(name: string): boolean {
  return names.has(name);
}

/** The tool a session sees: Radar's name under our prefix. */
export const PREFIX = "radar_";

/** `issues` -> `radar_issues`. */
export function sessionName(name: string): string {
  return `${PREFIX}${name}`;
}

/** The Radar tool name for a session-side name, or undefined for one that is not in the snapshot. */
export function radarName(sessionSide: string): string | undefined {
  if (!sessionSide.startsWith(PREFIX)) return undefined;
  const name = sessionSide.slice(PREFIX.length);
  return names.has(name) ? name : undefined;
}

/** The tools of a `tools/list` result (one page), or null when it does not look like one. */
export function toolsOfPage(result: unknown): RadarTool[] | null {
  if (typeof result !== "object" || result === null) return null;
  const list = (result as { tools?: unknown }).tools;
  if (!Array.isArray(list)) return null;
  const found: RadarTool[] = [];
  for (const each of list as unknown[]) {
    const item = each as { name?: unknown; description?: unknown; inputSchema?: unknown } | null;
    if (typeof item?.name !== "string") return null;
    found.push({
      name: item.name,
      description: typeof item.description === "string" ? item.description : "",
      inputSchema:
        typeof item.inputSchema === "object" && item.inputSchema !== null
          ? (item.inputSchema as Record<string, unknown>)
          : { type: "object" },
    });
  }
  return found;
}

/** What differs between the snapshot and a live list: names added, names gone, names whose text or schema changed. */
export function driftOf(
  live: RadarTool[],
  expected: RadarTool[] = snapshot.tools,
): { added: string[]; removed: string[]; changed: string[] } {
  const before = new Map(expected.map((tool) => [tool.name, tool]));
  const after = new Map(live.map((tool) => [tool.name, tool]));
  const added = [...after.keys()].filter((name) => !before.has(name)).sort();
  const removed = [...before.keys()].filter((name) => !after.has(name)).sort();
  const changed = [...after.keys()]
    .filter((name) => {
      const old = before.get(name);
      const now = after.get(name);
      return (
        old !== undefined &&
        now !== undefined &&
        (old.description !== now.description ||
          JSON.stringify(old.inputSchema) !== JSON.stringify(now.inputSchema))
      );
    })
    .sort();
  return { added, removed, changed };
}
