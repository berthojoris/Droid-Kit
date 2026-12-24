import { DEFAULT_CONFIG, omdConfigSchema, type OmdConfig } from '../domain/index.js';

/** Layers in ascending precedence; later layers win over earlier ones. */
export interface ConfigLayers {
  readonly user?: unknown;
  readonly project?: unknown;
  readonly explicit?: unknown;
}

export type ConfigLayerName = keyof ConfigLayers;

export const CONFIG_LAYER_NAMES = ['user', 'project', 'explicit'] as const;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class ConfigMergeError extends Error {
  readonly code: 'invalid-layer' | 'unsafe-key';

  constructor(code: 'invalid-layer' | 'unsafe-key', message: string) {
    super(message);
    this.name = 'ConfigMergeError';
    this.code = code;
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
};

const assertObject = (value: unknown, layer: ConfigLayerName): Record<string, unknown> => {
  if (!isPlainObject(value)) {
    throw new ConfigMergeError('invalid-layer', `config layer "${layer}" must be a JSON object`);
  }
  return value;
};

const mergeObjects = (
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
  path: string,
): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...base };
  for (const key of Object.keys(overlay)) {
    if (UNSAFE_KEYS.has(key)) {
      throw new ConfigMergeError('unsafe-key', `${path}.${key}: unsafe configuration key`);
    }
    const next = overlay[key];
    const current = merged[key];
    if (isPlainObject(next) && isPlainObject(current)) {
      merged[key] = mergeObjects(current, next, `${path}.${key}`);
    } else {
      merged[key] = structuredClone(next);
    }
  }
  return merged;
};

/**
 * Merges settings layers without reading files: the caller owns locations and I/O. Every layer
 * must be a JSON object; unknown or unsafe keys and unsupported schema versions fail the final
 * strict parse rather than being silently dropped.
 */
export const mergeConfigLayers = (layers: ConfigLayers): OmdConfig => {
  let merged = structuredClone(DEFAULT_CONFIG) as Record<string, unknown>;
  for (const name of CONFIG_LAYER_NAMES) {
    const layer = layers[name];
    if (layer === undefined) continue;
    merged = mergeObjects(merged, assertObject(layer, name), '$');
  }
  return omdConfigSchema.parse(merged);
};

export const parseConfig = (input: unknown): OmdConfig => omdConfigSchema.parse(input);
