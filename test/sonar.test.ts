import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Config } from "../src/config.ts";
import { listOpenIssues, pullRequestGate } from "../src/sonar.ts";

const config = { sonarUrl: "https://sonar.example", sonarProject: "owner_name" } as Config;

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
  const { fetcher, calls } = fakeFetch(page(1, 0, []), [200, { projectStatus: { status: "OK" } }]);
  await listOpenIssues(fetcher, config);
  await pullRequestGate(fetcher, config, 7);
  assert.deepEqual(calls.map((call) => call.authorization), ["Bearer secret", "Bearer secret"]);
});

test("a failed issue search throws", async () => {
  await assert.rejects(listOpenIssues(fakeFetch([500, {}]).fetcher, config), /500/);
});

test("the gate of a pull request is read", async () => {
  const cases: [number, string | undefined, string][] = [
    [404, undefined, "pending"],
    [200, "NONE", "pending"],
    [200, "OK", "passed"],
    [200, "ERROR", "failed"],
  ];
  for (const [status, gate, expected] of cases) {
    const { fetcher, calls } = fakeFetch([status, { projectStatus: { status: gate } }]);
    assert.equal(await pullRequestGate(fetcher, config, 7), expected, `${status} ${gate}`);
    assert.equal(calls[0]!.url.pathname, "/api/qualitygates/project_status");
    assert.equal(calls[0]!.url.searchParams.get("projectKey"), "owner_name");
    assert.equal(calls[0]!.url.searchParams.get("pullRequest"), "7");
  }
});

test("a gate that cannot be read throws", async () => {
  for (const status of [401, 500]) {
    await assert.rejects(pullRequestGate(fakeFetch([status, {}]).fetcher, config, 7), new RegExp(`${status}`));
  }
  await assert.rejects(pullRequestGate(fakeFetch([200, {}]).fetcher, config, 7), /status/);
});
