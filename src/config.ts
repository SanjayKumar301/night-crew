import { readFileSync } from "node:fs";

export type Config = {
  repo: string; baseBranch: string; workdir: string; sonarProject: string; sonarUrl: string;
  checks: string[][]; protectedPaths: string[];
  minutesBetweenPasses: number; shiftHours: number; tirionTimeoutMinutes: number;
};

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const isCommandList = (value: unknown): value is string[][] =>
  Array.isArray(value) && value.every((command) => isTextList(command) && command.length > 0);
const isPositive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

export function loadConfig(path: string): Config {
  const raw: Record<string, unknown> = Object(JSON.parse(readFileSync(path, "utf8")));

  function field<T>(name: keyof Config, is: (value: unknown) => value is T, expected: string, fallback?: T): T {
    const value = raw[name] === undefined ? fallback : raw[name];
    if (!is(value)) throw new Error(`${path}: "${name}" must be ${expected}`);
    return value;
  }

  const text = "a non-empty string";
  const positive = "a positive number";
  return {
    repo: field("repo", isText, text),
    baseBranch: field("baseBranch", isText, text),
    workdir: field("workdir", isText, text),
    sonarProject: field("sonarProject", isText, text),
    sonarUrl: field("sonarUrl", isText, text),
    checks: field("checks", isCommandList, "a list of commands, each a non-empty list of strings"),
    protectedPaths: field("protectedPaths", isTextList, "a list of non-empty strings"),
    minutesBetweenPasses: field("minutesBetweenPasses", isPositive, positive, 30),
    shiftHours: field("shiftHours", isPositive, positive, 8),
    tirionTimeoutMinutes: field("tirionTimeoutMinutes", isPositive, positive, 20),
  };
}
