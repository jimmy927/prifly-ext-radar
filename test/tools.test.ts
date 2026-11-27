import { afterEach, describe, expect, test } from "bun:test";
import { harness, json, type Route, restoreFetch } from "./harness";

afterEach(restoreFetch);

const fixture = async (name: string): Promise<unknown> =>
  await Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).json();

async function routes(): Promise<Route[]> {
  return [
    { path: /^\/api\/health$/, answer: () => json({ status: "healthy" }) },
    { path: /^\/api\/issues/, answer: async () => json(await fixture("issues-empty.json")) },
    {
      path: /^\/api\/resources\/pods\/radar\/[^/?]+$/,
      answer: async () => json(await fixture("pod-get.json")),
    },
    {
      path: /^\/api\/resources\/pods\?/,
      answer: async () => json(await fixture("pods-summary.json")),
    },
    { path: /^\/api\/changes/, answer: async () => json(await fixture("changes.json")) },
    {
      path: /^\/api\/pods\/radar\/[^/]+\/logs/,
      answer: async () => json(await fixture("logs.json")),
    },
    { path: /^\/api\/namespaces$/, answer: async () => json(await fixture("namespaces.json")) },
  ];
}

describe("the tool list", () => {
  test("is five read tools and nothing that writes", async () => {
    const h = harness(await routes());
    expect(h.tools().map((tool) => tool.name)).toEqual([
      "radar_issues",
      "radar_resources",
      "radar_timeline",
      "radar_logs",
      "radar_api",
    ]);
    expect(h.logs).toContain("activated");
    for (const tool of h.tools()) expect(tool.description).toStartWith("Read-only.");
  });

  test("opens nothing until a tool is called", async () => {
    const h = harness(await routes());
    expect(h.fake.procs).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
  });
});

describe("what every request carries", () => {
  test("GET to 127.0.0.1 with the two identity headers, through one ssh", async () => {
    const h = harness(await routes());
    await h.call("radar_issues", {});
    await h.call("radar_resources", { kind: "pods", namespace: "radar" });
    const real = h.calls.filter((call) => !call.path.startsWith("/api/health"));
    expect(real.length).toBe(2);
    for (const call of h.calls) {
      expect(call.method).toBe("GET");
      expect(call.url.startsWith("http://127.0.0.1:40000/")).toBe(true);
      expect(call.headers["x-auth-request-email"]).toBe("prifly-radar@hzdocker5");
      expect(call.headers["x-forwarded-groups"]).toBe("hz-cluster-admins");
    }
    expect(h.fake.procs).toHaveLength(1);
  });

  test("uses the settings: host, user, email and groups", async () => {
    const h = harness(await routes(), {
      settings: {
        sshHost: "10.1.2.3",
        sshUser: "ops",
        userEmail: "me@example.com",
        userGroups: "g1,g2",
      },
    });
    await h.call("radar_issues", {});
    expect(h.fake.procs[0]?.command.join(" ")).toContain("ops@10.1.2.3");
    expect(h.calls.at(-1)?.headers["x-auth-request-email"]).toBe("me@example.com");
    expect(h.calls.at(-1)?.headers["x-forwarded-groups"]).toBe("g1,g2");
  });

  test("refuses a setting that could inject an ssh option or a header line", async () => {
    const bad = harness(await routes(), { settings: { sshHost: "-oProxyCommand=evil" } });
    expect(await bad.call("radar_issues", {})).toBe(
      "The Radar setting 'Cluster host' is not a host name or address.",
    );
    const crlf = harness(await routes(), { settings: { userEmail: "a@b\r\nX-Evil: 1" } });
    expect(await crlf.call("radar_issues", {})).toContain("characters a header cannot carry");
    expect(bad.fake.procs).toHaveLength(0);
    expect(crlf.fake.procs).toHaveLength(0);
  });

  test("on Windows ssh goes through wsl.exe", async () => {
    const h = harness(await routes(), { platform: "win32" });
    await h.call("radar_issues", {});
    expect(h.fake.procs[0]?.command.slice(1, 5)).toEqual(["-d", "Ubuntu-20.04", "-e", "ssh"]);
  });
});

