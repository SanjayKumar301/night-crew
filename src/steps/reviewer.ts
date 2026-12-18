import { git } from "../git.ts";
import type { Pass } from "../types.ts";
import { ask, fail, logged, orFail, type Deps } from "./step.ts";

export async function reviewer(pass: Pass, deps: Deps): Promise<Pass> {
  if (pass.status !== "active" || !pass.branch) return pass;
  return logged(deps, "reviewer", pass, () => orFail(deps, pass, () => review(pass, deps)));
}

async function review(pass: Pass, deps: Deps): Promise<Pass> {
  const diff = await git(deps.run, deps.config, "diff", `origin/${deps.config.baseBranch}...HEAD`);
  const { text } = await ask(deps, prompt(pass, diff), true, `${pass.id} reviewer`);
  if (text.trim().split(/\s+/)[0] === "APPROVE") return pass;
  return fail(deps, pass, `reviewer rejected: ${text}`);
}

const prompt = (pass: Pass, diff: string) => `Review this fix for a SonarQube issue. Do not change any file.
Reject it if it could change behaviour, does not fix the issue or does anything else.
If related issues are listed, they should be fixed too, but one that cannot be fixed without
changing behaviour may be left as it is: reject a diff that changes behaviour for any of them.
Start your answer with the word APPROVE or REJECT, then give the reason.

Issue:
${JSON.stringify(pass.issue)}
${pass.related.length > 0 ? `\nRelated issues:\n${JSON.stringify(pass.related)}\n` : ""}
Diff:
${diff}
`;
