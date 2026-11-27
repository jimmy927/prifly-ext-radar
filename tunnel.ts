/**
 * The ssh tunnel to Radar. One ssh process runs `k3s kubectl port-forward` on
 * the cluster host and forwards a free local port to it, both ends bound to
 * 127.0.0.1. It is opened on the first call that needs it, shared by every
 * later call, closed after the configured idle time and when the extension
 * stops. Everything that touches the machine (the process, a free port, the
 * probe, the clock) is a dependency, so the tests run the whole lifecycle with
 * ssh faked.
 */

import { type Config, RADAR_PORT, REMOTE_NAMESPACE, REMOTE_SERVICE } from "./config";

/** A running child process, as much of it as the tunnel needs. */
export type Proc = {
  /** Resolves with the exit code when the process is gone. */
  exited: Promise<number>;
  /** What it has printed so far (stdout and stderr), most recent part. */
  output(): string;
  kill(): void;
};

export type TunnelDeps = {
  launch(command: string[]): Proc;
  /** A port nobody listens on, on 127.0.0.1 of the machine that runs the tunnel's local end. */
  freePort(): Promise<number>;
  /** A port for kubectl to listen on, on the cluster host. */
  remotePort(): number;
  /** Whether Radar answers its health check through the local port. */
  probe(port: number, config: Config): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** Runs `fn` after `ms`; the returned function cancels it. */
  later(fn: () => void, ms: number): () => void;
  now(): number;
  platform: string;
  /** `%SystemRoot%`, for finding wsl.exe on a Windows host. */
  systemRoot: string | undefined;
  /** How long to wait for Radar to answer after ssh starts. */
  openTimeoutMs: number;
  pollMs: number;
};

type Open = { proc: Proc; port: number; key: string };

export const OPEN_TIMEOUT_MS = 30_000;

