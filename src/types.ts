export type Issue = { key: string; rule: string; severity: string; message: string; file: string; line: number | null };
export type PassStatus = "active" | "retry" | "passed" | "dropped" | "idle";
export type Pass = {
  id: string; status: PassStatus; attempt: 1 | 2; issue: Issue | null;
  skipped: { key: string; reason: string }[];
  branch: string | null; reason: string | null; prNumber: number | null; prUrl: string | null;
};
export type LogEntry = { at: string; passId: string | null; step: string; event: string; detail?: string };
