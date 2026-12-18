import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import {
  AgentWorkflowRunner, defineWorkflow, inputStep, OmegaRuntime, outputStep, tool, ToolRegistry, toolStep,
  type AgentWorkflowStreamEvent,
} from "@future-agi/omega-core";
import { loadCheckpoint, saveCheckpoint } from "./checkpoint.ts";
import { noteAbout } from "./memory.ts";
import { checker } from "./steps/checker.ts";
import { fixer } from "./steps/fixer.ts";
import { gatekeeper } from "./steps/gatekeeper.ts";
import { reviewer } from "./steps/reviewer.ts";
import { scout } from "./steps/scout.ts";
import type { Deps } from "./steps/step.ts";
import type { Pass } from "./types.ts";

const steps = {
  scout,
  fix1: fixer, check1: checker, review1: reviewer, gate1: gatekeeper,
  fix2: fixer, check2: checker, review2: reviewer, gate2: gatekeeper,
  record,
};

export async function record(pass: Pass, deps: Deps): Promise<Pass> {
  // A kill can follow the entry and come before the checkpoint: do not write it twice.
  if (!deps.log.read().some(({ passId, step }) => passId === pass.id && step === "record")) {
    // Remembered first: a kill before the entry then writes the note again, not loses it.
    await remember(pass, deps);
    const related = pass.related.length > 0 ? ` (+${pass.related.length} related)` : "";
    const detail = [pass.issue?.key, pass.reason ?? pass.prUrl].filter(Boolean).join(": ") + related;
    deps.log.append({ passId: pass.id, step: "record", event: pass.status, detail });
  }
  return pass;
}

async function remember({ issue, related, status, reason, prUrl }: Pass, deps: Deps): Promise<void> {
  if (!issue || (status !== "passed" && status !== "dropped")) return;
  const at = deps.now().toISOString();
  for (const each of [issue, ...related]) {
    await deps.memory.remember(noteAbout(each, { kind: "finished", outcome: status, reason: reason ?? prUrl ?? "", at }));
  }
}

const newPass = (): Pass => ({
  id: randomUUID(), status: "active", attempt: 1, issue: null, skipped: [], related: [],
  branch: null, reason: null, prNumber: null, prUrl: null,
});

// The first step is given the run's input, each later one the result of the tool before it.
type StepInput = { pass?: Pass; content?: Pass };

/** Runs one pass, continuing the one in `checkpointFile` if there is one. */
export async function runPass(deps: Deps, checkpointFile: string): Promise<Pass> {
  const checkpoint = loadCheckpoint(checkpointFile);
  // Omega reports a failure as a masked message, so the original error is kept here.
  let failure: { error: unknown } | undefined;
  const keep = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      failure ??= { error };
      throw error;
    }
  };

  // No step is given a time limit: each call a step makes has its own.
  const tools = Object.entries(steps).map(([name, step]) =>
    tool({
      name,
      description: `Night Crew step ${name}`,
      inputSchema: { type: "object" },
      // A checkpoint from before `related` existed has none.
      execute: (input: StepInput) => keep(() => {
        const pass = (input.content ?? input.pass)!;
        return step({ ...pass, related: pass.related ?? [] }, deps);
      }),
    }));
  const workflow = defineWorkflow({
    name: "night-crew-pass",
    steps: [inputStep(), ...tools.map((each) => toolStep(each.name, each)), outputStep()],
  });
  const registry = new ToolRegistry();
  for (const each of workflow.tools) registry.register(each);
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: registry }),
    // The checkpoint is the recovery: each step looks for its own earlier work when run again.
    journal: false,
    // A pass can be resumed any number of times while it waits for the Claude limit.
    superstepBudget: "per-invocation",
    onEvent: async (event: AgentWorkflowStreamEvent) => {
      if (event.kind === "workflow.checkpointed") await keep(() => saveCheckpoint(checkpointFile, event.checkpoint!));
    },
  });

  const run = () => {
    // The target is saved with the pass, so that no other target's shift carries it on.
    if (!checkpoint) return runner.run(workflow.workflow, { input: { pass: newPass(), repo: deps.config.repo } });
    const input = checkpoint.state.input as { pass: Pass };
    // After a failed step nothing is listed as next: it is the one scheduled and not completed.
    const { nextNodeIds, scheduledNodeIds, completedNodeIds } = checkpoint;
    const detail = nextNodeIds[0] ?? scheduledNodeIds.find((id) => !completedNodeIds.includes(id)) ?? "the end";
    deps.log.append({ passId: input.pass.id, step: "shift", event: "resumed", detail });
    return runner.resume(workflow.workflow, { input }, { checkpoint });
  };
  const result = await run();
  if (failure) throw failure.error;
  if (result.status !== "succeeded") throw new Error(`pass ${result.status}: see checkpoint ${checkpointFile}`);

  rmSync(checkpointFile, { force: true });
  return (result.output as { content: Pass }).content;
}
