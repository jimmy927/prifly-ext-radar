/**
 * Radar's resource list and single-resource answers as short text. A list is
 * one line per object (name, namespace, status, age) so a whole namespace
 * fits; a single object is its JSON with the noise and anything that could
 * hold a secret taken out.
 */

import { age, clip, list, num, type Rec, rec, ref, str } from "./text";

/** The lines of a list a tool prints before it says how many more there are. */
export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;
/** The most characters of a single object a tool prints. */
export const MAX_OBJECT = 12_000;

const FAMILY: Record<string, string> = {
  pod: "pods",
  pods: "pods",
  deployment: "workload",
  deployments: "workload",
  statefulset: "workload",
  statefulsets: "workload",
  replicaset: "workload",
  replicasets: "workload",
  daemonset: "daemonset",
  daemonsets: "daemonset",
  node: "nodes",
  nodes: "nodes",
  job: "jobs",
  jobs: "jobs",
  cronjob: "cronjobs",
  cronjobs: "cronjobs",
  service: "services",
  services: "services",
  persistentvolumeclaim: "phase",
  persistentvolumeclaims: "phase",
  pvc: "phase",
  persistentvolume: "phase",
  persistentvolumes: "phase",
  pv: "phase",
  namespace: "phase",
  namespaces: "phase",
};

const containerStates = (
  statuses: unknown[],
): { ready: number; total: number; restarts: number; why: string } => {
  let ready = 0;
  let restarts = 0;
  let why = "";
  for (const each of statuses) {
    const status = rec(each);
    if (status["ready"] === true) ready++;
    restarts += num(status["restartCount"]) ?? 0;
    const state = rec(status["state"]);
    const waiting = str(rec(state["waiting"])["reason"]);
    const ended = rec(state["terminated"]);
    if (why === "" && waiting !== "") why = waiting;
    if (why === "" && num(ended["exitCode"]) !== 0 && Object.keys(ended).length > 0) {
      why = str(ended["reason"]) || `exit ${String(num(ended["exitCode"]))}`;
    }
  }
  return { ready, total: statuses.length, restarts, why };
};

function podStatus(item: Rec): string {
  const status = rec(item["status"]);
  const containers = list(status["containerStatuses"]);
  const states = containerStates(containers);
  const init = containerStates(list(status["initContainerStatuses"]));
  const deleting = str(rec(item["metadata"])["deletionTimestamp"]) !== "";
  const phase = str(status["reason"]) || str(status["phase"]) || "?";
  const shown = deleting ? "Terminating" : states.why || init.why || phase;
  const total = states.total || list(rec(item["spec"])["containers"]).length;
  return `${shown} ${states.ready}/${total}${states.restarts > 0 ? ` restarts ${states.restarts}` : ""}`;
}

function conditionOf(item: Rec, type: string): string {
  const found = list(rec(item["status"])["conditions"])
    .map(rec)
    .find((each) => str(each["type"]) === type);
  return found === undefined ? "" : str(found["status"]);
}

const specOf = (item: Rec): Rec => rec(item["spec"]);
const stateOf = (item: Rec): Rec => rec(item["status"]);

function workloadStatus(item: Rec): string {
  const replicas = num(specOf(item)["replicas"]) ?? num(stateOf(item)["replicas"]) ?? 0;
  return `ready ${num(stateOf(item)["readyReplicas"]) ?? 0}/${replicas}`;
}

function daemonSetStatus(item: Rec): string {
  const state = stateOf(item);
  return `ready ${num(state["numberReady"]) ?? 0}/${num(state["desiredNumberScheduled"]) ?? 0}`;
}

function nodeStatus(item: Rec): string {
  const ready = conditionOf(item, "Ready");
  return ready === "True" ? "Ready" : `NotReady (Ready=${ready || "unknown"})`;
}

function jobStatus(item: Rec): string {
  const failed = num(stateOf(item)["failed"]) ?? 0;
  const done = `${num(stateOf(item)["succeeded"]) ?? 0}/${num(specOf(item)["completions"]) ?? 1} done`;
  return failed > 0 ? `${done}, ${failed} failed` : done;
}

function cronJobStatus(item: Rec): string {
  return `${str(specOf(item)["schedule"])}${specOf(item)["suspend"] === true ? " (suspended)" : ""}`;
}

function serviceStatus(item: Rec): string {
  const spec = specOf(item);
  const ports = list(spec["ports"]).map((each) => `${num(rec(each)["port"]) ?? "?"}`);
  const shown = ports.length > 0 ? ` ports ${ports.join(",")}` : "";
  return `${str(spec["type"]) || "ClusterIP"} ${str(spec["clusterIP"])}${shown}`;
}

const phaseStatus = (item: Rec): string => str(stateOf(item)["phase"]) || "?";

