import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { InMemoryMemoryStore } from "@future-agi/omega-memory";
import type { Issue } from "./types.ts";

export type Note = {
  kind: "skipped" | "finished";
  key: string;
  rule: string;
  file: string;
  line: number | null;
  message: string;
  reason: string;
  outcome?: "passed" | "dropped";
  at: string;
};

/** What the crew has learned about issues, kept in a file across passes and shifts. */
export class CrewMemory {
  private readonly store = new InMemoryMemoryStore();

  /** Starts empty; use `open` to pick up what an earlier run kept in `file`. Omega's FileMemoryStore locks with a symlink, which Windows refuses without Developer Mode. */
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  /** Restores `file` when it exists; a file that cannot be read or restored is an error, never an empty start. */
  static async open(file: string): Promise<CrewMemory> {
    const memory = new CrewMemory(file);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return memory;
      throw new Error(`cannot read memory ${file}: ${(error as Error).message}`, { cause: error });
    }
    try {
      await memory.store.restoreSnapshot(JSON.parse(text));
    } catch (error) {
      throw new Error(`cannot restore memory ${file}: ${(error as Error).message}`, { cause: error });
    }
    return memory;
  }

  /** Resolves when the note is on disk. A rename replaces the file in one go, so a kill never leaves half a file. */
  async remember(note: Note): Promise<void> {
    await this.store.put({ scope: "global", kind: "episodic", content: JSON.stringify(note), tags: [note.kind], importance: 0.5 });
    const text = JSON.stringify(await this.store.exportSnapshot());
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, text);
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** Every note, oldest first. */
  async notes(): Promise<Note[]> {
    const records = await this.store.list("global");
    return records.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)).map(({ content }) => JSON.parse(content) as Note);
  }
}

/** A note about `issue`, which a later pass finds again by its key. */
export const noteAbout = (issue: Issue, fields: Pick<Note, "kind" | "reason" | "at"> & { outcome?: Note["outcome"] }): Note => ({
  key: issue.key, rule: issue.rule, file: issue.file, line: issue.line, message: issue.message, ...fields,
});
