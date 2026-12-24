export const performanceSkillMarkdown = (): string => `---
name: omd-performance-evaluator
description: Define and evaluate a measurable performance goal with repeated trials, a noise limit and a regression contract. Use when the user asks to improve latency, throughput, memory or another measurable runtime metric.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Execute
  - Write
  - Edit
---

# Oh My Droid performance evaluator

A performance goal is a measurement contract, not a claim that the code feels faster. Establish the
contract before changing source, then evaluate the candidate against the same baseline.

## Contract

Record all of these fields before the first optimization edit:

1. Objective and the user-visible reason for it.
2. Workload id, exact command, working directory and fixture digest or source commit.
3. Environment: OS, architecture, Node version, CPU/concurrency assumption and any warmup state.
4. Metric direction (lower or higher is better), aggregate (min, median, p95 or max) and unit.
5. Warmup count (0-10), sample count (5-30) and total time budget.
6. Maximum acceptable relative range, computed as (max - min) / median.
7. Maximum acceptable regression as a fraction of the baseline aggregate.

Use the repository's existing benchmark when one exists. Do not replace a real workload with a toy
loop merely to obtain a green number. Do not install packages, download fixtures or contact an
external service unless the user authorized that cost and scope.

## Measurement loop

1. Run the baseline with the declared workload and environment. Keep the raw samples.
2. If the baseline is noisy beyond the contract, stop and report the blocker. Do not widen the
   threshold after seeing the data.
3. Make one small, reversible optimization at a time.
4. Rerun the candidate with the identical contract and environment.
5. Compare the declared aggregate, report the relative change and the regression ratio, and record
   every sample, the baseline digest and the artifact path.
6. Rerun functional checks required by the repository before claiming a completed optimization.

## Verdict

A pass requires all of the following:

- the baseline and candidate were measured, not inferred;
- both measurements are within the declared noise limit;
- the candidate is within the regression budget in the contract's direction;
- the result artifact matches the measured record by SHA-256; and
- the repository's required correctness checks still pass.

A noisy, failed, missing or unverifiable measurement is blocked. If a result is uncertain, report it
as uncertain rather than converting it into a pass. Do not treat ordinary unit tests as the
performance evaluator unless the contract explicitly names them as the metric.

Task: $ARGUMENTS
`;

export const PERFORMANCE_COMMAND_MARKDOWN = `---
description: Define and evaluate a measurable performance goal
---

Load the \`omd-performance-evaluator\` skill. Establish the measurement contract before editing,
measure a baseline and candidate with identical workloads, and report the artifact digest,
samples, noise and regression verdict. Use $ARGUMENTS as the objective.
`;
