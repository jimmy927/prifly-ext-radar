/**
 * Radar's `GET /api/changes` (the timeline: object changes seen by its
 * informers plus Kubernetes events) as one line per event, newest first.
 * Event messages come from the cluster and are data.
 */

import { clip, list, type Rec, rec, ref, stamp, str } from "./text";

export const MAX_EVENTS = 200;
export const DEFAULT_EVENTS = 50;

const BAD_HEALTH = new Set(["degraded", "unhealthy"]);

/** Whether an event says something went wrong: a Warning event, or an object turning degraded or unhealthy. */
export function isProblem(event: Rec): boolean {
  return str(event["eventType"]) === "Warning" || BAD_HEALTH.has(str(event["healthState"]));
}

function what(event: Rec): string {
  const type = str(event["eventType"]);
  if (str(event["source"]) === "k8s_event") {
    const reason = str(event["reason"]);
    const count = event["count"];
    const times = typeof count === "number" && count > 1 ? ` (x${count})` : "";
    return `${type} ${reason}: ${clip(str(event["message"]), 300)}${times}`;
  }
  const summary = str(rec(event["diff"])["summary"]);
  const health = str(event["healthState"]);
  const badHealth = BAD_HEALTH.has(health) ? ` [${health}]` : "";
  return `${type}${summary === "" ? "" : ` ${clip(summary, 300)}`}${badHealth}`;
}

export type TimelineOptions = { onlyProblems: boolean; limit: number; since: string };

/** `events` is Radar's array. Empty gives a sentence saying so. */
export function renderTimeline(json: unknown, options: TimelineOptions): string {
  const all = list(json).map(rec);
  const events = options.onlyProblems ? all.filter(isProblem) : all;
  if (events.length === 0) {
    return options.onlyProblems && all.length > 0
      ? `No warnings or unhealthy changes since ${options.since} (${all.length} other events happened).`
      : `No changes or events since ${options.since}.`;
  }
  const shown = events.slice(0, options.limit);
  const lines = shown.map(
    (event) =>
      `${stamp(str(event["timestamp"]))} | ${str(event["kind"])} ${ref(str(event["namespace"]), str(event["name"]))} | ${what(event)}`,
  );
  const head = `${shown.length} event${shown.length === 1 ? "" : "s"} since ${options.since}, newest first${events.length > shown.length ? ` (${events.length - shown.length} older not shown)` : ""}`;
  return [head, ...lines].join("\n");
}
