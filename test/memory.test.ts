import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CrewMemory, type Note } from "../src/memory.ts";

const note = (key: string, fields: Partial<Note> = {}): Note => ({
  kind: "skipped", key, rule: "typescript:S1", file: "src/a.ts", line: 3, message: "Remove this",
  reason: "touches the parser", at: "2026-12-18T00:00:00.000Z", ...fields,
});

const folder = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-memory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("notes survive a new CrewMemory on the same file, and older ones are kept", async (t) => {
  const file = join(folder(t), "state", "memory-fork.json");
  assert.deepEqual(await (await CrewMemory.open(file)).notes(), []);

  await (await CrewMemory.open(file)).remember(note("AZ1"));
  const second = note("AZ2", { kind: "finished", line: null, outcome: "dropped" });
  await (await CrewMemory.open(file)).remember(second);

  const again = await (await CrewMemory.open(file)).notes();
  assert.deepEqual(again.map(({ key }) => key).sort(), ["AZ1", "AZ2"]);
  assert.deepEqual(again.find(({ key }) => key === "AZ2"), second);
  assert.equal(existsSync(`${file}.tmp`), false);
});

test("a file that cannot be restored is an error naming it", async (t) => {
  const file = join(folder(t), "memory.json");
  writeFileSync(file, "{ half a file");
  await assert.rejects(CrewMemory.open(file), (error: Error) => error.message.includes(file));
});

test("a file that cannot be read is an error naming it", async (t) => {
  const file = join(folder(t), "memory.json");
  mkdirSync(file);
  await assert.rejects(CrewMemory.open(file), (error: Error) => error.message.includes(file));
});
