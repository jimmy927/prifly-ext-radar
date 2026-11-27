/**
 * The real machine behind `Tunnel`: a spawned ssh, a free port from the
 * kernel, a health probe over `fetch`, the clock. The only file that starts a
 * process.
 */

import { createServer } from "node:net";
import type { Config } from "./config";
import { identityHeaders } from "./radar-http";
import { OPEN_TIMEOUT_MS, type Proc, type TunnelDeps } from "./tunnel";

const KEEP = 8_000;

function spawnProc(command: string[]): Proc {
  let printed = "";
  const child = Bun.spawn(command, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // The host runs detached with no console: without this every ssh.exe or wsl.exe opens a window.
    windowsHide: true,
  });
  const decoder = new TextDecoder();
  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    for await (const chunk of stream) printed = (printed + decoder.decode(chunk)).slice(-KEEP);
  };
  void pump(child.stdout).catch(() => undefined);
  void pump(child.stderr).catch(() => undefined);
  return {
    exited: child.exited.then(
      (code) => code,
      () => 1,
    ),
    output: () => printed,
    kill: () => child.kill(),
  };
}

function freeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

async function healthy(port: number, config: Config): Promise<boolean> {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/api/health`, {
      method: "GET",
      headers: identityHeaders(config),
      signal: AbortSignal.timeout(2_000),
    });
    await answer.arrayBuffer();
    return answer.ok;
  } catch {
    return false;
  }
}

export function realDeps(): TunnelDeps {
  return {
    launch: spawnProc,
    freePort: freeLocalPort,
    // Away from the well-known ports, and different for each tunnel so two prifly hosts do not meet.
    remotePort: () => 20_000 + Math.floor(Math.random() * 40_000),
    probe: healthy,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    later: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    now: () => Date.now(),
    platform: process.platform,
    systemRoot: process.env["SystemRoot"],
    openTimeoutMs: OPEN_TIMEOUT_MS,
    pollMs: 300,
  };
}
