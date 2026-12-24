import {
  AutonomyLevel,
  ReasoningEffort,
  ToolConfirmationOutcome,
  configure,
  createSession,
  listModels,
} from '@factory/droid-sdk/node';

const model = 'gpt-6.2-sol';
configure({ execPath: 'droid' });

async function openSession(modelId) {
  return createSession({
    cwd: process.cwd(),
    autonomyLevel: AutonomyLevel.Low,
    permissionHandler: () => ToolConfirmationOutcome.Cancel,
    restrictToolIds: ['Read'],
    modelId,
    reasoningEffort: ReasoningEffort.High,
  });
}

async function main() {
  const models = await listModels();
  console.log(JSON.stringify({ step: 'listModels', count: models.length }));

  const session = await openSession(model);
  console.log(
    JSON.stringify({
      step: 'session',
      id: session.id,
      settings: session.settings,
    })
  );

  const tools = await session.listTools();
  console.log(
    JSON.stringify({
      step: 'tools',
      count: tools.length,
      llmIds: tools.map((tool) => tool.llmId),
    })
  );

  let result;
  let eventCount = 0;
  for await (const event of session.stream('Reply with exactly: SDK_PROBE_OK')) {
    eventCount += 1;
    if (event.type === 'result') {
      result = {
        type: event.type,
        subtype: event.subtype,
        isError: event.isError,
        text: event.text,
      };
      break;
    }
  }
  console.log(JSON.stringify({ step: 'stream', eventCount, result }));

  let scopedTools = [];
  try {
    const probeSession = await openSession(model);
    scopedTools = (await probeSession.listTools()).map((tool) => tool.llmId);
    await probeSession.close();
  } catch (error) {
    console.log(
      JSON.stringify({
        step: 'toolScope',
        errorName: error?.name,
        errorMessage: String(error?.message ?? error).slice(0, 200),
      })
    );
  }
  console.log(JSON.stringify({ step: 'toolScope', llmIds: scopedTools }));

  try {
    await openSession('not-a-real-model');
    console.log(JSON.stringify({ step: 'unknownModel', accepted: true }));
  } catch (error) {
    console.log(
      JSON.stringify({
        step: 'unknownModel',
        accepted: false,
        errorName: error?.name,
        errorMessage: String(error?.message ?? error).slice(0, 200),
      })
    );
  }

  await session.close();
}

main().catch((error) => {
  console.log(
    JSON.stringify({
      step: 'fatal',
      errorName: error?.name,
      errorMessage: String(error?.message ?? error).slice(0, 300),
    })
  );
  process.exit(1);
});
