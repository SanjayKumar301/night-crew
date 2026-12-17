import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { LogEntry } from "./types.ts";

/** One entry as a short line: local time, step, event and the start of the detail. */
export function consoleLine({ at, step, event, detail = "" }: LogEntry): string {
  const time = new Date(at).toTimeString().slice(0, 8);
  const text = stripVTControlCharacters(`${time} ${step} ${event} ${detail}`);
  return text.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, 110);
}

export class ShiftLog {
  private file: string;
  private now: () => Date;
  private appended: (entry: LogEntry) => void;

  constructor(file: string, now: () => Date = () => new Date(), appended: (entry: LogEntry) => void = () => {}) {
    this.file = file;
    this.now = now;
    this.appended = appended;
  }

  append(entry: Omit<LogEntry, "at">): LogEntry {
    const written: LogEntry = { at: this.now().toISOString(), ...entry };
    mkdirSync(dirname(this.file), { recursive: true });
    // A kill can leave half a line behind; start on a new one so this entry stays readable.
    const text = this.text();
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    appendFileSync(this.file, `${separator}${JSON.stringify(written)}\n`);
    this.appended(written);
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
