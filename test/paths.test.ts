import { describe, expect, test } from "bun:test";
import { checkApiPath, isSecretKind } from "../paths";

const ok = (raw: string): string => {
  const checked = checkApiPath(raw);
  if (!("path" in checked)) throw new Error(`refused: ${checked.refusal}`);
  return checked.path;
};
const refusal = (raw: string): string => {
  const checked = checkApiPath(raw);
  if (!("refusal" in checked)) throw new Error(`allowed: ${checked.path}`);
  return checked.refusal;
};

describe("the allow-list accepts the read paths", () => {
  test.each([
    "/api/health",
    "/api/issues",
    "/api/issues?namespace=hz&severity=critical&limit=10",
    "/api/issues/recent-changes",
    "/api/issues/resource/Pod/hz/api-1",
    "/api/resources/pods",
    "/api/resources/pods?namespace=radar&include=summary",
    "/api/resources/pods/radar/radar-6f7df89944-7c2kd",
    "/api/resources/nodes/_/hzdocker5",
    "/api/resources/clusterroles/_/system:node",
    "/api/namespaces",
    "/api/api-resources",
    "/api/resource-counts",
    "/api/events",
    "/api/changes?since=2026-11-27T00%3A00%3A00Z&limit=5",
    "/api/timeline/events?from=1&to=2",
    "/api/pods/radar/radar-6f7df89944-7c2kd/logs?tailLines=50&container=radar",
    "/api/dashboard",
    "/api/metrics/top/pods",
    "/api/metrics/pods/radar/radar-6f7df89944-7c2kd",
    "/api/metrics/nodes/hzdocker5",
    "/api/topology",
    "/api/applications",
  ])("%s", (path) => {
    expect(ok(path)).toBe(path);
  });

  test("a query is rewritten in one normal form", () => {
    expect(ok("/api/issues?namespace=a b".replace(" ", "%20"))).toBe("/api/issues?namespace=a+b");
  });
});

describe("the allow-list refuses everything that does more than read", () => {
  test.each([
    "/api/pods/radar/radar-1/exec",
    "/api/pods/radar/radar-1/files",
    "/api/pods/radar/radar-1/file?path=/etc/passwd",
    "/api/pods/radar/radar-1/files/download",
    "/api/pods/radar/radar-1/files/save",
    "/api/pods/radar/radar-1/files/upload",
    "/api/pods/radar/radar-1/environment",
    "/api/pods/radar/radar-1/environment/reveal",
    "/api/pods/radar/radar-1/debug",
    "/api/pods/radar/radar-1/debug-access",
    "/api/pods/radar/radar-1/logs/stream",
    "/api/workloads/Deployment/radar/radar/logs/stream",
    "/api/events/stream",
    "/api/portforwards",
    "/api/portforwards/available/pod/radar/radar-1",
    "/api/local-terminal",
    "/api/kubeconfig",
    "/api/resources/secrets",
    "/api/resources/secrets/radar/some-secret",
    "/api/resources/Secret/radar/some-secret",
    "/api/sealedsecrets/cert",
    "/api/resources/apply",
    "/api/resources/preview",
    "/api/nodes/hzdocker5/drain",
    "/api/workloads/Deployment/radar/radar/restart",
    "/api/curl/service",
    "/api/auth/me",
    "/api/diagnose/runs",
    "/api/ws",
    "/api/something-new",
    "/api",
    "/",
    "/auth/login",
    "/debug/pprof/heap",
    "http://evil.example/api/issues",
    "api/issues",
  ])("%s", (path) => {
    expect(() => refusal(path)).not.toThrow();
  });

  test("encoded and sneaky spellings of an allowed path are refused", () => {
    expect(refusal("/api/resources/pods/%2e%2e/secrets")).toContain("encoded");
    expect(refusal("/api/issues/../pods/radar/x/exec")).toContain("'..'");
    expect(refusal("/api//issues")).toContain("'//'");
    expect(refusal("/api/issues\\..\\exec")).toContain("backslash");
    expect(refusal("/api/issues #x")).toContain("spaces");
    expect(refusal("/api/issues\n")).toContain("control");
    expect(refusal("/api/pods/radar/x/EXEC")).toContain("exec");
    expect(refusal("/api/resources/SECRETS")).toContain("secrets");
    expect(refusal(`/api/issues?${"a=b&".repeat(400)}`)).toContain("too long");
    expect(refusal("/api/issues?a=1?b=2")).toContain("more than one");
  });

  test("a query that asks for a stream, a reveal or Secrets is refused", () => {
    expect(refusal("/api/issues?follow=true")).toContain("follow");
    expect(refusal("/api/changes?reveal=1")).toContain("reveal");
    expect(refusal("/api/issues?kind=Pod,Secret")).toContain("Secrets");
    expect(refusal("/api/issues?kind=secrets")).toContain("Secrets");
  });

  test("isSecretKind knows both spellings", () => {
    expect(["secret", "Secrets", "SEALEDSECRETS"].every(isSecretKind)).toBe(true);
    expect(isSecretKind("pods")).toBe(false);
  });
});
