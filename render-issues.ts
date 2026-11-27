/**
 * Radar's `GET /api/issues` as Markdown: one block per issue, the worst
 * first, with what Radar knows about the cause and the next step. The words
 * of an issue (message, cause) come from the cluster and are data.
 */

import { age, clip, list, num, type Rec, rec, ref, stamp, str } from "./text";

const SEVERITY_ORDER: Record<string, number> = { critical: 0, warning: 1 };

function subject(issue: Rec): string {
  const group = str(issue["group"]);
  const kind = str(issue["kind"]);
  return `${kind}${group === "" ? "" : ` (${group})`} ${ref(str(issue["namespace"]), str(issue["name"]))}`;
}

function facts(issue: Rec, now: number): string[] {
  const out: string[] = [];
  const first = str(issue["first_seen"]);
  if (first !== "" && !first.startsWith("0001")) {
    out.push(`since ${stamp(first)} (${age(first, now)} ago)`);
  }
  const count = num(issue["count"]);
  if (count !== undefined && count > 1) out.push(`${count} occurrences`);
  const restarts = num(issue["restart_count"]);
  if (restarts !== undefined && restarts > 0) {
    const last = str(issue["last_terminated_reason"]);
    out.push(`${restarts} restarts${last === "" ? "" : `, last ended: ${last}`}`);
  }
  if (issue["stuck"] === true) out.push("not expected to recover by itself");
  const affected = rec(issue["affected"]);
  const parts = Object.entries(affected)
    .filter(([, value]) => typeof value === "number" && value > 0)
    .map(([key, value]) => `${String(value)} ${key}`);
  if (parts.length > 0) out.push(`affects ${parts.join(", ")}`);
  return out;
}

function changes(issue: Rec): string[] {
  const found = list(issue["correlated_changes"]).slice(0, 3);
  return found.map((each) => {
    const change = rec(each);
    return `  - recent change: ${str(change["kind"])} ${ref(str(change["namespace"]), str(change["name"]))} ${str(change["changeType"])} ${clip(str(change["summary"]), 160)} (${stamp(str(change["timestamp"]))})`;
  });
}

function block(issue: Rec, now: number): string {
  const severity = str(issue["severity"]).toUpperCase() || "ISSUE";
  const reason = str(issue["reason"]);
  const lines = [`### ${severity}: ${subject(issue)}${reason === "" ? "" : ` — ${reason}`}`];
  const meta = facts(issue, now);
  if (meta.length > 0) lines.push(meta.join("; "));
  const message = str(issue["message"]);
  if (message !== "") lines.push(`Message: ${clip(message, 600)}`);
  const cause = str(issue["cause"]);
  if (cause !== "") lines.push(`Cause: ${clip(cause, 600)}`);
  const action = str(issue["action_primary"]) || str(issue["action"]);
  if (action !== "") lines.push(`Next step: ${clip(action, 400)}`);
  const timing = str(issue["timing_summary"]);
  if (timing !== "") lines.push(`Timing: ${clip(timing, 300)}`);
  lines.push(...changes(issue));
  return lines.join("\n");
}

function unchecked(response: Rec): string[] {
  return list(response["unchecked_sources"]).map((each) => {
    const source = rec(each);
    return `- could not check ${str(source["source"]) || "a source"}: ${str(source["reason"]) || "unknown reason"}`;
  });
}

/** The whole response as Markdown; "No issues" when Radar reports none. */
export function renderIssues(json: unknown, now: number = Date.now()): string {
  const response = rec(json);
  const issues = list(response["issues"]).map(rec);
  const skipped = unchecked(response);
  if (issues.length === 0) {
    return [
      "No issues",
      ...(skipped.length > 0 ? ["", "Radar could not check everything:", ...skipped] : []),
    ].join("\n");
  }
  const sorted = [...issues].sort(
    (a, b) => (SEVERITY_ORDER[str(a["severity"])] ?? 9) - (SEVERITY_ORDER[str(b["severity"])] ?? 9),
  );
  const critical = sorted.filter((issue) => str(issue["severity"]) === "critical").length;
  const matched = num(response["total_matched"]) ?? issues.length;
  const head = [
    `## ${issues.length} issue${issues.length === 1 ? "" : "s"}${matched > issues.length ? ` shown of ${matched}` : ""}`,
    `${critical} critical, ${issues.length - critical} other.`,
  ];
  const tail: string[] = [];
  const hint = str(response["narrowHint"]);
  if (hint !== "") tail.push(`Radar says: ${clip(hint, 300)}`);
  if (skipped.length > 0) tail.push("Radar could not check everything:", ...skipped);
  return [
    ...head,
    "",
    ...sorted.map((issue) => block(issue, now)).flatMap((each) => [each, ""]),
    ...tail,
  ]
    .join("\n")
    .trimEnd();
}
