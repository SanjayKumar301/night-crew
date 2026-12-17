import type { Config } from "./config.ts";
import type { Issue } from "./types.ts";

type FoundIssue = Omit<Issue, "file" | "line"> & { component: string; line?: number };

const pageSize = 500;

function get(fetcher: typeof fetch, config: Config, path: string, query: Record<string, string>): Promise<Response> {
  const url = new URL(path, config.sonarUrl);
  url.search = new URLSearchParams(query).toString();
  const token = process.env.SONAR_TOKEN;
  return fetcher(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });
}

async function body<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`SonarQube answered ${response.status} for ${response.url}`);
  return (await response.json()) as T;
}

export async function listOpenIssues(fetcher: typeof fetch, config: Config): Promise<Issue[]> {
  const issues: Issue[] = [];
  for (let page = 1, total = 1; (page - 1) * pageSize < total; page++) {
    const found = await body<{ paging: { total: number }; issues: FoundIssue[] }>(
      await get(fetcher, config, "/api/issues/search", {
        componentKeys: config.sonarProject,
        issueStatuses: "OPEN",
        ps: String(pageSize),
        p: String(page),
      }),
    );
    total = found.paging.total;
    for (const { key, rule, severity, message, component, line } of found.issues) {
      // A component is "<project>:<path>".
      const file = component.slice(component.indexOf(":") + 1);
      issues.push({ key, rule, severity, message, file, line: line ?? null });
    }
  }
  return issues;
}

export async function pullRequestGate(
  fetcher: typeof fetch,
  config: Config,
  prNumber: number,
  sha: string,
): Promise<"passed" | "failed" | "pending"> {
  const { pullRequests } = await body<{
    pullRequests: { key: string; commit?: { sha?: string }; status?: { qualityGateStatus?: string } }[];
  }>(await get(fetcher, config, "/api/project_pull_requests/list", { project: config.sonarProject }));
  // Until the pushed commit is analyzed, the result shown is an earlier commit's.
  const found = pullRequests.find((each) => each.key === String(prNumber));
  if (found?.commit?.sha !== sha) return "pending";
  const status = found.status?.qualityGateStatus;
  if (status === "OK") return "passed";
  if (status === "ERROR") return "failed";
  if (status === undefined || status === "NONE") return "pending";
  throw new Error(`SonarQube gave an unknown gate status: ${status}`);
}
