/**
 * What every `radar_*` tool does first: read the settings, then hand the tool
 * the tunnel. A tool builds its path, asks `radarGet`, and words the answer.
 * Every tool only reads.
 */

import type { ExtensionApi, ExtensionTool } from "@prifly/extension-api";
import { type Config, readConfig } from "./config";
import { parseJson, radarGet } from "./radar-http";
import type { Tunnel } from "./tunnel";

export type Ready = {
  config: Config;
  tunnel: Tunnel;
  signal: AbortSignal;
};

export type ToolSpec = {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  run: (ready: Ready, args: Record<string, unknown>) => Promise<string>;
};

export function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** A whole number >= 0 given as a number or a numeric string; undefined when absent or not one. */
export function intArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) && number >= 0 ? number : undefined;
}

export function boolArg(args: Record<string, unknown>, key: string): boolean {
  const value = args[key];
  return value === true || value === "true";
}

/** A namespace, pod, kind or object name: what Kubernetes names are made of (and `system:node`). */
export const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** The argument `key` when it is a plain name; a refusal sentence when it is something else. */
export function nameArg(
  args: Record<string, unknown>,
  key: string,
): { value: string | undefined } | { refusal: string } {
  const value = stringArg(args, key);
  if (value === undefined) return { value };
  return SEGMENT.test(value)
    ? { value }
    : { refusal: `\`${key}\` is not a valid Kubernetes name: ${value.slice(0, 60)}` };
}

export function clampInt(value: number | undefined, fallback: number, max: number): number {
  return Math.min(Math.max(value ?? fallback, 1), max);
}

/** `path` read from Radar and parsed as JSON, or one sentence on why not. */
export async function getJson(
  ready: Ready,
  path: string,
): Promise<{ value: unknown } | { sentence: string }> {
  const reply = await radarGet(ready.tunnel, ready.config, path, ready.signal);
  if ("failure" in reply) return { sentence: reply.failure };
  const parsed = parseJson(reply.text);
  return "failure" in parsed ? { sentence: parsed.failure } : parsed;
}

export function queryOf(params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, value);
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

export function makeTool(
  apiOf: () => ExtensionApi | null,
  tunnel: Tunnel,
  spec: ToolSpec,
): ExtensionTool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: {
      type: "object",
      properties: spec.properties,
      ...(spec.required === undefined ? {} : { required: spec.required }),
      additionalProperties: false,
    },
    async call(args, ctx) {
      const api = apiOf();
      if (api === null) return "The Radar extension is not ready yet; try again shortly.";
      const found = readConfig(api);
      if ("refusal" in found) return found.refusal;
      try {
        return await spec.run({ config: found.config, tunnel, signal: ctx.signal }, args);
      } catch (error) {
        return `Radar could not be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };
}
