/** Provider-neutral surface the SDK engine needs; the production facade adapts @factory/droid-sdk. */
export const SDK_AUTONOMY_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type SdkAutonomy = (typeof SDK_AUTONOMY_LEVELS)[number];

export const SDK_EFFORT_LEVELS = ['low', 'medium', 'high'] as const;
export type SdkEffort = (typeof SDK_EFFORT_LEVELS)[number];

export interface SdkSessionSettings {
  readonly modelId?: string;
  readonly autonomy?: SdkAutonomy;
  readonly effort?: SdkEffort;
}

export interface SdkCreateSessionOptions extends SdkSessionSettings {
  readonly cwd: string;
  readonly allowedTools: readonly string[];
  readonly abortSignal?: AbortSignal;
}

export interface SdkResumeSessionOptions {
  readonly abortSignal?: AbortSignal;
}

export interface SdkStreamOptions {
  readonly abortSignal: AbortSignal;
}

export interface SdkSessionHandle {
  readonly id: string;
  stream(prompt: string, options: SdkStreamOptions): AsyncIterable<unknown>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
  updateSettings(settings: SdkSessionSettings): Promise<void>;
  waitForBackgroundWork?(options: SdkStreamOptions): Promise<void>;
}

export interface SdkModelInfo {
  readonly id: string;
  readonly displayName: string;
}

export interface SdkFacade {
  createSession(options: SdkCreateSessionOptions): Promise<SdkSessionHandle>;
  resumeSession(sessionId: string, options?: SdkResumeSessionOptions): Promise<SdkSessionHandle>;
  listModels(options: SdkStreamOptions): Promise<readonly SdkModelInfo[]>;
}
