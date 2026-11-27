/**
 * ssh, a free port, the health probe and the clock, faked for `Tunnel`: every
 * launched command is kept, a launched "process" is ended by the test, and
 * time moves only when the test says so.
 */

import type { Proc, TunnelDeps } from "../tunnel";

export type FakeProc = Proc & {
  command: string[];
  killed: boolean;
  /** The process ends by itself, printing `output` first. */
  die(code: number, output?: string): void;
  print(text: string): void;
};

export type Fake = {
  deps: TunnelDeps;
  procs: FakeProc[];
  /** Move the clock on and run every timer that falls due. */
  advance(ms: number): void;
  /** Whether the probe finds Radar; a function of the process that was launched last. */
  probeAnswer: (proc: FakeProc | undefined, polls: number) => boolean;
  clock: { now: number };
  timers: number;
};

export function fakeDeps(options: { platform?: string; systemRoot?: string } = {}): Fake {
  const procs: FakeProc[] = [];
  const clock = { now: 1_000_000 };
  const pending: { at: number; fn: () => void; cancelled: boolean }[] = [];
  let nextPort = 40_000;
  let remote = 30_000;
  let polls = 0;
  const fake: Fake = {
    procs,
    clock,
    probeAnswer: () => true,
    get timers() {
      return pending.filter((each) => !each.cancelled).length;
    },
    advance(ms) {
      clock.now += ms;
      for (const timer of pending) {
        if (!timer.cancelled && timer.at <= clock.now) {
          timer.cancelled = true;
          timer.fn();
        }
      }
    },
    deps: {
      launch(command) {
        let printed = "";
        let resolve: (code: number) => void = () => undefined;
        const exited = new Promise<number>((done) => {
          resolve = done;
        });
        const proc: FakeProc = {
          command,
          killed: false,
          exited,
          output: () => printed,
          kill() {
            proc.killed = true;
            resolve(143);
          },
          die(code, output) {
            if (output !== undefined) printed += output;
            resolve(code);
          },
          print(text) {
            printed += text;
          },
        };
        procs.push(proc);
        polls = 0;
        return proc;
      },
      freePort: async () => nextPort++,
      remotePort: () => remote++,
      probe: async () => fake.probeAnswer(procs.at(-1), ++polls),
      sleep: async (ms) => {
        clock.now += ms;
        // Let a process that ended during the pause be seen.
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
      later(fn, ms) {
        const timer = { at: clock.now + ms, fn, cancelled: false };
        pending.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      now: () => clock.now,
      platform: options.platform ?? "linux",
      systemRoot: options.systemRoot,
      openTimeoutMs: 5_000,
      pollMs: 100,
    },
  };
  return fake;
}
