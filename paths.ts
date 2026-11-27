/**
 * The one list of Radar paths this extension may GET. Every request goes
 * through `checkApiPath` (in `radar-http.ts`), so a tool, `radar_api` or a
 * future change cannot reach exec, files, port-forward, debug, environment,
 * kubeconfig, a stream or a websocket, and cannot read a Secret.
 */

/** One path segment: a kind, namespace or name (`system:node` is a name). */
const S = "[A-Za-z0-9][A-Za-z0-9._:-]*";

const ALLOWED: RegExp[] = [
  /^\/api\/health$/,
  /^\/api\/issues$/,
  /^\/api\/issues\/recent-changes$/,
  new RegExp(`^/api/issues/resource/${S}/${S}/${S}$`),
  new RegExp(`^/api/resources/${S}$`),
  new RegExp(`^/api/resources/${S}/(?:${S}|_)/${S}$`),
  /^\/api\/namespaces$/,
  /^\/api\/api-resources$/,
  /^\/api\/resource-counts$/,
  /^\/api\/events$/,
  /^\/api\/changes$/,
  /^\/api\/timeline\/events$/,
  new RegExp(`^/api/pods/${S}/${S}/logs$`),
  /^\/api\/dashboard$/,
  /^\/api\/vitals$/,
  /^\/api\/cluster-info$/,
  /^\/api\/topology$/,
  /^\/api\/metrics\/top\/(pods|nodes|resources)$/,
  new RegExp(`^/api/metrics/pods/${S}/${S}$`),
  new RegExp(`^/api/metrics/nodes/${S}$`),
  /^\/api\/applications$/,
];

/** A path segment that is never allowed, wherever it appears, whatever the list above says. */
const REFUSED_SEGMENTS = new Set([
  "exec",
  "files",
  "file",
  "download",
  "port-forward",
  "portforward",
  "portforwards",
  "debug",
  "debug-access",
  "environment",
  "reveal",
  "kubeconfig",
  "stream",
  "ws",
  "websocket",
  "terminal",
  "local-terminal",
  "secret",
  "secrets",
  "sealedsecrets",
  "apply",
  "preview",
  "schemas",
]);

/** A query key that asks for a stream or for hidden values. */
const REFUSED_QUERY_KEYS = new Set(["follow", "watch", "stream", "reveal"]);

const MAX_PATH = 1_000;

/**
 * `raw` (`/api/...`, with its query) as the exact string to send, or the one
 * sentence that says why not. Only paths on the list are accepted; nothing
 * is percent-decoded, so an encoded dot or slash is refused, not unfolded.
 */
export function checkApiPath(raw: string): { path: string } | { refusal: string } {
  if (raw.length > MAX_PATH) return { refusal: "That path is too long." };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
  if (/[\x00-\x20\x7f\\#]/.test(raw))
    return { refusal: "That path has spaces, control characters, a backslash or a #." };
  const [pathPart = "", ...queryParts] = raw.split("?");
  if (queryParts.length > 1) return { refusal: "That path has more than one '?'." };
  if (!pathPart.startsWith("/api/")) return { refusal: "Only paths under /api/ can be read." };
  if (pathPart.includes("%") || pathPart.includes("..") || pathPart.includes("//")) {
    return { refusal: "That path has an encoded character, '..' or '//': refused." };
  }
  const segments = pathPart.toLowerCase().split("/");
  const refused = segments.find((segment) => REFUSED_SEGMENTS.has(segment));
  if (refused !== undefined) {
    return {
      refusal: `Refused: '${refused}' is not readable through this extension (no exec, files, port-forward, debug, environment, kubeconfig, streams or secrets).`,
    };
  }
  if (!ALLOWED.some((pattern) => pattern.test(pathPart))) {
    return {
      refusal: `Refused: ${pathPart} is not on the list of read-only Radar paths this extension reads.`,
    };
  }
  const query = queryParts[0] ?? "";
  if (query === "") return { path: pathPart };
  const params = new URLSearchParams(query);
  const refusal = refuseQuery(params);
  return refusal === null ? { path: `${pathPart}?${params.toString()}` } : { refusal };
}

/** Why a query asks for something this extension never reads, or null. */
function refuseQuery(params: URLSearchParams): string | null {
  for (const key of params.keys()) {
    if (REFUSED_QUERY_KEYS.has(key.toLowerCase())) {
      return `Refused: the query parameter '${key}' asks for a stream or for hidden values.`;
    }
  }
  for (const value of params.values()) {
    if (value.split(",").some((each) => isSecretKind(each.trim()))) {
      return "Refused: Secrets are not readable through this extension.";
    }
  }
  return null;
}

/** The kinds a resource tool never reads, in either spelling. */
export function isSecretKind(kind: string): boolean {
  return /^(secret|secrets|sealedsecret|sealedsecrets)$/i.test(kind);
}
