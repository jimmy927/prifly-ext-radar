/**
 * The extension activated on a fake prifly `api`, over a fake ssh (`fake-deps`)
 * and a fake Radar (`fetch` replaced, restored by `restoreFetch` from
 * `afterEach`). Every request that reaches the fake Radar is kept.
 */

import type { ExtensionApi, ExtensionTool, ExtensionToolContext } from "@prifly/extension-api";
import { activate } from "../index";
import { type Fake, fakeDeps } from "./fake-deps";

export type Call = {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: string;
};
export type Route = { path: RegExp; answer: (call: Call) => Response | Promise<Response> };

const realFetch = globalThis.fetch;
export const restoreFetch = (): void => {
  globalThis.fetch = realFetch;
};

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The id of the JSON-RPC request a fake Radar was sent. */
export const idOf = (call: Call): number => (JSON.parse(call.body) as { id: number }).id;

/** A JSON-RPC answer to `call`, as one JSON body or as the SSE stream Radar really sends. */
export function rpcAnswer(
  call: Call,
  reply: { result: unknown } | { error: { code: number; message: string } },
  as: "json" | "sse" = "sse",
): Response {
  const body = JSON.stringify({ jsonrpc: "2.0", id: idOf(call), ...reply });
  return as === "json"
    ? new Response(body, { headers: { "content-type": "application/json" } })
    : new Response(`event: message\ndata: ${body}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
}

/** A tools/call result with one text block. */
export const textResult = (text: string, isError = false): { result: unknown } => ({
  result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) },
});

export type Harness = {
  tools: () => ExtensionTool[];
  call: (name: string, args: Record<string, unknown>) => Promise<string>;
  calls: Call[];
  fake: Fake;
  stop: () => void;
  logs: string[];
};

export function harness(
  routes: Route[],
  options: { settings?: Record<string, unknown>; platform?: string } = {},
): Harness {
  const calls: Call[] = [];
  const logs: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const parsed = new URL(url);
    const call: Call = {
      method: (init?.method ?? "GET").toUpperCase(),
      url,
      path: `${parsed.pathname}${parsed.search}`,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(call);
    const route = routes.find((each) => each.path.test(call.path));
    return route === undefined
      ? json({ error: `no fake route for ${call.path}` }, 404)
      : route.answer(call);
  }) as typeof fetch;

  let registered: ExtensionTool[] = [];
  const api = {
    features: ["settings", "tool-scratchpad"],
    settings: options.settings ?? {},
    log: (event: string) => void logs.push(event),
    tools: {
      register: (tools: ExtensionTool[]) => {
        registered = tools;
      },
    },
  } as unknown as ExtensionApi;
  const fake = fakeDeps(options.platform === undefined ? {} : { platform: options.platform });
  const stop = activate(api, fake.deps);
  const call: Harness["call"] = (name, args) => {
    const tool = registered.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`No tool ${name} registered`);
    const ctx = {
      session: "fake",
      signal: new AbortController().signal,
    } as unknown as ExtensionToolContext;
    return tool.call(args, ctx);
  };
  return { tools: () => registered, call, calls, fake, stop, logs };
}