function otherStatus(item: Rec): string {
  const ready = conditionOf(item, "Ready") || conditionOf(item, "Available");
  return [str(stateOf(item)["phase"]), ready === "" ? "" : `Ready=${ready}`]
    .filter((part) => part !== "")
    .join(" ");
}

const STATUS: Record<string, (item: Rec) => string> = {
  pods: podStatus,
  workload: workloadStatus,
  daemonset: daemonSetStatus,
  nodes: nodeStatus,
  jobs: jobStatus,
  cronjobs: cronJobStatus,
  services: serviceStatus,
  phase: phaseStatus,
};

/** The status column for one object of `kind`: what a person would look at first. */
function status(kind: string, item: Rec): string {
  const family = FAMILY[kind.toLowerCase()];
  return (family === undefined ? otherStatus : (STATUS[family] ?? otherStatus))(item);
}

export type ListOptions = {
  kind: string;
  limit: number;
  nameContains?: string | undefined;
  now?: number;
};

/** One line per object, sorted by namespace then name, cut after `limit` lines. */
export function renderResourceList(json: unknown, options: ListOptions): string {
  const now = options.now ?? Date.now();
  const response = rec(json);
  const items = (Array.isArray(json) ? json : list(response["items"])).map(rec);
  const needle = options.nameContains?.toLowerCase();
  const kept = items.filter(
    (item) =>
      needle === undefined || str(rec(item["metadata"])["name"]).toLowerCase().includes(needle),
  );
  if (kept.length === 0) {
    return `No ${options.kind} found${needle === undefined ? "" : ` with '${options.nameContains}' in the name`}.`;
  }
  const rows = kept
    .map((item) => {
      const meta = rec(item["metadata"]);
      return {
        namespace: str(meta["namespace"]),
        name: str(meta["name"]),
        line: `${clip(status(options.kind, item), 120)} | ${age(str(meta["creationTimestamp"]), now)}`,
      };
    })
    .sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
  const shown = rows.slice(0, options.limit);
  const lines = shown.map((row) => `${ref(row.namespace, row.name)} | ${row.line}`);
  const head = `${kept.length} ${options.kind} (name | status | age)`;
  const more =
    rows.length > shown.length
      ? [
          `… ${rows.length - shown.length} more not shown: ask with a namespace, nameContains or a higher limit.`,
        ]
      : [];
  const coverage = str(rec(response["coverage"])["status"]);
  const partial =
    coverage !== "" && coverage !== "complete"
      ? [`Radar says the read is ${coverage}: some namespaces or kinds were not covered.`]
      : [];
  return [head, ...lines, ...more, ...partial].join("\n");
}

/** The object without managed fields and `last-applied-configuration`, container env values hidden; a Secret's data is names only. */
function scrub(value: unknown, secret = false, depth = 0): unknown {
  if (Array.isArray(value)) return value.map((each) => scrub(each, false, depth + 1));
  if (typeof value !== "object" || value === null) return value;
  const out: Rec = {};
  for (const [key, inner] of Object.entries(value as Rec)) {
    if (key === "managedFields" || key === "kubectl.kubernetes.io/last-applied-configuration")
      continue;
    if (key === "env" && Array.isArray(inner)) {
      out[key] = inner.map((entry) => {
        const variable = rec(entry);
        return "value" in variable ? { ...variable, value: "[hidden]" } : variable;
      });
    } else if (secret && depth === 0 && (key === "data" || key === "stringData")) {
      out[key] = Object.fromEntries(Object.keys(rec(inner)).map((name) => [name, "[hidden]"]));
    } else {
      out[key] = scrub(inner, false, depth + 1);
    }
  }
  return out;
}

function related(relationships: Rec): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(relationships)) {
    if (key === "ownership") continue;
    const refs = (Array.isArray(value) ? value : [value])
      .map(rec)
      .filter((each) => str(each["name"]) !== "");
    if (refs.length === 0) continue;
    const names = refs
      .slice(0, 8)
      .map((each) => `${str(each["kind"])} ${ref(str(each["namespace"]), str(each["name"]))}`);
    out.push(
      `- ${key}: ${names.join(", ")}${refs.length > 8 ? `, … ${refs.length - 8} more` : ""}`,
    );
  }
  return out;
}

/** One object: its JSON without managed fields or env values, then its relationships. */
export function renderResource(json: unknown): string {
  const response = rec(json);
  const resource = "resource" in response ? response["resource"] : json;
  const body = JSON.stringify(scrub(resource, str(rec(resource)["kind"]) === "Secret"), null, 2);
  const cut =
    body.length > MAX_OBJECT
      ? `${body.slice(0, MAX_OBJECT)}\n… ${body.length - MAX_OBJECT} more characters cut.`
      : body;
  const links = related(rec(response["relationships"]));
  return [cut, ...(links.length > 0 ? ["", "Related:", ...links] : [])].join("\n");
}
