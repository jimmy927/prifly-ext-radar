import { afterEach, describe, expect, test } from "bun:test";
import { MAX_RESULT, MCP_PATH, parseRpc, resultText } from "../radar-http";
import { driftOf, loadSnapshot, radarName, sessionName } from "../snapshot";
import { harness, json, restoreFetch, rpcAnswer, textResult } from "./harness";

afterEach(restoreFetch);

const snapshot = loadSnapshot();

/** Lets the background drift read run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !done(); tries++) await settle();
}

/** A fake Radar that answers every tools/call with `text`, and the tools/list the snapshot holds. */
const radar = (text = "all quiet", as: "json" | "sse" = "sse") => [
  {
    path: new RegExp(`^${MCP_PATH}$`),
    answer: (call: Parameters<typeof rpcAnswer>[0]) => {
      const { method } = JSON.parse(call.body) as { method: string };
      return method === "tools/list"
        ? rpcAnswer(call, { result: { tools: snapshot.tools } }, as)
        : rpcAnswer(call, textResult(text), as);
    },
  },
];

describe("the snapshot", () => {
  test("holds Radar's read tools, each with its description and an object schema", () => {
    expect(snapshot.radarVersion).toBe("v1.21.5");
    expect(snapshot.tools.length).toBeGreaterThanOrEqual(28);
    const names = snapshot.tools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of snapshot.tools) {
      expect(sessionName(tool.name)).toMatch(/^[a-z][a-z0-9_]{0,47}$/);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.inputSchema["type"]).toBe("object");
    }
    for (const wanted of [
      "issues",
      "get_dashboard",
      "diagnose",
      "get_pod_logs",
      "list_resources",
      "get_resource",
      "search",
      "get_changes",
      "get_events",
    ]) {
      expect(names).toContain(wanted);
    }
  });

  test("has no tool that writes or runs anything", () => {
    for (const tool of snapshot.tools) {
      expect(tool.name).not.toMatch(
        /^(manage_|apply_|patch_|delete_|exec_|curl_|collect_application_evidence)/,
      );
    }
  });

  test("keeps Radar's server instructions", () => {
    expect(snapshot.instructions).toContain("WHICH TOOL");
  });

  test("names the session side and back", () => {
    expect(sessionName("issues")).toBe("radar_issues");
    expect(radarName("radar_issues")).toBe("issues");
    expect(radarName("radar_exec_pod")).toBeUndefined();
    expect(radarName("issues")).toBeUndefined();
  });

  test("drift names what was added, removed and changed", () => {
    const [first, second, ...rest] = snapshot.tools;
    if (first === undefined || second === undefined) throw new Error("snapshot too small");
    const live = [
      { ...first, description: `${first.description} (new)` },
      ...rest,
      { name: "brand_new", description: "x", inputSchema: { type: "object" } },
    ];
    expect(driftOf(live)).toEqual({
      added: ["brand_new"],
      removed: [second.name],
      changed: [first.name],
    });
    expect(driftOf(snapshot.tools)).toEqual({ added: [], removed: [], changed: [] });
  });
});

describe("the tool list", () => {
  test("is every snapshot tool under its radar_ name with Radar's own text, and opens no tunnel", () => {
    const h = harness([]);
    const tools = h.tools();
    expect(tools.map((tool) => tool.name)).toEqual(
      snapshot.tools.map((tool) => `radar_${tool.name}`),
    );
    for (const [at, tool] of tools.entries()) {
      expect(tool.description).toBe(snapshot.tools[at]?.description ?? "?");
      expect(tool.inputSchema).toEqual(snapshot.tools[at]?.inputSchema ?? {});
    }
    expect(h.fake.procs).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
    expect(h.logs).toContain("activated");
  });
});

