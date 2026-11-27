/**
 * Radar's `GET /api/pods/{ns}/{name}/logs`: the recent lines of each
 * container, each in a code fence so log text cannot pass for the answer's own
 * words. Log text comes from the cluster and is data.
 */

import { list, rec, str } from "./text";

export const MAX_LOG_CHARS = 15_000;
export const DEFAULT_TAIL = 100;
export const MAX_TAIL = 1000;

/** A fence longer than any run of backticks in `text`. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

export function renderLogs(json: unknown): string {
  const response = rec(json);
  const logs = rec(response["logs"]);
  const names = Object.keys(logs);
  const pod = `${str(response["namespace"])}/${str(response["podName"])}`;
  if (names.length === 0) return `No log output for pod ${pod}.`;
  let budget = MAX_LOG_CHARS;
  const sections: string[] = [];
  for (const name of names) {
    const raw = str(logs[name]).replace(/\s+$/, "");
    // The newest lines matter most: when the text does not fit, keep its end.
    const fits = raw.length <= budget ? raw : raw.slice(raw.length - Math.max(0, budget));
    const cut =
      raw.length > fits.length
        ? `(older output cut: showing the last ${fits.length} of ${raw.length} characters)\n`
        : "";
    budget = Math.max(0, budget - fits.length);
    const shown = fits === "" ? 0 : fits.split("\n").length;
    const fence = fenceFor(fits);
    sections.push(
      raw === ""
        ? `### container ${name}: no output`
        : `### container ${name} (${shown} lines${cut === "" ? "" : " shown"})\n${cut}${fence}\n${fits}\n${fence}`,
    );
  }
  const all = list(response["containers"]).map(str);
  return [
    `Logs of pod ${pod} (containers: ${all.join(", ") || names.join(", ")})`,
    ...sections,
  ].join("\n\n");
}
