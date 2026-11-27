/**
 * The only place that sends a request to Radar's MCP endpoint. It sends one
 * kind of request: a JSON-RPC POST to `/mcp-readonly` (never `/mcp`), always
 * to 127.0.0.1 through the ssh tunnel, always with the two identity headers
 * Radar's auth-proxy mode trusts. Radar's read-only endpoint is stateless
 * Streamable HTTP: no initialize handshake and no session id are needed, and a
 * reply is either one JSON body or a `text/event-stream` with the answer in
 * its `data:` lines.
 */

import type { Config } from "./config";
import { isRadarTool, type RadarTool, toolsOfPage } from "./snapshot";
import type { Tunnel } from "./tunnel";

/** The one path anything is posted to. */
export const MCP_PATH = "/mcp-readonly";
/** `wait_for` and big reads can take a while; a call cut off earlier would say nothing useful. */
export const REQUEST_TIMEOUT_MS = 120_000;
/** More than this in one answer is refused rather than read into memory. */
export const MAX_BODY = 20_000_000;
/** More than this of text goes back to the session; the rest is cut and the cut is said. */
export const MAX_RESULT = 40_000;
export const PROTOCOL_VERSION = "2025-06-18";

export function identityHeaders(config: Config): Record<string, string> {
  return {
    "X-Auth-Request-Email": config.email,
    "X-Forwarded-Groups": config.groups,
    Accept: "application/json",
  };
}

export type Reply<T> = { value: T } | { failure: string };