describe("radar_issues", () => {
  test("answers 'No issues' for the real empty answer, and passes its filters on", async () => {
    const h = harness(await routes());
    expect(
      await h.call("radar_issues", {
        namespace: "hz",
        severity: "Critical",
        kind: "Pod,Node",
        limit: 5,
      }),
    ).toBe("No issues");
    expect(h.calls.at(-1)?.path).toBe(
      "/api/issues?namespace=hz&kind=Pod%2CNode&severity=critical&limit=5",
    );
  });

  test("renders a Radar answer with issues as Markdown", async () => {
    const h = harness([
      {
        path: /^\/api\/(health|issues)/,
        answer: async (call) =>
          call.path.includes("health") ? json({}) : json(await fixture("issues-sample.json")),
      },
    ]);
    const text = await h.call("radar_issues", {});
    expect(text).toContain("### CRITICAL: Pod hz/api-7c9d6b-x2k4p — CrashLoopBackOff");
  });

  test("refuses a bad severity or namespace before any request", async () => {
    const h = harness(await routes());
    expect(await h.call("radar_issues", { severity: "meh" })).toBe(
      "`severity` is critical or warning.",
    );
    expect(await h.call("radar_issues", { namespace: "a/../b" })).toContain(
      "not a valid Kubernetes name",
    );
    expect(h.calls).toHaveLength(0);
  });
});

describe("radar_resources", () => {
  test("lists a kind compactly", async () => {
    const h = harness(await routes());
    const text = await h.call("radar_resources", { kind: "pods", namespace: "radar" });
    expect(text).toContain("2 pods (name | status | age)");
    expect(h.calls.at(-1)?.path).toBe("/api/resources/pods?namespace=radar&include=summary");
  });

  test("gets one object, with _ for a cluster-wide kind", async () => {
    const h = harness([
      { path: /^\/api\/health$/, answer: () => json({}) },
      {
        path: /^\/api\/resources\/nodes\/_\/hzdocker5$/,
        answer: () => json({ resource: { kind: "Node", metadata: { name: "hzdocker5" } } }),
      },
    ]);
    expect(await h.call("radar_resources", { kind: "nodes", name: "hzdocker5" })).toContain(
      '"name": "hzdocker5"',
    );
    expect(h.calls.at(-1)?.path).toBe("/api/resources/nodes/_/hzdocker5");
  });

  test("never reads Secrets, in any spelling", async () => {
    const h = harness(await routes());
    for (const kind of ["secrets", "Secret", "SECRETS"]) {
      expect(await h.call("radar_resources", { kind })).toBe(
        "Secrets are not readable through this extension.",
      );
      expect(await h.call("radar_resources", { kind, namespace: "radar", name: "x" })).toBe(
        "Secrets are not readable through this extension.",
      );
    }
    expect(h.calls).toHaveLength(0);
  });

  test("needs a kind and refuses odd names", async () => {
    const h = harness(await routes());
    expect(await h.call("radar_resources", {})).toContain("Give `kind`");
    expect(await h.call("radar_resources", { kind: "pods/../x" })).toContain("plural kind name");
    expect(await h.call("radar_resources", { kind: "pods", name: "a b" })).toContain(
      "not a valid Kubernetes name",
    );
  });
});

describe("radar_timeline", () => {
  test("asks for the window and renders the events", async () => {
    const h = harness(await routes());
    const text = await h.call("radar_timeline", {
      since: "30m",
      limit: 3,
      namespace: "hzdocker5-index",
      kind: "Deployment",
    });
    expect(text.split("\n")[0]).toStartWith("3 events since 30m, newest first");
    const url = new URL(`http://x${h.calls.at(-1)?.path}`);
    expect(url.pathname).toBe("/api/changes");
    expect(url.searchParams.get("limit")).toBe("3");
    expect(url.searchParams.get("namespace")).toBe("hzdocker5-index");
    expect(url.searchParams.get("kind")).toBe("Deployment");
    const since = Date.parse(url.searchParams.get("since") ?? "");
    expect(Math.abs(Date.now() - 30 * 60_000 - since)).toBeLessThan(5_000);
  });

  test("refuses a since it cannot read", async () => {
    const h = harness(await routes());
    for (const since of ["yesterday", "90d", "0m", "2999-01-01T00:00:00Z"]) {
      expect(await h.call("radar_timeline", { since })).toContain("`since` is a duration");
    }
    expect(h.calls).toHaveLength(0);
  });
});

