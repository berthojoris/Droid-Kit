import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, omdConfigSchema } from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const EXAMPLE_SETTINGS_URL = new URL(
  '../../../../examples/omd.settings.example.json',
  import.meta.url,
);
const exampleSettings = JSON.parse(readFileSync(EXAMPLE_SETTINGS_URL, 'utf8')) as unknown;

const config = omdConfigSchema.parse(loadValidFixture('config.v1.json'));

describe('omdConfigSchema', () => {
  it('accepts the v1 fixture', () => {
    expect(config.schemaVersion).toBe(1);
    expect(config.stateRoot).toBe('/work/omd-state');
    expect(config.models.tiers.heavy).toBe('gpt-6.2-sol');
    expect(config.models.roles['team-executor']).toBe('gpt-6.2-sol');
  });

  it('parses examples/omd.settings.example.json', () => {
    const parsed = omdConfigSchema.parse(exampleSettings);
    expect(parsed.execution.backend).toBe('auto');
    expect(parsed.execution.workerCap).toBe(8);
    expect(parsed.models.roles['code-reviewer']).toBe('inherit');
    expect(parsed.features.visualBrowser).toBe(false);
    expect(parsed.logging.redact).toBe(true);
    expect(parsed.git.isolateWriters).toBe(true);
    expect(parsed.stateRoot).toBeUndefined();
  });

  it('keeps DEFAULT_CONFIG identical to the documented example', () => {
    expect(DEFAULT_CONFIG).toEqual(omdConfigSchema.parse(exampleSettings));
  });

  it('accepts DEFAULT_CONFIG', () => {
    expect(omdConfigSchema.parse(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
  });

  it('documents the baseline defaults from the architecture', () => {
    expect(DEFAULT_CONFIG.execution.maxWorkers).toBe(3);
    expect(DEFAULT_CONFIG.execution.workerCap).toBe(8);
    expect(DEFAULT_CONFIG.execution.maxRetries).toBe(2);
    expect(DEFAULT_CONFIG.execution.taskTimeoutMs).toBe(1_800_000);
    expect(DEFAULT_CONFIG.execution.runTimeoutMs).toBe(7_200_000);
    expect(DEFAULT_CONFIG.execution.qaMaxCycles).toBe(5);
    expect(DEFAULT_CONFIG.execution.autonomy).toBe('inherit');
    expect(DEFAULT_CONFIG.logging.retentionDays).toBe(14);
    expect(DEFAULT_CONFIG.features.notifications).toBe(false);
    expect(DEFAULT_CONFIG.git.autoPush).toBe(false);
  });

  it('accepts an explicit model id and fallback consent', () => {
    const withModels = {
      ...config,
      models: {
        ...config.models,
        tiers: { ...config.models.tiers, light: 'gpt-6.2-sol' },
        allowFallback: true,
      },
    };
    expect(omdConfigSchema.safeParse(withModels).success).toBe(true);
  });

  it('rejects maxWorkers above the documented cap of 8', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, maxWorkers: 9 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects maxWorkers below 1', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, maxWorkers: 0 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects maxWorkers above workerCap', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, maxWorkers: 8, workerCap: 3 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects workerCap above the documented cap of 8', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, workerCap: 9 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects maxRetries above the documented cap of 10', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, maxRetries: 11 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects a negative maxRetries', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, maxRetries: -1 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects qaMaxCycles above the documented cap of 5', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, qaMaxCycles: 6 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects a non-positive task timeout', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, taskTimeoutMs: 0 },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects a run timeout shorter than the task timeout', () => {
    const invalid = {
      ...config,
      execution: {
        ...config.execution,
        taskTimeoutMs: 3_600_000,
        runTimeoutMs: 1_800_000,
      },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects an undocumented execution backend', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, backend: 'native-task' },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects retentionDays outside the documented range', () => {
    for (const retentionDays of [0, 3651]) {
      const invalid = { ...config, logging: { ...config.logging, retentionDays } };
      expect(omdConfigSchema.safeParse(invalid).success, String(retentionDays)).toBe(false);
    }
  });

  it('rejects an unknown top-level key', () => {
    expect(omdConfigSchema.safeParse({ ...config, apiKey: 'nope' }).success).toBe(false);
  });

  it('rejects an unknown execution key', () => {
    const invalid = {
      ...config,
      execution: { ...config.execution, modelId: 'gpt-6.2-sol' },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects an unknown model tier', () => {
    const invalid = {
      ...config,
      models: { ...config.models, tiers: { ...config.models.tiers, xl: 'inherit' } },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects an invalid role key in models.roles', () => {
    for (const roleKey of ['Code-Reviewer', 'code reviewer', '1reviewer']) {
      const invalid = {
        ...config,
        models: { ...config.models, roles: { [roleKey]: 'inherit' } },
      };
      expect(omdConfigSchema.safeParse(invalid).success, roleKey).toBe(false);
    }
  });

  it('rejects a model reference that is neither inherit nor an exact model id', () => {
    const invalid = {
      ...config,
      models: { ...config.models, tiers: { ...config.models.tiers, light: 'not a model' } },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects an unknown feature flag', () => {
    const invalid = {
      ...config,
      features: { ...config.features, telemetry: true },
    };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects a missing feature flag instead of silently defaulting', () => {
    const { notifications, ...partialFeatures } = config.features;
    expect(notifications).toBe(false);
    expect(omdConfigSchema.safeParse({ ...config, features: partialFeatures }).success).toBe(false);
  });

  it('rejects an unknown git key', () => {
    const invalid = { ...config, git: { ...config.git, autoCommit: true } };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects autoPush enabled', () => {
    const invalid = { ...config, git: { ...config.git, autoPush: true } };
    expect(omdConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects a relative stateRoot', () => {
    expect(omdConfigSchema.safeParse({ ...config, stateRoot: '.omd-state' }).success).toBe(false);
  });

  it('rejects an unsupported config version', () => {
    expect(omdConfigSchema.safeParse({ ...config, schemaVersion: 2 }).success).toBe(false);
  });
});
