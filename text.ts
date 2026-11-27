/**
 * Small helpers the renderers share: reading loosely typed JSON without
 * trusting its shape, and shortening text.
 */

export type Rec = Record<string, unknown>;

export function rec(value: unknown): Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : {};
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** `text` on one line, cut to `max` characters with an ellipsis. */
export function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

/** `3d`, `5h`, `12m`, `40s` between a timestamp and `now`; "?" when the timestamp is not one. */
export function age(timestamp: string, now: number): string {
  const then = Date.parse(timestamp);
  if (Number.isNaN(then)) return "?";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 90) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** `2026-11-27 00:52:38Z` for an ISO timestamp; the input when it is not one. */
export function stamp(timestamp: string): string {
  const then = Date.parse(timestamp);
  return Number.isNaN(then)
    ? timestamp
    : `${new Date(then).toISOString().slice(0, 19).replace("T", " ")}Z`;
}

/** `namespace/name`, or just `name` for a cluster-scoped object. */
export function ref(namespace: string, name: string): string {
  return namespace === "" ? name : `${namespace}/${name}`;
}