/** What Radar's error body says ({"error": "..."}), or the start of the body. */
export function errorSentence(status: number, body: string, config: Config): string {
  if (status === 401) {
    return `Radar answered 401: it did not accept the identity headers (check 'Radar user email' ${config.email} and 'Radar user groups' ${config.groups} in the Radar settings).`;
  }
  if (status === 404) {
    return "Radar answered 404 for its read-only MCP endpoint: MCP is not enabled on that Radar (it needs mcp.enabled and --mcp-read-only).";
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

export type Rpc = { result: unknown } | { error: { code: number; message: string } };

type Envelope = { id?: unknown; result?: unknown; error?: unknown };

function asRpc(message: unknown, id: number): Rpc | null {
  if (typeof message !== "object" || message === null) return null;
  const envelope = message as Envelope;
  if (envelope.id !== id) return null;
  if (envelope.error !== undefined && envelope.error !== null) {
    const error = envelope.error as { code?: unknown; message?: unknown };
    return {
      error: {
        code: typeof error.code === "number" ? error.code : 0,
        message: typeof error.message === "string" ? error.message : JSON.stringify(error),
      },
    };
  }
  return "result" in envelope ? { result: envelope.result } : null;
}

/** The payload of each event of an SSE body: its `data:` lines joined by newlines; events end at a blank line. */
function eventData(text: string): string[] {
  return text
    .split(/\r?\n\r?\n/)
    .map((block) =>
      block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n"),
    )
    .filter((data) => data !== "");
}

/** `text` as JSON, or undefined when it is not. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The JSON-RPC answer to request `id` in a reply body, JSON or SSE; a sentence when there is none. */
export function parseRpc(text: string, contentType: string, id: number): Reply<Rpc> {
  const candidates = /text\/event-stream/i.test(contentType) ? eventData(text) : [text];
  for (const candidate of candidates) {
    const parsed = jsonOf(candidate);
    // A JSON body may also be a batch.
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      const found = asRpc(message, id);
      if (found !== null) return { value: found };
    }
  }
  return { failure: `Radar's answer was not a JSON-RPC reply: ${text.slice(0, 200)}` };
}

let nextId = 1;

/**
 * POST one JSON-RPC request to `baseUrl` + `/mcp-readonly`. `baseUrl` is
 * `http://127.0.0.1:<port>`. Exported for the snapshot script, which talks to
 * a local Radar without a tunnel; nothing else uses it directly.
 */
export async function postRpc(
  baseUrl: string,
  config: Config,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<Reply<Rpc>> {
  const id = nextId++;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const answer = await fetch(`${baseUrl}${MCP_PATH}`, {
    method: "POST",
    headers: {
      ...identityHeaders(config),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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
  if (!answer.ok) return { failure: errorSentence(answer.status, text, config) };
  return parseRpc(text, answer.headers.get("content-type") ?? "", id);
}

/** An error that is not worth a second try through a new tunnel: the caller left, or Radar was too slow. */
function endsTheCall(error: unknown, signal: AbortSignal | undefined): string | null {
  if (signal?.aborted === true) return "Cancelled.";
  if (error instanceof Error && error.name === "TimeoutError") {
    return `Radar did not answer within ${REQUEST_TIMEOUT_MS / 1000} s.`;
  }
  return null;
}

/** The answer to a tool call as text: Radar's text content, or one sentence on what went wrong. */
export function resultText(name: string, rpc: Rpc): string {
  if ("error" in rpc) {
    return `Radar refused the call to ${name} (JSON-RPC ${rpc.error.code}): ${rpc.error.message}`;
  }
  const result = (typeof rpc.result === "object" && rpc.result !== null ? rpc.result : {}) as {
    content?: unknown;
    isError?: unknown;
  };
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .map((part: unknown) => {
      const item = part as { type?: unknown; text?: unknown } | null;
      return item?.type === "text" && typeof item.text === "string" ? item.text : "";
    })
    .filter((each) => each !== "")
    .join("\n");
  if (result.isError === true) {
    return `Radar's ${name} tool reported an error: ${text === "" ? "(no message)" : text}`;
  }
  if (text === "") return `Radar's ${name} tool answered with no text.`;
  return text.length <= MAX_RESULT
    ? text
    : `${text.slice(0, MAX_RESULT)}\n… ${text.length - MAX_RESULT} more characters cut: narrow the request (a namespace, a name, a limit).`;
}

/**
 * Call one of Radar's read tools. `name` must be a tool in the checked-in
 * snapshot, or nothing is sent. A request that dies on the connection (a
 * tunnel that went away) closes the tunnel and is sent once more through a
 * new one.
 */
export async function callRadarTool(
  tunnel: Tunnel,
  config: Config,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  if (!isRadarTool(name)) {
    return `Refused: ${name} is not one of Radar's read tools in this extension's list.`;
  }
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const done = await tunnel.use(config, (port) =>
        postRpc(
          `http://127.0.0.1:${port}`,
          config,
          "tools/call",
          { name, arguments: args },
          signal,
        ),
      );
      if ("failure" in done) return done.failure;
      return "failure" in done.value ? done.value.failure : resultText(name, done.value.value);
    } catch (error) {
      const final = endsTheCall(error, signal);
      if (final !== null) return final;
      lastError = error instanceof Error ? error.message : String(error);
      tunnel.drop();
    }
  }
  return `The connection to Radar through the ssh tunnel failed twice (${lastError}).`;
}

/** Every tool in a live `tools/list` (following its cursor), or a sentence on why not. */
export async function fetchAllTools(
  baseUrl: string,
  config: Config,
  signal?: AbortSignal,
): Promise<Reply<RadarTool[]>> {
  const found: RadarTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const reply = await postRpc(
      baseUrl,
      config,
      "tools/list",
      cursor === undefined ? {} : { cursor },
      signal,
    );
    if ("failure" in reply) return reply;
    if ("error" in reply.value) return { failure: reply.value.error.message };
    const tools = toolsOfPage(reply.value.result);
    if (tools === null) return { failure: "Radar's tools/list was not a list of tools." };
    found.push(...tools);
    const next = (reply.value.result as { nextCursor?: unknown }).nextCursor;
    if (typeof next !== "string" || next === "") return { value: found };
    cursor = next;
  }
  return { failure: "Radar's tools/list has too many pages." };
}

/** Radar's current tools through the tunnel, for the drift check; null when they cannot be read. */
export async function listRadarTools(
  tunnel: Tunnel,
  config: Config,
  signal?: AbortSignal,
): Promise<RadarTool[] | null> {
  try {
    const done = await tunnel.use(config, (port) =>
      fetchAllTools(`http://127.0.0.1:${port}`, config, signal),
    );
    return "failure" in done || "failure" in done.value ? null : done.value.value;
  } catch {
    return null;
  }
}