describe("a tool call", () => {
  test("posts tools/call to /mcp-readonly with the identity headers and Radar's name and arguments", async () => {
    const h = harness(radar("3 issues"));
    expect(await h.call("radar_issues", { namespace: "radar" })).toBe("3 issues");
    const [first] = h.calls;
    expect(first?.method).toBe("POST");
    expect(first?.path).toBe("/mcp-readonly");
    expect(first?.url.startsWith("http://127.0.0.1:")).toBe(true);
    expect(first?.headers["x-auth-request-email"]).toBe("prifly-radar@hzdocker5");
    expect(first?.headers["x-forwarded-groups"]).toBe("hz-cluster-admins");
    expect(first?.headers["accept"]).toBe("application/json, text/event-stream");
    expect(first?.headers["content-type"]).toBe("application/json");
    expect(first?.headers["mcp-protocol-version"]).toBe("2025-06-18");
    expect(JSON.parse(first?.body ?? "{}")).toMatchObject({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "issues", arguments: { namespace: "radar" } },
    });
    expect(h.fake.procs).toHaveLength(1);
  });

  test("reads a plain JSON reply the same as an SSE one", async () => {
    const h = harness(radar("as json", "json"));
    expect(await h.call("radar_get_dashboard", {})).toBe("as json");
  });

  test("sends only POST /mcp-readonly, and never /mcp", async () => {
    const h = harness(radar());
    await h.call("radar_issues", {});
    await h.call("radar_get_dashboard", {});
    await h.call("radar_list_resources", { kind: "pods" });
    for (const call of h.calls) {
      expect(call.method).toBe("POST");
      expect(call.path === "/mcp-readonly").toBe(true);
    }
  });

  test("checks once per activation that Radar's list is the snapshot's, and logs a difference", async () => {
    const h = harness([
      {
        path: /^\/mcp-readonly$/,
        answer: (call) =>
          (JSON.parse(call.body) as { method: string }).method === "tools/list"
            ? rpcAnswer(call, {
                result: {
                  tools: [{ name: "brand_new", description: "x", inputSchema: { type: "object" } }],
                },
              })
            : rpcAnswer(call, textResult("ok")),
      },
    ]);
    expect(h.logs).not.toContain("snapshot-drift");
    await h.call("radar_issues", {});
    await until(() => h.logs.includes("snapshot-drift"));
    await h.call("radar_issues", {});
    await settle();
    expect(h.logs.filter((each) => each === "snapshot-drift")).toHaveLength(1);
    const lists = h.calls.filter((call) => call.body.includes('"tools/list"'));
    expect(lists).toHaveLength(1);
  });

  test("a matching list logs nothing", async () => {
    const h = harness(radar());
    await h.call("radar_issues", {});
    await until(() => h.calls.some((call) => call.body.includes('"tools/list"')));
    await settle();
    expect(h.logs).not.toContain("snapshot-drift");
  });

  test("the answer does not wait for the drift read", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = harness([
      {
        path: /^\/mcp-readonly$/,
        answer: async (call) => {
          if ((JSON.parse(call.body) as { method: string }).method === "tools/list") await gate;
          return rpcAnswer(call, textResult("quick"));
        },
      },
    ]);
    expect(await h.call("radar_issues", {})).toBe("quick");
    release();
    await settle();
  });

  test("says so when the Radar settings are wrong, before anything is sent", async () => {
    const h = harness(radar(), { settings: { sshHost: "bad host;rm" } });
    expect(await h.call("radar_issues", {})).toContain("Cluster host");
    expect(h.calls).toHaveLength(0);
    expect(h.fake.procs).toHaveLength(0);
  });
});

describe("the allow-list", () => {
  test("a tool name outside the snapshot is not registered, so it cannot be called", () => {
    const h = harness(radar());
    for (const name of ["radar_exec_pod", "radar_curl_service", "radar_manage_workload"]) {
      expect(() => h.call(name, {})).toThrow("No tool");
    }
    expect(h.tools().map((tool) => tool.name)).not.toContain("radar_exec_pod");
  });

  test("callRadarTool refuses a name outside the snapshot with no request and no tunnel", async () => {
    const { callRadarTool } = await import("../radar-http");
    const { Tunnel } = await import("../tunnel");
    const { fakeDeps } = await import("./fake-deps");
    const h = harness(radar());
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    const config = {
      host: "h",
      user: "u",
      email: "e",
      groups: "g",
      wslDistro: "d",
      idleMs: 60_000,
    };
    for (const name of [
      "exec_pod",
      "curl_service",
      "manage_workload",
      "delete_resource",
      "Issues",
      "issues ",
      "",
      "../mcp",
    ]) {
      const answer = await callRadarTool(tunnel, config, name, {});
      expect(answer).toStartWith("Refused:");
    }
    expect(h.calls).toHaveLength(0);
    expect(fake.procs).toHaveLength(0);
  });
});

