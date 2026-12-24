import type {
  AutonomyLevel,
  DroidSession,
  ReasoningEffort,
  UpdateSessionSettingsOptions,
} from '@factory/droid-sdk/node';

import type {
  SdkAutonomy,
  SdkCreateSessionOptions,
  SdkEffort,
  SdkFacade,
  SdkModelInfo,
  SdkResumeSessionOptions,
  SdkSessionHandle,
  SdkSessionSettings,
} from './types.js';

type FactorySdkModule = typeof import('@factory/droid-sdk/node');
type CreateOptions = NonNullable<Parameters<FactorySdkModule['createSession']>[0]>;
type ResumeOptions = NonNullable<Parameters<FactorySdkModule['resumeSession']>[1]>;

const autonomyFor = (sdk: FactorySdkModule, value: SdkAutonomy): AutonomyLevel => {
  switch (value) {
    case 'off':
      return sdk.AutonomyLevel.Off;
    case 'low':
      return sdk.AutonomyLevel.Low;
    case 'medium':
      return sdk.AutonomyLevel.Medium;
    case 'high':
      return sdk.AutonomyLevel.High;
  }
};

const effortFor = (sdk: FactorySdkModule, value: SdkEffort): ReasoningEffort => {
  switch (value) {
    case 'low':
      return sdk.ReasoningEffort.Low;
    case 'medium':
      return sdk.ReasoningEffort.Medium;
    case 'high':
      return sdk.ReasoningEffort.High;
  }
};

const settingsFor = (
  sdk: FactorySdkModule,
  settings: SdkSessionSettings,
): UpdateSessionSettingsOptions => {
  const result: UpdateSessionSettingsOptions = {};
  if (settings.modelId !== undefined) result.modelId = settings.modelId;
  if (settings.effort !== undefined) result.reasoningEffort = effortFor(sdk, settings.effort);
  if (settings.autonomy !== undefined) {
    result.interactionMode = sdk.DroidInteractionMode.Auto;
    result.autonomyLevel = autonomyFor(sdk, settings.autonomy);
  }
  return result;
};

const permissionHandler = () => () => ({ selectedOption: 'cancel' as const });

const askUserHandler = (sdk: FactorySdkModule) => () =>
  sdk.AskUserResultSchema.parse({ cancelled: true, answers: [] });

const wrapSession = (sdk: FactorySdkModule, session: DroidSession): SdkSessionHandle => ({
  id: session.id,
  stream: (prompt, options) => session.stream(prompt, options),
  interrupt: () => session.interrupt(),
  close: () => session.close(),
  updateSettings: async (settings) => {
    await session.updateSettings(settingsFor(sdk, settings));
  },
  waitForBackgroundWork: (options) => session.waitForBackgroundWork(options),
});

const createOptionsFor = (sdk: FactorySdkModule, input: SdkCreateSessionOptions): CreateOptions => {
  const options: CreateOptions = {
    cwd: input.cwd,
    permissionHandler: permissionHandler(),
    askUserHandler: askUserHandler(sdk),
  };
  if (input.modelId !== undefined) options.modelId = input.modelId;
  if (input.autonomy !== undefined) {
    options.interactionMode = sdk.DroidInteractionMode.Auto;
    options.autonomyLevel = autonomyFor(sdk, input.autonomy);
  }
  if (input.effort !== undefined) options.reasoningEffort = effortFor(sdk, input.effort);
  if (input.allowedTools.length > 0) options.restrictToolIds = [...input.allowedTools];
  if (input.abortSignal !== undefined) options.abortSignal = input.abortSignal;
  return options;
};

/** Adapts the public SDK functions so the engine owns construction and tests can inject a fake. */
export const createFactorySdkFacade = (sdk: FactorySdkModule): SdkFacade => ({
  createSession: async (input) =>
    wrapSession(sdk, await sdk.createSession(createOptionsFor(sdk, input))),
  resumeSession: async (sessionId: string, input?: SdkResumeSessionOptions) => {
    const options: ResumeOptions = {
      permissionHandler: permissionHandler(),
      askUserHandler: askUserHandler(sdk),
    };
    if (input?.abortSignal !== undefined) options.abortSignal = input.abortSignal;
    return wrapSession(sdk, await sdk.resumeSession(sessionId, options));
  },
  listModels: async (options): Promise<readonly SdkModelInfo[]> => {
    const models = await sdk.listModels({ abortSignal: options.abortSignal });
    return models.map((model) => ({ id: model.id, displayName: model.displayName }));
  },
});

export const loadFactorySdkFacade = async (): Promise<SdkFacade> =>
  createFactorySdkFacade(await import('@factory/droid-sdk/node'));