describe("radar_logs", () => {
  test("reads the one-shot log, never the stream", async () => {
    const h = harness(await routes());
    const text = await h.call("radar_logs", {
      namespace: "radar",
      pod: "radar-6f7df89944-7c2kd",
      container: "radar",
      tailLines: 5,
      previous: true,
    });
    expect(text).toContain("### container radar (5 lines)");
    const path = h.calls.at(-1)?.path ?? "";
    expect(path).toBe(
      "/api/pods/radar/radar-6f7df89944-7c2kd/logs?container=radar&tailLines=5&previous=true",
    );
    expect(path).not.toContain("stream");
  });

  test("clamps the tail and needs a namespace and a pod", async () => {
    const h = harness(await routes());
    await h.call("radar_logs", { namespace: "radar", pod: "p", tailLines: 999_999 });
    expect(h.calls.at(-1)?.path).toContain("tailLines=1000");
    expect(await h.call("radar_logs", { namespace: "radar" })).toContain(
      "Give `namespace` and `pod`",
    );
  });

  test("a pod Radar does not know is one sentence", async () => {
    const h = harness([
      { path: /^\/api\/health$/, answer: () => json({}) },
      { path: /logs/, answer: () => json({ error: 'Pod not found: pod "nope" not found' }, 404) },
    ]);
    expect(await h.call("radar_logs", { namespace: "radar", pod: "nope" })).toBe(
      'Radar answered 404: Pod not found: pod "nope" not found',
    );
  });
});

describe("radar_api", () => {
  test("reads an allowed path", async () => {
    const h = harness(await routes());
    expect(await h.call("radar_api", { path: "/api/namespaces" })).toContain('"hzdocker5-index"');
    expect(
      await h.call("radar_api", {
        path: "/api/issues",
        query: { namespace: "hz", limit: 3 },
        method: "get",
      }),
    ).toBe(JSON.stringify(await fixture("issues-empty.json")));
    expect(h.calls.at(-1)?.path).toBe("/api/issues?namespace=hz&limit=3");
  });

  test("refuses every method but GET, before any request", async () => {
    const h = harness(await routes());
    for (const method of ["POST", "put", "DELETE", "PATCH", "HEAD", "OPTIONS"]) {
      expect(await h.call("radar_api", { path: "/api/namespaces", method })).toContain(
        "only reads (GET)",
      );
    }
    expect(h.calls).toHaveLength(0);
    expect(h.fake.procs).toHaveLength(0);
  });

  test("refuses the paths that are not reads, before any request", async () => {
    const h = harness(await routes());
    for (const path of [
      "/api/pods/radar/radar-1/exec",
      "/api/pods/radar/radar-1/files/download",
      "/api/portforwards",
      "/api/pods/radar/radar-1/debug-access",
      "/api/pods/radar/radar-1/environment",
      "/api/kubeconfig",
      "/api/events/stream",
      "/api/pods/radar/radar-1/logs/stream",
      "/api/resources/secrets",
    ]) {
      expect(await h.call("radar_api", { path })).toStartWith("Refused:");
    }
    expect(h.calls).toHaveLength(0);
    expect(h.fake.procs).toHaveLength(0);
  });

  test("cuts a long answer", async () => {
    const h = harness([
      { path: /^\/api\/health$/, answer: () => json({}) },
      { path: /^\/api\/events/, answer: () => new Response("x".repeat(50_000)) },
    ]);
    const text = await h.call("radar_api", { path: "/api/events" });
    expect(text.length).toBeLessThan(20_300);
    expect(text).toContain("30000 more characters cut");
  });
});

