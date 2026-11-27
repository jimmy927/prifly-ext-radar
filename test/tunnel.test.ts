import { describe, expect, test } from "bun:test";
import { DEFAULTS } from "../config";
import { explainFailure, sshArgs, sshCommand, Tunnel } from "../tunnel";
import { fakeDeps } from "./fake-deps";

const config = {
  host: DEFAULTS.sshHost,
  user: DEFAULTS.sshUser,
  email: DEFAULTS.userEmail,
  groups: DEFAULTS.userGroups,
  wslDistro: DEFAULTS.wslDistro,
  idleMs: 5 * 60_000,
};

describe("the ssh command", () => {
  test("is one ssh with both ends on 127.0.0.1 and kubectl port-forward on the cluster", () => {
    expect(sshArgs(config, 41000, 31000).join(" ")).toBe(
      "-o BatchMode=yes -o ExitOnForwardFailure=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -T " +
        "-L 127.0.0.1:41000:127.0.0.1:31000 root@135.181.4.39 k3s kubectl -n radar port-forward svc/radar 31000:9280",
    );
  });

  test("is plain ssh where the key is on the host", () => {
    expect(sshCommand(config, 1, 2, "linux", undefined).slice(0, 2)).toEqual(["ssh", "-o"]);
    expect(sshCommand(config, 1, 2, "darwin", undefined)[0]).toBe("ssh");
  });

  test("goes through wsl.exe in the configured distro on Windows, with no shell", () => {
    const command = sshCommand(config, 1, 2, "win32", "C:\\Windows");
    expect(command.slice(0, 5)).toEqual([
      "C:\\Windows\\System32\\wsl.exe",
      "-d",
      "Ubuntu-20.04",
      "-e",
      "ssh",
    ]);
    expect(command).toContain("BatchMode=yes");
  });
});

describe("the tunnel's lifecycle", () => {
  test("opens on the first use, not before", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    expect(fake.procs).toHaveLength(0);
    expect(tunnel.isOpen).toBe(false);
    const used = await tunnel.use(config, async (port) => port);
    expect(used).toEqual({ value: 40_000 });
    expect(fake.procs).toHaveLength(1);
    expect(tunnel.isOpen).toBe(true);
  });

  test("waits until the local port answers, and gives up with one sentence when it never does", async () => {
    const fake = fakeDeps();
    fake.probeAnswer = (_proc, polls) => polls >= 4;
    const tunnel = new Tunnel(fake.deps);
    expect(await tunnel.use(config, async () => "ok")).toEqual({ value: "ok" });

    const never = fakeDeps();
    never.probeAnswer = () => false;
    const stuck = new Tunnel(never.deps);
    const result = await stuck.use(config, async () => "ok");
    expect(result).toEqual({
      failure: "Radar did not answer through the ssh tunnel to 135.181.4.39 within 5 s.",
    });
    expect(never.procs[0]?.killed).toBe(true);
    expect(stuck.isOpen).toBe(false);
  });

  test("reuses one ssh for later calls, and for calls made at the same time", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    const [a, b, c] = await Promise.all([
      tunnel.use(config, async (port) => port),
      tunnel.use(config, async (port) => port),
      tunnel.use(config, async (port) => port),
    ]);
    expect([a, b, c]).toEqual([{ value: 40_000 }, { value: 40_000 }, { value: 40_000 }]);
    await tunnel.use(config, async () => 1);
    expect(fake.procs).toHaveLength(1);
  });

  test("closes after the idle time, and opens a new one on the next call", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    await tunnel.use(config, async () => 1);
    fake.advance(4 * 60_000);
    expect(fake.procs[0]?.killed).toBe(false);
    fake.advance(60_001);
    expect(fake.procs[0]?.killed).toBe(true);
    expect(tunnel.isOpen).toBe(false);
    await tunnel.use(config, async () => 2);
    expect(fake.procs).toHaveLength(2);
  });

  test("each use restarts the idle clock, and a tunnel in use is never closed", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    await tunnel.use(config, async () => 1);
    fake.advance(4 * 60_000);
    await tunnel.use(config, async () => 2);
    fake.advance(4 * 60_000);
    expect(fake.procs[0]?.killed).toBe(false);
    let release: () => void = () => undefined;
    const slow = tunnel.use(config, () => new Promise<void>((done) => (release = done)));
    await Promise.resolve();
    fake.advance(60 * 60_000);
    expect(fake.procs[0]?.killed).toBe(false);
    release();
    await slow;
    fake.advance(5 * 60_000 + 1);
    expect(fake.procs[0]?.killed).toBe(true);
  });

  test("closes on extension stop, and refuses to open again", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    await tunnel.use(config, async () => 1);
    tunnel.close();
    expect(fake.procs[0]?.killed).toBe(true);
    expect(fake.timers).toBe(0);
    expect(await tunnel.use(config, async () => 2)).toEqual({
      failure: "The Radar extension is stopped.",
    });
    expect(fake.procs).toHaveLength(1);
  });

  test("opens a new ssh when the process died between calls", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    await tunnel.use(config, async () => 1);
    fake.procs[0]?.die(255, "Connection reset");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tunnel.isOpen).toBe(false);
    await tunnel.use(config, async () => 2);
    expect(fake.procs).toHaveLength(2);
  });

  test("opens a new ssh when the host setting changed", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    await tunnel.use(config, async () => 1);
    await tunnel.use({ ...config, host: "10.0.0.9" }, async () => 2);
    expect(fake.procs).toHaveLength(2);
    expect(fake.procs[0]?.killed).toBe(true);
    expect(fake.procs[1]?.command.join(" ")).toContain("root@10.0.0.9");
  });

  test("a throw inside the use leaves the tunnel for the next call", async () => {
    const fake = fakeDeps();
    const tunnel = new Tunnel(fake.deps);
    await expect(
      tunnel.use(config, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await tunnel.use(config, async () => 1);
    expect(fake.procs).toHaveLength(1);
  });
});

