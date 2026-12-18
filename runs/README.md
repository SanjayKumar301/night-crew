# Run logs

Each run writes two files: a `.jsonl` log with one timestamped line per step, and a `-report.md` morning report built only from that log. Times in the logs are UTC; India is UTC+5:30.

| Log | When (IST) | What it was |
|---|---|---|
| [scribbletune-2026-12-18-11-58-24](scribbletune-2026-12-18-11-58-24.jsonl) | 18 Dec, 11:58 to 12:58 | **Round 2 demo**, on the new features: Tirion running as Omega-supervised sessions, memory, and the Scout reading the code before judging. The crew was closed during a review at 12:00 and resumed at `review1`. After the first pass it remembered all 5 risky issues and made no further Tirion calls (`remembered 5 risky`). No pull request: the one fixable issue was rejected by the Reviewer because the change would alter behaviour. The 12:05 restart was to load a fix. [Report](scribbletune-2026-12-18-11-58-24-report.md) |
| [pg-mem-2026-12-18-01-03-33](pg-mem-2026-12-18-01-03-33.jsonl) | 18 Dec, 01:03 to 08:03 | **The 6-hour unattended run.** Seven hours, no gap in the log longer than 10 minutes, nobody touched it. 11 pull requests, all passed by SonarQube; 2 issues dropped. [Report](pg-mem-2026-12-18-01-03-33-report.md) |
| [pg-mem-2026-12-17-16-28-50](pg-mem-2026-12-17-16-28-50.jsonl) | 17 Dec, 16:28 to 23:28 | Pull-the-plug tests. The crew was closed and restarted several times (the `restarted` and `resumed` lines). **Not an unattended run:** the laptop slept from about 17:30 to 22:44, and the log has no entries in that time. Its report shows this as 1.7 hours on shift with 5.3 hours off in between. [Report](pg-mem-2026-12-17-16-28-50-report.md) |
| [json-2-csv-2026-12-17-16-18-37](json-2-csv-2026-12-17-16-18-37.jsonl) | 17 Dec, 16:18 to 16:27 | The first real pass. [Report](json-2-csv-2026-12-17-16-18-37-report.md) |

In the 17 December pg-mem log, the first issue was dropped because the Fixer ran the project's whole test suite, including three test files that already failed on this machine. The crew now tells the Fixer which checks count, and the 18 December run fixed that same issue as pull request 7.

## Aborted attempts

The two logs in [aborted](aborted/) are earlier starts of the round 2 demo, stopped by hand after a few minutes because each one exposed a bug:

- **11:40:** the Scout's answer was rejected as "not JSON". Tirion had written three wrong answers and corrected itself before the right one, and the crew read from the first `{` to the last `}`. It now takes the last complete answer.
- **11:48:** a correct fix was dropped because Tirion's own check failed on a file the project's lint never covers. The crew's Checker now decides, and Tirion's own check is only advice.

Their memory was reset before the demo above, so nothing they recorded carried into it.