describe("when Radar or the tunnel fails", () => {
  test("a 401 says the identity headers were not accepted", async () => {
    const h = harness([
      { path: /^\/api\/health$/, answer: () => json({}) },
      {
        path: /^\/api\/issues/,
        answer: () => json({ authMode: "proxy", error: "authentication required" }, 401),
      },
    ]);
    expect(await h.call("radar_issues", {})).toContain(
      "Radar answered 401: it did not accept the identity headers",
    );
  });

  test("ssh failing is one sentence in the tool's answer, not a throw", async () => {
    const h = harness(await routes());
    h.fake.probeAnswer = (proc) => {
      if (proc !== undefined && !proc.killed)
        proc.die(255, "root@135.181.4.39: Permission denied (publickey).");
      return false;
    };
    expect(await h.call("radar_issues", {})).toBe(
      "ssh was refused by root@135.181.4.39: your ssh key is not accepted there (or not loaded in the ssh agent).",
    );
  });

  test("a connection that dies mid-call is retried once through a new tunnel", async () => {
    let first = true;
    const h = harness([
      { path: /^\/api\/health$/, answer: () => json({}) },
      {
        path: /^\/api\/issues/,
        answer: () => {
          if (first) {
            first = false;
            throw new Error("ECONNRESET");
          }
          return json({ issues: [], total: 0, total_matched: 0 });
        },
      },
    ]);
    expect(await h.call("radar_issues", {})).toBe("No issues");
    expect(h.fake.procs).toHaveLength(2);
    expect(h.fake.procs[0]?.killed).toBe(true);
  });

  test("a non-JSON answer is one sentence", async () => {
    const h = harness([
      { path: /^\/api\/health$/, answer: () => json({}) },
      { path: /^\/api\/issues/, answer: () => new Response("<html>bad gateway</html>") },
    ]);
    expect(await h.call("radar_issues", {})).toContain("Radar's answer was not JSON");
  });
});

describe("closing", () => {
  test("stopping the extension closes the tunnel and answers later calls with a sentence", async () => {
    const h = harness(await routes());
    await h.call("radar_issues", {});
    h.stop();
    expect(h.fake.procs[0]?.killed).toBe(true);
    expect(await h.call("radar_issues", {})).toBe(
      "The Radar extension is not ready yet; try again shortly.",
    );
  });

  test("the tunnel closes after the idle minutes in the settings", async () => {
    const h = harness(await routes(), { settings: { idleMinutes: 2 } });
    await h.call("radar_issues", {});
    h.fake.advance(119_000);
    expect(h.fake.procs[0]?.killed).toBe(false);
    h.fake.advance(2_000);
    expect(h.fake.procs[0]?.killed).toBe(true);
  });
});

describe("radar_api and resources", () => {
  test("never returns raw resources, whose env values radar_resources hides", async () => {
    const pod = {
      kind: "Pod",
      spec: { containers: [{ env: [{ name: "TOKEN", value: "s3cret-value" }] }] },
    };
    const h = harness([
      { path: /^\/api\/health$/, answer: () => json({}) },
      { path: /^\/api\/resources/, answer: () => json({ resource: pod, items: [pod] }) },
    ]);
    for (const path of ["/api/resources/pods/radar/p", "/api/resources/deployments"]) {
      const text = await h.call("radar_api", { path });
      expect(text).toStartWith("Refused:");
      expect(text).not.toContain("s3cret-value");
    }
    expect(h.calls).toHaveLength(0);
    const own = await h.call("radar_resources", { kind: "pods", namespace: "radar", name: "p" });
    expect(own).toContain('"name": "TOKEN"');
    expect(own).not.toContain("s3cret-value");
  });
});

describe("closing during an open", () => {
  test("a stop while ssh is still coming up kills that ssh", async () => {
    const h = harness([{ path: /^\/api\/health$/, answer: () => json({}) }]);
    h.fake.probeAnswer = () => {
      h.stop();
      return true;
    };
    expect(await h.call("radar_api", { path: "/api/namespaces" })).toBe(
      "The Radar extension is stopped.",
    );
    expect(h.fake.procs[0]?.killed).toBe(true);
  });
});