describe("when ssh fails", () => {
  async function failWith(output: string, code = 255): Promise<string> {
    const fake = fakeDeps();
    fake.probeAnswer = (proc) => {
      if (proc !== undefined && !proc.killed) proc.die(code, output);
      return false;
    };
    const tunnel = new Tunnel(fake.deps);
    const result = await tunnel.use(config, async () => 1);
    if (!("failure" in result)) throw new Error("expected a failure");
    return result.failure;
  }

  test("a refused key is said in one sentence", async () => {
    expect(await failWith("root@135.181.4.39: Permission denied (publickey).")).toBe(
      "ssh was refused by root@135.181.4.39: your ssh key is not accepted there (or not loaded in the ssh agent).",
    );
  });

  test("a host that is down is said in one sentence", async () => {
    expect(await failWith("ssh: connect to host 135.181.4.39 port 22: Connection timed out")).toBe(
      "The cluster host 135.181.4.39 is not reachable over ssh (down, or no network).",
    );
  });

  test("an unknown host key is said in one sentence", async () => {
    expect(await failWith("Host key verification failed.")).toContain("host key");
  });

  test("anything else shows ssh's first line", async () => {
    expect(await failWith("\nsomething odd happened\nmore")).toBe(
      "The ssh tunnel to root@135.181.4.39 failed: something odd happened",
    );
    expect(await failWith("")).toBe(
      "The ssh tunnel to root@135.181.4.39 closed before Radar answered.",
    );
  });

  test("a remote port that is taken is tried again with another", async () => {
    const fake = fakeDeps();
    fake.probeAnswer = (proc) => {
      if (proc !== undefined && proc === fake.procs[0] && !proc.killed) {
        proc.die(1, "error: unable to listen on port 30000: address already in use");
        return false;
      }
      return true;
    };
    const tunnel = new Tunnel(fake.deps);
    expect(await tunnel.use(config, async (port) => port)).toEqual({ value: 40_001 });
    expect(fake.procs).toHaveLength(2);
    expect(fake.procs[0]?.command.join(" ")).toContain("30000:9280");
    expect(fake.procs[1]?.command.join(" ")).toContain("30001:9280");
  });

  test("explainFailure names a missing WSL distro", () => {
    expect(explainFailure("There is no distribution with the supplied name.", config)).toContain(
      "Ubuntu-20.04",
    );
  });
});
