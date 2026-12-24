import {
  AutonomyLevel,
  ReasoningEffort,
  ToolConfirmationOutcome,
  configure,
  createSession,
  listModels,
  type DroidSession,
  type DroidStreamMessage,
  type ModelInfo,
} from '@factory/droid-sdk/node';

const config = { execPath: 'droid' } satisfies Parameters<typeof configure>[0];
configure(config);

export async function probe(): Promise<{
  session: DroidSession;
  events: DroidStreamMessage[];
  models: ModelInfo[];
}> {
  const session = await createSession({
    cwd: process.cwd(),
    autonomyLevel: AutonomyLevel.Low,
    permissionHandler: () => ToolConfirmationOutcome.Cancel,
    restrictToolIds: ['Read'],
    modelId: 'gpt-6.2-sol',
    reasoningEffort: ReasoningEffort.High,
  });

  const events: DroidStreamMessage[] = [];
  for await (const event of session.stream('Reply with exactly: ok')) {
    events.push(event);
    if (event.type === 'result') {
      break;
    }
  }

  const models = await listModels();
  await session.close();
  return { session, events, models };
}
