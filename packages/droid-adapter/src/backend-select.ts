import type { BackendKind } from '@droidkit/core';

export type BackendPreference = 'auto' | BackendKind;

export type BackendAuthSource = 'droid-login' | 'factory-api-key' | 'missing';

export interface BackendSelectionOptions {
  readonly preference?: BackendPreference;
  readonly env?: NodeJS.ProcessEnv;
}

export interface BackendSelection {
  readonly backend: BackendKind;
  readonly authSource: BackendAuthSource;
  readonly ready: boolean;
  readonly requiresFactoryApiKey: boolean;
  readonly promptRequired: boolean;
  readonly message: string;
}

const hasFactoryApiKey = (env: NodeJS.ProcessEnv): boolean => {
  const value = env['FACTORY_API_KEY'];
  return typeof value === 'string' && value.trim().length > 0;
};

/**
 * Selects the Droid execution backend without reading or exposing raw credentials.
 * Default (`auto`) prefers the native `exec` backend authenticated via `droid login`
 * whenever `FACTORY_API_KEY` is absent, so plugin users never have to generate an API key.
 */
export const selectDroidBackend = (options: BackendSelectionOptions = {}): BackendSelection => {
  const preference: BackendPreference = options.preference ?? 'auto';
  const env = options.env ?? process.env;
  const keyPresent = hasFactoryApiKey(env);

  if (preference === 'exec') {
    return {
      backend: 'exec',
      authSource: 'droid-login',
      ready: true,
      requiresFactoryApiKey: false,
      promptRequired: false,
      message:
        'Using Droid exec backend with existing native `droid login` auth; no FACTORY_API_KEY required.',
    };
  }

  if (preference === 'sdk') {
    if (keyPresent) {
      return {
        backend: 'sdk',
        authSource: 'factory-api-key',
        ready: true,
        requiresFactoryApiKey: true,
        promptRequired: false,
        message: 'Using Droid SDK backend with FACTORY_API_KEY from environment.',
      };
    }
    return {
      backend: 'sdk',
      authSource: 'missing',
      ready: false,
      requiresFactoryApiKey: true,
      promptRequired: true,
      message:
        'Droid SDK backend requires FACTORY_API_KEY (it does not reuse `droid login`). ' +
        'Export FACTORY_API_KEY in your shell or switch to the default `exec` backend.',
    };
  }

  // auto: use SDK when FACTORY_API_KEY is explicitly configured, otherwise zero-config exec via droid login
  if (keyPresent) {
    return {
      backend: 'sdk',
      authSource: 'factory-api-key',
      ready: true,
      requiresFactoryApiKey: true,
      promptRequired: false,
      message: 'FACTORY_API_KEY detected; SDK backend is available alongside native exec.',
    };
  }

  return {
    backend: 'exec',
    authSource: 'droid-login',
    ready: true,
    requiresFactoryApiKey: false,
    promptRequired: false,
    message:
      'No FACTORY_API_KEY needed: defaulting to exec backend with native `droid login` auth.',
  };
};
