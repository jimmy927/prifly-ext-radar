/**
 * The extension's settings (`api.settings`, declared in the manifest), checked
 * before any of them reaches a command line or a header. Nothing secret is
 * kept here: the reader's own ssh key does the authentication.
 */

import type { ExtensionApi } from "@prifly/extension-api";

export type Config = {
  host: string;
  user: string;
  email: string;
  groups: string;
  wslDistro: string;
  idleMs: number;
};

export const DEFAULTS = {
  sshHost: "135.181.4.39",
  sshUser: "root",
  userEmail: "prifly-radar@hzdocker5",
  userGroups: "hz-cluster-admins",
  wslDistro: "Ubuntu-20.04",
  idleMinutes: 5,
} as const;

/** What Radar listens on inside the cluster: the `radar` service in the `radar` namespace. */
export const REMOTE_NAMESPACE = "radar";
export const REMOTE_SERVICE = "svc/radar";
export const RADAR_PORT = 9280;

const HOSTNAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const USERNAME = /^[A-Za-z_][A-Za-z0-9._-]*$/;
const DISTRO = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A header value: printable ASCII, no line breaks. */
const HEADER_VALUE = /^[\x20-\x7e]+$/;

function text(api: ExtensionApi, key: string, fallback: string): string {
  const value = api.settings?.[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

/** The settings as the tunnel and the requests use them, or the one sentence that says which is wrong. */
export function readConfig(api: ExtensionApi): { config: Config } | { refusal: string } {
  const host = text(api, "sshHost", DEFAULTS.sshHost);
  const user = text(api, "sshUser", DEFAULTS.sshUser);
  const email = text(api, "userEmail", DEFAULTS.userEmail);
  const groups = text(api, "userGroups", DEFAULTS.userGroups);
  const wslDistro = text(api, "wslDistro", DEFAULTS.wslDistro);
  const minutes = api.settings?.["idleMinutes"];
  const idle = typeof minutes === "number" && minutes >= 1 ? minutes : DEFAULTS.idleMinutes;
  if (!HOSTNAME.test(host))
    return { refusal: "The Radar setting 'Cluster host' is not a host name or address." };
  if (!USERNAME.test(user)) return { refusal: "The Radar setting 'ssh user' is not a user name." };
  if (!HEADER_VALUE.test(email))
    return {
      refusal: "The Radar setting 'Radar user email' has characters a header cannot carry.",
    };
  if (!HEADER_VALUE.test(groups))
    return {
      refusal: "The Radar setting 'Radar user groups' has characters a header cannot carry.",
    };
  if (!DISTRO.test(wslDistro))
    return { refusal: "The Radar setting 'WSL distro' is not a distro name." };
  return { config: { host, user, email, groups, wslDistro, idleMs: Math.round(idle * 60_000) } };
}