describe("what comes back", () => {
  test("an isError result is one sentence plus Radar's message", async () => {
    const h = harness([
      {
        path: /^\/mcp-readonly$/,
        answer: (call) => rpcAnswer(call, textResult("namespace not found: nope", true)),
      },
    ]);
    expect(await h.call("radar_list_resources", { kind: "pods", namespace: "nope" })).toBe(
      "Radar's list_resources tool reported an error: namespace not found: nope",
    );
  });

  test("a JSON-RPC error says which call was refused", async () => {
    const h = harness([
      {
        path: /^\/mcp-readonly$/,
        answer: (call) => rpcAnswer(call, { error: { code: -32602, message: "bad arguments" } }),
      },
    ]);
    expect(await h.call("radar_issues", { severity: 5 })).toBe(
      "Radar refused the call to issues (JSON-RPC -32602): bad arguments",
    );
  });

  test("an answer over 40 kB is cut and says so", async () => {
    const h = harness(radar("x".repeat(MAX_RESULT + 123)));
    const answer = await h.call("radar_get_pod_logs", { namespace: "radar", name: "p" });
    expect(answer.startsWith("x".repeat(MAX_RESULT))).toBe(true);
    expect(answer).toContain("123 more characters cut");
    expect(answer.length).toBeLessThan(MAX_RESULT + 200);
  });

  test("an answer of exactly the limit is not cut", () => {
    const text = "y".repeat(MAX_RESULT);
    expect(resultText("issues", textResult(text))).toBe(text);
    expect(resultText("issues", textResult(""))).toBe("Radar's issues tool answered with no text.");
  });

  test("401, 404 and 500 each give one sentence", async () => {
    for (const [status, part] of [
      [401, "did not accept the identity headers"],
      [404, "MCP is not enabled"],
      [500, "Radar answered 500: boom"],
    ] as const) {
      const h = harness([
        { path: /^\/mcp-readonly$/, answer: () => json({ error: "boom" }, status) },
      ]);
      expect(await h.call("radar_issues", {})).toContain(part);
    }
  });

  test("a reply that is not JSON-RPC is said so", async () => {
    const h = harness([
      { path: /^\/mcp-readonly$/, answer: () => new Response("<html>hi</html>", { status: 200 }) },
    ]);
    expect(await h.call("radar_issues", {})).toContain("not a JSON-RPC reply");
  });

  test("a failed ssh tunnel is one sentence", async () => {
    const h = harness(radar());
    h.fake.probeAnswer = () => false;
    const waiting = h.call("radar_issues", {});
    const proc = await new Promise<(typeof h.fake.procs)[number]>((resolve) => {
      const look = (): void => {
        const found = h.fake.procs[0];
        if (found === undefined) setTimeout(look, 0);
        else resolve(found);
      };
      look();
    });
    proc.die(255, "root@135.181.4.39: Permission denied (publickey).");
    expect(await waiting).toContain("ssh was refused");
  });

  test("a connection that dies is tried once more through a new tunnel", async () => {
    let attempts = 0;
    const h = harness([
      {
        path: /^\/mcp-readonly$/,
        answer: (call) => {
          attempts++;
          if (attempts === 1) throw new Error("socket closed");
          return rpcAnswer(call, textResult("second time"));
        },
      },
    ]);
    expect(await h.call("radar_issues", {})).toBe("second time");
    expect(h.fake.procs).toHaveLength(2);
    expect(h.fake.procs[0]?.killed).toBe(true);
  });

  test("twice dead is one sentence", async () => {
    const h = harness([
      {
        path: /^\/mcp-readonly$/,
        answer: () => {
          throw new Error("socket closed");
        },
      },
    ]);
    expect(await h.call("radar_issues", {})).toContain("failed twice (socket closed)");
  });
});

describe("parsing a reply", () => {
  const message = (id: number, result: unknown): string =>
    JSON.stringify({ jsonrpc: "2.0", id, result });

  test("takes the answer to our id from a JSON body", () => {
    expect(parseRpc(message(7, { ok: 1 }), "application/json", 7)).toEqual({
      value: { result: { ok: 1 } },
    });
  });

  test("takes it from the right message of a stream, past notifications and comments", () => {
    const stream = `: ping\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n\nevent: message\ndata: ${message(3, "mine")}\n\n`;
    expect(parseRpc(stream, "text/event-stream; charset=utf-8", 3)).toEqual({
      value: { result: "mine" },
    });
  });

  test("joins an event's data lines", () => {
    const body = message(5, { a: 1 });
    const half = body.indexOf(",");
    const stream = `event: message\r\ndata: ${body.slice(0, half)}\r\ndata: ${body.slice(half)}\r\n\r\n`;
    expect(parseRpc(stream, "text/event-stream", 5)).toEqual({ value: { result: { a: 1 } } });
  });

  test("takes it from a batch", () => {
    const batch = JSON.stringify([
      { jsonrpc: "2.0", id: 1, result: "other" },
      { jsonrpc: "2.0", id: 2, result: "ours" },
    ]);
    expect(parseRpc(batch, "application/json", 2)).toEqual({ value: { result: "ours" } });
  });

  test("an answer to another id, or none, is a failure", () => {
    expect("failure" in parseRpc(message(1, "x"), "application/json", 2)).toBe(true);
    expect("failure" in parseRpc("", "text/event-stream", 2)).toBe(true);
  });

  test("keeps a JSON-RPC error's code and message", () => {
    const text = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "no" } });
    expect(parseRpc(text, "application/json", 1)).toEqual({
      value: { error: { code: -32601, message: "no" } },
    });
  });
});
