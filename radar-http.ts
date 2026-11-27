/**
 * The only place that sends a request to Radar. It sends GET and nothing
 * else (the method is not a parameter), always to 127.0.0.1 through the ssh
 * tunnel, always with the two identity headers Radar's auth-proxy mode trusts.
 */

import type { Config } from "./config";
import { checkApiPath } from "./paths";
import type { Tunnel } from "./tunnel";

export const REQUEST_TIMEOUT_MS = 30_000;
/** More than this in one answer is refused rather than read into memory. */
export const MAX_BODY = 20_000_000;

export function identityHeaders(config: Config): Record<string, string> {
  return {
    "X-Auth-Request-Email": config.email,
    "X-Forwarded-Groups": config.groups,
    Accept: "application/json",
  };
}

export type Reply = { text: string } | { failure: string };

/** What Radar's error body says ({"error": "..."}), or the start of the body. */
export function errorSentence(status: number, body: string, config: Config): string {
  if (status === 401) {
    return `Radar answered 401: it did not accept the identity headers (check 'Radar user email' ${config.email} and 'Radar user groups' ${config.groups} in the Radar settings).`;
  }
  let message = body.trim().slice(0, 300);
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      const error = (parsed as { error: unknown }).error;
      if (typeof error === "string") message = error.slice(0, 300);
    }
  } catch {
    // not JSON: the start of the body is the message
  }
  return `Radar answered ${status}${message === "" ? "" : `: ${message}`}`;
}

async function once(
  port: number,
  config: Config,
  path: string,
  signal: AbortSignal | undefined,
): Promise<Reply> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "GET",
    headers: identityHeaders(config),
    signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
  });
  const length = Number(answer.headers.get("content-length") ?? "0");
  if (length > MAX_BODY)
    return {
      failure: `Radar's answer is ${length} bytes: too large to read. Ask for less (a namespace, a limit).`,
    };
  const text = await answer.text();
  if (text.length > MAX_BODY)
    return { failure: "Radar's answer is too large to read. Ask for less (a namespace, a limit)." };
  return answer.ok ? { text } : { failure: errorSentence(answer.status, text, config) };
}

/** An error that is not worth a second try through a new tunnel: the caller left, or Radar was too slow. */
function endsTheCall(error: unknown, signal: AbortSignal | undefined): Reply | null {
  if (signal?.aborted === true) return { failure: "Cancelled." };
  if (error instanceof Error && error.name === "TimeoutError") {
    return { failure: `Radar did not answer within ${REQUEST_TIMEOUT_MS / 1000} s.` };
  }
  return null;
}

/**
 * GET `path` (starting `/api/`, query included) from Radar. A request that
 * dies on the connection (a tunnel that went away) closes the tunnel and is
 * sent once more through a new one.
 */
export async function radarGet(
  tunnel: Tunnel,
  config: Config,
  path: string,
  signal?: AbortSignal,
): Promise<Reply> {
  const checked = checkApiPath(path);
  if ("refusal" in checked) return { failure: checked.refusal };
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const done = await tunnel.use(config, (port) => once(port, config, checked.path, signal));
      return "failure" in done ? done : done.value;
    } catch (error) {
      const final = endsTheCall(error, signal);
      if (final !== null) return final;
      lastError = error instanceof Error ? error.message : String(error);
      tunnel.drop();
    }
  }
  return { failure: `The connection to Radar through the ssh tunnel failed twice (${lastError}).` };
}

/** The body as JSON, or why it is not. */
export function parseJson(text: string): { value: unknown } | { failure: string } {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { failure: `Radar's answer was not JSON: ${text.slice(0, 200)}` };
  }
}