/** The ssh arguments (everything after `ssh`). Pure, so a test can read the exact line. */
export function sshArgs(config: Config, localPort: number, remotePort: number): string[] {
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-T",
    "-L",
    `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
    `${config.user}@${config.host}`,
    "k3s",
    "kubectl",
    "-n",
    REMOTE_NAMESPACE,
    "port-forward",
    REMOTE_SERVICE,
    `${remotePort}:${RADAR_PORT}`,
  ];
}

/**
 * The whole command. ssh runs where the reader's key is: inside WSL when the
 * host is Windows (`wsl.exe -e` runs it without a shell), plain ssh otherwise.
 */
export function sshCommand(
  config: Config,
  localPort: number,
  remotePort: number,
  platform: string,
  systemRoot: string | undefined,
): string[] {
  const args = sshArgs(config, localPort, remotePort);
  if (platform !== "win32") return ["ssh", ...args];
  const wsl = `${systemRoot ?? "C:\\Windows"}\\System32\\wsl.exe`;
  return [wsl, "-d", config.wslDistro, "-e", "ssh", ...args];
}

/** One clear sentence for an ssh that did not give a tunnel, from what it printed. */
export function explainFailure(output: string, config: Config): string {
  const text = output.replaceAll("\0", "").trim();
  const where = `${config.user}@${config.host}`;
  const rules: [RegExp, string][] = [
    [
      /permission denied|no supported authentication|too many authentication/i,
      `ssh was refused by ${where}: your ssh key is not accepted there (or not loaded in the ssh agent).`,
    ],
    [
      /host key verification failed|remote host identification has changed/i,
      `ssh does not trust the host key of ${config.host}: connect to it once by hand (ssh ${where}) to accept it.`,
    ],
    [
      /could not resolve|name or service not known|no route to host|timed out|connection refused|network is unreachable|connection closed|connection reset/i,
      `The cluster host ${config.host} is not reachable over ssh (down, or no network).`,
    ],
    [
      /no such file or directory.*ssh|ssh: command not found|executable file not found|cannot find the file/i,
      "ssh is not installed where the extension runs it.",
    ],
    [
      /no distribution|distro|wsl/i,
      `WSL could not start the distro '${config.wslDistro}' to run ssh (set the right one in the Radar settings).`,
    ],
    [/k3s: command not found|kubectl.*not found/i, `k3s is not installed for ${where}.`],
    [
      /forbidden|unauthorized|cannot get resource/i,
      `${where} is not allowed to port-forward to Radar: ${firstLine(text)}`,
    ],
  ];
  for (const [pattern, sentence] of rules) if (pattern.test(text)) return sentence;
  const first = firstLine(text);
  return first === ""
    ? `The ssh tunnel to ${where} closed before Radar answered.`
    : `The ssh tunnel to ${where} failed: ${first}`;
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((each) => each.trim() !== "") ?? "";
  return line.trim().slice(0, 200);
}

const PORT_TAKEN = /unable to listen|address already in use|cannot listen to port|bind:/i;

export class Tunnel {
  private open: Open | null = null;
  private opening: Promise<{ port: number } | { failure: string }> | null = null;
  private inUse = 0;
  private cancelIdle: (() => void) | null = null;
  private stopped = false;

  private readonly deps: TunnelDeps;

  constructor(deps: TunnelDeps) {
    this.deps = deps;
  }

  /** Whether an ssh process is up now (for the status line and the tests). */
  get isOpen(): boolean {
    return this.open !== null;
  }

  /**
   * Runs `fn` with the local port of a working tunnel, opening one if needed.
   * The tunnel is not closed while any `fn` is running; the idle clock starts
   * when the last one finishes. A failure to open is a sentence, not a throw.
   */
  async use<T>(
    config: Config,
    fn: (port: number) => Promise<T>,
  ): Promise<{ value: T } | { failure: string }> {
    const ready = await this.ensure(config);
    if ("failure" in ready) return ready;
    this.inUse++;
    this.cancelIdle?.();
    this.cancelIdle = null;
    try {
      return { value: await fn(ready.port) };
    } finally {
      this.inUse--;
      this.armIdle(config);
    }
  }

  /** Close the tunnel now, whatever is using it (extension stop, or a tunnel that stopped answering). */
  close(): void {
    this.stopped = true;
    this.drop();
  }

  /** Forget a tunnel that stopped answering, so the next call opens a new one. */
  drop(): void {
    this.cancelIdle?.();
    this.cancelIdle = null;
    const open = this.open;
    this.open = null;
    open?.proc.kill();
  }

  private armIdle(config: Config): void {
    if (this.inUse > 0 || this.open === null) return;
    this.cancelIdle?.();
    this.cancelIdle = this.deps.later(() => {
      this.cancelIdle = null;
      if (this.inUse === 0) this.drop();
    }, config.idleMs);
  }

  private keyOf(config: Config): string {
    return `${config.user}@${config.host}|${config.wslDistro}|${config.email}|${config.groups}`;
  }

  private async ensure(config: Config): Promise<{ port: number } | { failure: string }> {
    if (this.stopped) return { failure: "The Radar extension is stopped." };
    const key = this.keyOf(config);
    if (this.open !== null && this.open.key !== key) this.drop();
    if (this.open !== null) return { port: this.open.port };
    this.opening ??= this.openOnce(config, key).finally(() => {
      this.opening = null;
    });
    return await this.opening;
  }

  private async openOnce(
    config: Config,
    key: string,
  ): Promise<{ port: number } | { failure: string }> {
    let last = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await this.tryOpen(config, key);
      if ("port" in result) return { port: result.port };
      last = result.failure;
      if (!result.retry) break;
    }
    return { failure: last };
  }

  /** Keep a tunnel that answered; one that answered after `close()` is killed instead. */
  private adopt(open: Open): { port: number } | { failure: string; retry: boolean } {
    if (this.stopped) {
      open.proc.kill();
      return { failure: "The Radar extension is stopped.", retry: false };
    }
    this.open = open;
    return { port: open.port };
  }

  private async tryOpen(
    config: Config,
    key: string,
  ): Promise<{ port: number } | { failure: string; retry: boolean }> {
    const { deps } = this;
    const local = await deps.freePort();
    const proc = deps.launch(
      sshCommand(config, local, deps.remotePort(), deps.platform, deps.systemRoot),
    );
    const state: { exitCode: number | null } = { exitCode: null };
    void proc.exited.then((code) => {
      state.exitCode = code;
      if (this.open?.proc === proc) {
        this.open = null;
        this.cancelIdle?.();
        this.cancelIdle = null;
      }
    });
    const deadline = deps.now() + deps.openTimeoutMs;
    for (;;) {
      if (state.exitCode !== null) {
        const output = proc.output();
        return { failure: explainFailure(output, config), retry: PORT_TAKEN.test(output) };
      }
      if (await deps.probe(local, config)) {
        // The process may have died while the probe ran; then the port answers nothing.
        if (state.exitCode !== null) continue;
        return this.adopt({ proc, port: local, key });
      }
      if (deps.now() >= deadline) {
        proc.kill();
        const output = proc.output();
        const why = explainFailure(output, config);
        return {
          failure:
            output.trim() === ""
              ? `Radar did not answer through the ssh tunnel to ${config.host} within ${Math.round(deps.openTimeoutMs / 1000)} s.`
              : why,
          retry: false,
        };
      }
      await deps.sleep(deps.pollMs);
    }
  }
}
