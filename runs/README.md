# Run logs

Each run writes two files: a `.jsonl` log with one timestamped line per step, and a `-report.md` morning report built only from that log. Times in the logs are UTC; India is UTC+5:30.

| Log | When (IST) | What it was |
|---|---|---|
| [pg-mem-2026-12-18-01-03-33](pg-mem-2026-12-18-01-03-33.jsonl) | 18 Dec, 01:03 to 08:03 | **The 6-hour unattended run.** Seven hours, no gap in the log longer than 10 minutes, nobody touched it. 11 pull requests, all passed by SonarQube; 2 issues dropped. [Report](pg-mem-2026-12-18-01-03-33-report.md) |
| [pg-mem-2026-12-17-16-28-50](pg-mem-2026-12-17-16-28-50.jsonl) | 17 Dec, 16:28 to 23:28 | Pull-the-plug tests. The crew was closed and restarted several times (the `restarted` and `resumed` lines). **Not an unattended run:** the laptop slept from about 17:30 to 22:44, and the log has no entries in that time. Its report says "7.0 hours on shift" because it only measures first to last entry. [Report](pg-mem-2026-12-17-16-28-50-report.md) |
| [json-2-csv-2026-12-17-16-18-37](json-2-csv-2026-12-17-16-18-37.jsonl) | 17 Dec, 16:18 to 16:27 | The first real pass. [Report](json-2-csv-2026-12-17-16-18-37-report.md) |

In the 17 December pg-mem log, the first issue was dropped because the Fixer ran the project's whole test suite, including three test files that already failed on this machine. The crew now tells the Fixer which checks count, and the 18 December run fixed that same issue as pull request 7.
