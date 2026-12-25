import type { BackendKind } from '@droidkit/core';

export const ADAPTER_VERSION = '0.0.0' as const;

export interface EngineProbe {
  readonly backend: BackendKind;
  readonly droidVersion: string | null;
  readonly sdkVersion: string | null;
}

export * from './backend-select.js';
export * from './exec/index.js';
export * from './sdk/index.js';
