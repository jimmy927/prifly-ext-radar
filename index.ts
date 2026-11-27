/**
 * The Radar extension: what prifly imports. A toolbox for prompts: `activate`
 * registers the `radar_*` tools. The ssh tunnel to Radar is opened by the
 * first tool call and closed when it has been idle, and when the extension
 * stops. No launcher, board, chip or panel. The session instructions are
 * `prompt.md` (the manifest's `prompt`). Types come from
 * `@prifly/extension-api` with `import type`, so nothing of it is loaded at
 * run time.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { realDeps } from "./real-deps";
import { radarTools } from "./tools";
import { Tunnel, type TunnelDeps } from "./tunnel";

export function activate(given: ExtensionApi, deps: TunnelDeps = realDeps()): () => void {
  let api: ExtensionApi | null = given;
  const tunnel = new Tunnel(deps);
  given.tools?.register(radarTools(() => api, tunnel));
  given.log("activated", {});
  return () => {
    api = null;
    tunnel.close();
  };
}
