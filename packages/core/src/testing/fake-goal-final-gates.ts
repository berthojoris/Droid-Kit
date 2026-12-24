import type {
  GoalFinalGateEvidence,
  GoalFinalGateInput,
  GoalFinalGates,
} from '../ultragoal/index.js';

export type GoalFinalGatesHandler = (input: GoalFinalGateInput) => Promise<GoalFinalGateEvidence>;

export class FakeGoalFinalGates implements GoalFinalGates {
  readonly calls: GoalFinalGateInput[] = [];
  private readonly handler: GoalFinalGatesHandler;

  constructor(handler: GoalFinalGatesHandler) {
    this.handler = handler;
  }

  async evaluate(input: GoalFinalGateInput): Promise<GoalFinalGateEvidence> {
    this.calls.push(input);
    return this.handler(input);
  }
}
