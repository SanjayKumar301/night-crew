import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LogEntry } from "./types.ts";

export class ShiftLog {
  private file: string;
  private now: () => Date;

  constructor(file: string, now: () => Date = () => new Date()) {
    this.file = file;
    this.now = now;
  }

  append(entry: Omit<LogEntry, "at">): LogEntry {
    const written: LogEntry = { at: this.now().toISOString(), ...entry };
    mkdirSync(dirname(this.file), { recursive: true });
    // A kill can leave half a line behind; start on a new one so this entry stays readable.
    const text = this.text();
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    appendFileSync(this.file, `${separator}${JSON.stringify(written)}\n`);
    return written;
  }

  read(): LogEntry[] {
    return this.text().split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line) as LogEntry];
      } catch {
        return []; // empty, or cut off by a kill
      }
    });
  }

  private text(): string {
    return existsSync(this.file) ? readFileSync(this.file, "utf8") : "";
  }
}
