import type { TeamBridge, TeamTaskInput, TeamTaskResult } from '../ultragoal/index.js';

export type TeamBridgeHandler = (input: TeamTaskInput) => Promise<TeamTaskResult>;

export class FakeTeamBridge implements TeamBridge {
  readonly calls: TeamTaskInput[] = [];
  private readonly handler: TeamBridgeHandler;

  constructor(handler: TeamBridgeHandler) {
    this.handler = handler;
  }

  async execute(input: TeamTaskInput): Promise<TeamTaskResult> {
    this.calls.push(input);
    return this.handler(input);
  }
}
