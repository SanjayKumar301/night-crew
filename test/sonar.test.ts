import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Config } from "../src/config.ts";
import { listOpenIssues, pullRequestGate } from "../src/sonar.ts";

const config = { sonarUrl: "https://sonar.example", sonarProject: "owner_name" } as Config;
const sha = "0123456789abcdef0123456789abcdef01234567";

function fakeFetch(...responses: [number, unknown][]) {
  const calls: { url: URL; authorization: string | null }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: new URL(String(input)), authorization: new Headers(init?.headers).get("authorization") });
    const [status, body] = responses[calls.length - 1]!;
    return new Response(JSON.stringify(body), { status });
  };
  return { fetcher, calls };
}

function sonarToken(t: TestContext, value: string | undefined): void {
  const before = process.env.SONAR_TOKEN;
  const set = (token: string | undefined) => {
    if (token === undefined) delete process.env.SONAR_TOKEN;
    else process.env.SONAR_TOKEN = token;
  };
  t.after(() => set(before));
  set(value);
}

const found = (key: string, line?: number) => ({
  key, rule: "typescript:S1", severity: "MINOR", message: "Tidy up", component: "owner_name:src/a.ts", line,
});
const page = (pageIndex: number, total: number, issues: unknown[]) =>
  [200, { paging: { pageIndex, pageSize: 500, total }, issues }] as [number, unknown];

test("open issues are read from every page, without the component prefix", async (t) => {
  sonarToken(t, undefined);
  const { fetcher, calls } = fakeFetch(page(1, 501, [found("A", 3)]), page(2, 501, [found("B")]));
  const issue = { rule: "typescript:S1", severity: "MINOR", message: "Tidy up", file: "src/a.ts" };

  assert.deepEqual(await listOpenIssues(fetcher, config), [
    { key: "A", ...issue, line: 3 },
    { key: "B", ...issue, line: null },
  ]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url.origin + calls[0]!.url.pathname, "https://sonar.example/api/issues/search");
  assert.equal(calls[0]!.url.searchParams.get("componentKeys"), "owner_name");
  assert.equal(calls[0]!.url.searchParams.get("issueStatuses"), "OPEN");
  assert.equal(calls[1]!.url.searchParams.get("p"), "2");
  assert.equal(calls[0]!.authorization, null);
});

test("the token is sent as a Bearer token when it is set", async (t) => {
  sonarToken(t, "secret");
  const { fetcher, calls } = fakeFetch(page(1, 0, []), [200, { pullRequests: [] }]);
  await listOpenIssues(fetcher, config);
  await pullRequestGate(fetcher, config, 7, sha);
  assert.deepEqual(calls.map((call) => call.authorization), ["Bearer secret", "Bearer secret"]);
});

test("a failed issue search throws", async () => {
  await assert.rejects(listOpenIssues(fakeFetch([500, {}]).fetcher, config), /500/);
});

const analyzed = (qualityGateStatus?: string, commit = sha, key = "7") =>
  ({ key, commit: { sha: commit }, status: { qualityGateStatus } });

test("the gate of a pull request is read for the pushed commit", async () => {
  const cases: [string, unknown[], string][] = [
    ["no pull request", [], "pending"],
    ["another pull request", [analyzed("OK", sha, "8")], "pending"],
    ["stale OK", [analyzed("OK", "old")], "pending"],
    ["stale ERROR", [analyzed("ERROR", "old")], "pending"],
    ["not analyzed", [{ key: "7" }], "pending"],
    ["no status", [analyzed()], "pending"],
    ["NONE", [analyzed("NONE")], "pending"],
    ["OK", [analyzed("ERROR", sha, "8"), analyzed("OK")], "passed"],
    ["ERROR", [analyzed("ERROR")], "failed"],
  ];
  for (const [name, pullRequests, expected] of cases) {
    const { fetcher, calls } = fakeFetch([200, { pullRequests }]);
    assert.equal(await pullRequestGate(fetcher, config, 7, sha), expected, name);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url.pathname, "/api/project_pull_requests/list");
    assert.equal(calls[0]!.url.searchParams.get("project"), "owner_name");
  }
});

test("a gate that cannot be read throws", async () => {
  for (const status of [401, 404, 500]) {
    await assert.rejects(pullRequestGate(fakeFetch([status, {}]).fetcher, config, 7, sha), new RegExp(`${status}`));
  }
  const unknown = fakeFetch([200, { pullRequests: [analyzed("WARN")] }]);
  await assert.rejects(pullRequestGate(unknown.fetcher, config, 7, sha), /status: WARN/);
});
