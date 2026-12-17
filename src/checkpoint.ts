import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";

export function saveCheckpoint(file: string, checkpoint: AgentWorkflowCheckpoint): void {
  mkdirSync(dirname(file), { recursive: true });
  // A rename replaces the file in one go, so a kill never leaves half a checkpoint.
  writeFileSync(`${file}.tmp`, JSON.stringify(checkpoint));
  renameSync(`${file}.tmp`, file);
}

/** The saved checkpoint, or undefined when there is none. */
export function loadCheckpoint(file: string): AgentWorkflowCheckpoint | undefined {
  try {
    const checkpoint = JSON.parse(readFileSync(file, "utf8")) as AgentWorkflowCheckpoint;
    if (!checkpoint?.state?.input || !Array.isArray(checkpoint.nextNodeIds)) throw new Error("not a checkpoint");
    return checkpoint;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`cannot read checkpoint ${file}: ${(error as Error).message}`, { cause: error });
  }
}
