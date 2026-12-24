import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, omdConfigSchema } from '../../src/domain/index.js';
import {
  CONFIG_LAYER_NAMES,
  ConfigMergeError,
  mergeConfigLayers,
  parseConfig,
} from '../../src/config/index.js';

describe('mergeConfigLayers', () => {
  it('returns validated built-in defaults when no layer is supplied', () => {
    expect(mergeConfigLayers({})).toEqual(DEFAULT_CONFIG);
  });

  it('applies user, project and explicit layers in ascending precedence', () => {
    const config = mergeConfigLayers({
      user: {
        stateRoot: 'C:/omd-state',
        execution: { maxWorkers: 2 },
        models: { roles: { executor: 'gpt-6-sol' } },
      },
      project: {
        execution: { maxWorkers: 4, taskTimeoutMs: 600_000 },
        models: { roles: { 'code-reviewer': 'claude-opus-5-5' } },
      },
      explicit: { execution: { backend: 'exec' } },
    });

    expect(config.stateRoot).toBe('C:/omd-state');
    expect(config.execution.maxWorkers).toBe(4);
    expect(config.execution.taskTimeoutMs).toBe(600_000);
    expect(config.execution.backend).toBe('exec');
    expect(config.models.roles).toEqual({
      executor: 'gpt-6-sol',
      'team-executor': 'inherit',
      'code-reviewer': 'claude-opus-5-5',
    });
  });

  it('merges nested tier maps instead of replacing the whole section', () => {
    const config = mergeConfigLayers({
      user: { models: { tiers: { light: 'gpt-6-sol' } } },
      project: { models: { tiers: { heavy: 'claude-opus-5-5' } } },
    });

    expect(config.models.tiers).toEqual({
      light: 'gpt-6-sol',
      medium: 'inherit',
      heavy: 'claude-opus-5-5',
    });
  });

  it('does not mutate caller layers', () => {
    const user = { execution: { maxWorkers: 1 }, models: { roles: { executor: 'gpt-6-sol' } } };
    const before = structuredClone(user);

    mergeConfigLayers({ user, explicit: { execution: { maxWorkers: 2 } } });

    expect(user).toEqual(before);
  });

  it('rejects unknown keys through the strict schema', () => {
    expect(() => mergeConfigLayers({ project: { unknownSection: true } })).toThrow();
  });

  it('rejects an unsupported schema version', () => {
    expect(() => mergeConfigLayers({ user: { schemaVersion: 2 } })).toThrow();
  });

  it('rejects a cross-field violation after merging', () => {
    expect(() =>
      mergeConfigLayers({ project: { execution: { maxWorkers: 9, workerCap: 8 } } }),
    ).toThrow(/maxWorkers/);
  });

  it('rejects unsafe keys before merging and does not pollute prototypes', () => {
    const unsafe = JSON.parse('{"execution":{"__proto__":{"polluted":true}}}') as unknown;

    expect(() => mergeConfigLayers({ user: unsafe })).toThrow(ConfigMergeError);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
    expect(Object.hasOwn({}, 'polluted')).toBe(false);
  });

  it('rejects non-object layers with a typed error', () => {
    for (const layer of [null, [], 'settings', 7]) {
      expect(() => mergeConfigLayers({ user: layer })).toThrow(ConfigMergeError);
    }
  });

  it('accepts the documented example settings', () => {
    const example = {
      schemaVersion: 1,
      execution: {
        backend: 'auto',
        maxWorkers: 3,
        workerCap: 8,
        maxRetries: 2,
        taskTimeoutMs: 1_800_000,
        runTimeoutMs: 7_200_000,
        qaMaxCycles: 5,
        autonomy: 'inherit',
      },
      models: {
        tiers: { light: 'inherit', medium: 'inherit', heavy: 'inherit' },
        roles: {
          executor: 'inherit',
          'team-executor': 'inherit',
          'code-reviewer': 'inherit',
        },
        allowFallback: false,
      },
      features: {
        workstreams: false,
        mcp: false,
        externalAdvisors: false,
        notifications: false,
        visualBrowser: false,
      },
      logging: { retentionDays: 14, includeTranscripts: false, redact: true },
      git: { isolateWriters: true, autoPush: false },
    };

    expect(parseConfig(example)).toEqual(DEFAULT_CONFIG);
    expect(() => parseConfig({ ...example, git: { ...example.git, autoPush: true } })).toThrow();
  });

  it('pins the precedence order', () => {
    expect(CONFIG_LAYER_NAMES).toEqual(['user', 'project', 'explicit']);
    expect(omdConfigSchema.safeParse(DEFAULT_CONFIG).success).toBe(true);
  });
});
