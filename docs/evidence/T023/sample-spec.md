# Deep Interview Specification

Status: complete
Profile: quick
Ambiguity: 0.100 / threshold 0.300 (omd-ambiguity-v1)
Rounds: 5 / 5
Spec artifact: <projectRoot>\.omd\interviews\33333333-3333-4333-8333-333333333333\spec.md

## Brief

Make the interview flow observable without changing user source.

## Repository inspection

- Strict TypeScript project.
- OMD state lives under .omd/.

## Clarity

| Dimension | Weight | Clarity | Gap |
| --- | --- | --- | --- |
| intent | 0.28 | 0.900 | 0.028 |
| scope | 0.22 | 0.900 | 0.022 |
| constraints | 0.18 | 0.900 | 0.018 |
| acceptance | 0.20 | 0.900 | 0.020 |
| dependencies | 0.12 | 0.900 | 0.012 |

## Questions and answers

### 1. [intent] What outcome should this work produce, and which observable user or system behavior proves it?

Answer: Concrete intent answer from the parent.

Clarity updates: intent=0.90

### 2. [scope] Which paths, components and platforms are in scope, and what is explicitly out of scope?

Answer: Concrete scope answer from the parent.

Clarity updates: scope=0.90

### 3. [constraints] Which constraints are non-negotiable, such as permissions, compatibility, deadlines or cost?

Answer: Concrete constraints answer from the parent.

Clarity updates: constraints=0.90

### 4. [acceptance] What concrete checks or evidence will prove the work is complete?

Answer: Concrete acceptance answer from the parent.

Clarity updates: acceptance=0.90

### 5. [dependencies] Which existing tasks, services or reviewers must land first?

Answer: Concrete dependencies answer from the parent.

Clarity updates: dependencies=0.90

## Acceptance criteria

- The parent asks one question per turn.
- No user source file is written.

## Non-goals

- Do not publish or push.

## Assumptions

- Repository facts are current.

## Decision log

- 2026-01-01T00:00:00.000Z — profile quick: At most 5 rounds; ambiguity threshold 0.3.
- 2026-01-01T00:00:05.000Z — ambiguity threshold met: Score 0.1 is at or below 0.3.
- 2026-01-01T00:00:06.000Z — scope confirmed: The fixture names only the OMD state directory.
- 2026-01-01T00:00:06.000Z — spec finalized: 2 acceptance criteria and 1 non-goals recorded.
