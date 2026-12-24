import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CONFIG,
  omdConfigSchema,
  type ModelSettings,
  type OmdConfig,
} from '../../src/domain/index.js';
import {
  modelCatalogEntrySchema,
  modelCatalogSchema,
  parseModelCatalog,
  redactRoutingConfig,
  resolveRoute,
  routingRequestSchema,
  type ModelCatalogEntry,
  type ModelTier,
} from '../../src/routing/index.js';
import type { RoutingResult } from '../../src/routing/resolve.js';

const expectBlocker = (
  result: RoutingResult,
  code: string,
  reference: string | undefined,
): void => {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const blocker = result.blockers[0];
  expect(blocker?.code).toBe(code);
  expect(blocker?.reference).toBe(reference);
  expect(typeof blocker?.message).toBe('string');
};

const entry = (
  id: string,
  supported: readonly ('none' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max')[],
  defaultEffort: 'none' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max',
  displayName?: string,
): ModelCatalogEntry =>
  modelCatalogEntrySchema.parse({
    id,
    ...(displayName === undefined ? {} : { displayName }),
    reasoning: { supported, default: defaultEffort },
  });

const CATALOG = parseModelCatalog({
  source: 'fixture-catalog',
  entries: [
    entry('gpt-6.2-sol', ['low', 'medium', 'high'], 'medium', 'GPT 6.2 Sol'),
    entry('gpt-6-sol', ['none', 'low', 'medium', 'high'], 'medium'),
    entry('claude-opus-5-5', ['low', 'medium', 'high'], 'medium', 'Opus 5.5'),
    entry('low-only', ['low'], 'low'),
    modelCatalogEntrySchema.parse({ id: 'auto', reasoning: null }),
  ],
});

interface ConfigOverrides {
  readonly tiers?: Partial<Record<ModelTier, string>>;
  readonly roles?: Readonly<Record<string, string>>;
  readonly allowFallback?: boolean;
  readonly stateRoot?: string;
}

const config = (overrides: ConfigOverrides = {}): OmdConfig => {
  const models: ModelSettings = {
    tiers: {
      light: overrides.tiers?.light ?? 'inherit',
      medium: overrides.tiers?.medium ?? 'inherit',
      heavy: overrides.tiers?.heavy ?? 'inherit',
    },
    roles: { ...DEFAULT_CONFIG.models.roles, ...overrides.roles },
    allowFallback: overrides.allowFallback ?? false,
  };
  return omdConfigSchema.parse({
    ...DEFAULT_CONFIG,
    ...(overrides.stateRoot === undefined ? {} : { stateRoot: overrides.stateRoot }),
    models,
  });
};

describe('resolveRoute', () => {
  it('inherits the host model by default', () => {
    const result = resolveRoute(config(), CATALOG, {});

    expect(result).toEqual({
      ok: true,
      route: {
        kind: 'inherit',
        requestedBy: 'tier',
        resolvedTier: 'medium',
        modelId: null,
        displayName: null,
        effort: null,
        effortSource: 'not-applicable',
        hostDefaultEffort: null,
        fallbackFrom: [],
        fallbackUsed: false,
        catalogSource: null,
      },
    });
  });

  it('resolves an explicit tier to an exact catalog model', () => {
    const result = resolveRoute(config({ tiers: { light: 'gpt-6.2-sol' } }), CATALOG, {
      tier: 'light',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.route).toMatchObject({
      kind: 'model',
      requestedBy: 'tier',
      resolvedTier: 'light',
      modelId: 'gpt-6.2-sol',
      displayName: 'GPT 6.2 Sol',
      effort: null,
      effortSource: 'host-default',
      hostDefaultEffort: 'medium',
      catalogSource: 'fixture-catalog',
    });
  });

  it('defaults an unspecified tier to medium', () => {
    const result = resolveRoute(config({ tiers: { medium: 'claude-opus-5-5' } }), CATALOG, {});

    expect(result.ok && result.route).toMatchObject({
      kind: 'model',
      resolvedTier: 'medium',
      modelId: 'claude-opus-5-5',
    });
  });

  it('lets a role override the tier and an explicit request override the role', () => {
    const role = resolveRoute(
      config({ tiers: { medium: 'claude-opus-5-5' }, roles: { executor: 'gpt-6.2-sol' } }),
      CATALOG,
      { tier: 'medium', role: 'executor' },
    );
    expect(role.ok && role.route).toMatchObject({
      modelId: 'gpt-6.2-sol',
      requestedBy: 'role',
    });

    const explicit = resolveRoute(
      config({ tiers: { medium: 'claude-opus-5-5' }, roles: { executor: 'gpt-6.2-sol' } }),
      CATALOG,
      { tier: 'medium', role: 'executor', requestedModel: 'gpt-6-sol' },
    );
    expect(explicit.ok && explicit.route).toMatchObject({
      modelId: 'gpt-6-sol',
      requestedBy: 'explicit',
    });
  });

  it('treats an explicit inherit as a terminal valid request', () => {
    const result = resolveRoute(
      config({ tiers: { medium: 'gpt-6.2-sol' }, roles: { executor: 'claude-opus-5-5' } }),
      CATALOG,
      { requestedModel: 'inherit', role: 'executor' },
    );

    expect(result.ok && result.route).toMatchObject({
      kind: 'inherit',
      requestedBy: 'explicit',
      fallbackFrom: [],
    });
  });

  it('passes an explicit supported effort through', () => {
    const result = resolveRoute(config({ tiers: { medium: 'gpt-6.2-sol' } }), CATALOG, {
      effort: 'low',
    });

    expect(result.ok && result.route).toMatchObject({
      effort: 'low',
      effortSource: 'explicit',
      hostDefaultEffort: 'medium',
    });
  });

  it('rejects a model that exposes no reasoning control when an effort is requested', () => {
    const result = resolveRoute(config({ tiers: { medium: 'auto' } }), CATALOG, { effort: 'high' });
    expectBlocker(result, 'effort-unsupported', 'auto');
  });

  it('rejects an effort the model does not list', () => {
    const result = resolveRoute(config({ tiers: { medium: 'low-only' } }), CATALOG, {
      effort: 'high',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.blockers).toHaveLength(1);
    expect(result.blockers[0]).toMatchObject({
      code: 'effort-unsupported',
      reference: 'low-only',
    });
    expect(typeof result.blockers[0]?.message).toBe('string');
  });

  it('rejects an unknown model when fallback is not allowed', () => {
    const result = resolveRoute(
      config({ tiers: { medium: 'missing-model' }, allowFallback: false }),
      CATALOG,
      {},
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.blockers).toHaveLength(1);
    expect(result.blockers[0]).toMatchObject({
      code: 'unknown-model',
      reference: 'missing-model',
    });
    expect(typeof result.blockers[0]?.message).toBe('string');
  });

  it('falls back down the role and tier chain only when allowed', () => {
    const fallbackConfig = config({
      tiers: { medium: 'gpt-6.2-sol' },
      roles: { executor: 'missing-model' },
      allowFallback: true,
    });
    const result = resolveRoute(fallbackConfig, CATALOG, { role: 'executor' });

    expect(result.ok && result.route).toMatchObject({
      kind: 'model',
      modelId: 'gpt-6.2-sol',
      requestedBy: 'tier',
      fallbackFrom: ['missing-model'],
      fallbackUsed: true,
    });
  });

  it('can fall back to inherit when only the host can select a model', () => {
    const result = resolveRoute(
      config({ roles: { executor: 'missing-model' }, allowFallback: true }),
      CATALOG,
      { role: 'executor' },
    );

    expect(result.ok && result.route).toMatchObject({
      kind: 'inherit',
      requestedBy: 'tier',
      fallbackFrom: ['missing-model'],
      fallbackUsed: true,
    });
  });

  it('falls back when the requested effort is unsupported by the first model', () => {
    const result = resolveRoute(
      config({
        tiers: { medium: 'gpt-6.2-sol' },
        roles: { executor: 'low-only' },
        allowFallback: true,
      }),
      CATALOG,
      { role: 'executor', effort: 'high' },
    );

    expect(result.ok && result.route).toMatchObject({
      modelId: 'gpt-6.2-sol',
      effort: 'high',
      fallbackFrom: ['low-only'],
    });
  });

  it('reports every skipped reference when the fallback chain is exhausted', () => {
    const result = resolveRoute(
      config({
        tiers: { medium: 'also-missing' },
        roles: { executor: 'missing-model' },
        allowFallback: true,
      }),
      CATALOG,
      { role: 'executor' },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.blockers.map((blocker) => blocker.code)).toEqual([
      'unknown-model',
      'unknown-model',
      'no-candidate',
    ]);
    expect(result.blockers.map((blocker) => blocker.reference)).toEqual([
      'missing-model',
      'also-missing',
      undefined,
    ]);
  });

  it('does not use the catalog for an inherit route even when the catalog is empty', () => {
    const empty = parseModelCatalog({ source: 'empty', entries: [] });
    expect(resolveRoute(config(), empty, {}).ok).toBe(true);

    const exact = resolveRoute(config({ tiers: { medium: 'gpt-6.2-sol' } }), empty, {});
    expect(exact.ok).toBe(false);
    if (exact.ok) return;
    expect(exact.blockers[0]).toMatchObject({ code: 'empty-catalog', reference: 'gpt-6.2-sol' });
  });

  it('rejects a duplicate-id catalog even if a caller bypasses schema parsing', () => {
    const duplicate = {
      source: 'bad',
      entries: [entry('gpt-6.2-sol', ['low'], 'low'), entry('gpt-6.2-sol', ['low'], 'low')],
    };

    const result = resolveRoute(config({ tiers: { medium: 'gpt-6.2-sol' } }), duplicate, {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.blockers).toHaveLength(1);
    expect(result.blockers[0]).toMatchObject({
      code: 'invalid-catalog',
      reference: 'gpt-6.2-sol',
    });
    expect(typeof result.blockers[0]?.message).toBe('string');
  });

  it('rejects an unknown tier or malformed role at the runtime boundary', () => {
    const unknownTier = resolveRoute(config(), CATALOG, { tier: 'ultra' as ModelTier });
    expect(unknownTier.ok).toBe(false);
    if (!unknownTier.ok) expect(unknownTier.blockers[0]?.code).toBe('invalid-request');

    const badRole = resolveRoute(config(), CATALOG, { role: 'Executor Role' });
    expect(badRole.ok).toBe(false);
    if (!badRole.ok) expect(badRole.blockers[0]?.code).toBe('invalid-request');
  });

  it('ignores a role that has no configured override and uses the tier', () => {
    const result = resolveRoute(config({ tiers: { medium: 'gpt-6.2-sol' } }), CATALOG, {
      role: 'researcher',
    });
    expect(result.ok && result.route).toMatchObject({
      modelId: 'gpt-6.2-sol',
      requestedBy: 'tier',
    });
  });
});

describe('routing schemas', () => {
  it('rejects duplicate catalog ids and invalid reasoning defaults', () => {
    expect(() =>
      parseModelCatalog({
        source: 'duplicate',
        entries: [entry('auto', ['low'], 'low'), entry('auto', ['low'], 'low')],
      }),
    ).toThrow();

    expect(() =>
      parseModelCatalog({
        source: 'bad-default',
        entries: [{ id: 'model-a', reasoning: { supported: ['low'], default: 'high' } }],
      }),
    ).toThrow();

    expect(() =>
      parseModelCatalog({
        source: 'empty-supported',
        entries: [{ id: 'model-a', reasoning: { supported: [], default: 'low' } }],
      }),
    ).toThrow();
  });

  it('rejects unknown catalog properties and malformed ids', () => {
    expect(() =>
      modelCatalogSchema.parse({
        source: 'bad',
        entries: [{ id: 'model with spaces', reasoning: null }],
      }),
    ).toThrow();

    expect(() =>
      modelCatalogSchema.parse({
        source: 'bad',
        entries: [{ id: 'model-a', reasoning: null, secret: 'must not be accepted' }],
      }),
    ).toThrow();
  });

  it('rejects unknown request fields', () => {
    expect(() => routingRequestSchema.parse({ tier: 'light', secret: true })).toThrow();
  });
});

describe('redactRoutingConfig', () => {
  it('emits only routing settings and never state paths or unrelated sections', () => {
    const redacted = redactRoutingConfig(
      config({
        stateRoot: 'C:/secret-state',
        tiers: { medium: 'gpt-6.2-sol' },
        roles: { executor: 'claude-opus-5-5' },
        allowFallback: true,
      }),
      CATALOG,
    );

    expect(redacted).toEqual({
      schemaVersion: 1,
      backend: 'auto',
      autonomy: 'inherit',
      tiers: { light: 'inherit', medium: 'gpt-6.2-sol', heavy: 'inherit' },
      roles: {
        'code-reviewer': 'inherit',
        executor: 'claude-opus-5-5',
        'team-executor': 'inherit',
      },
      allowFallback: true,
      catalogSource: 'fixture-catalog',
      catalogSize: 5,
    });
    expect(redacted).not.toHaveProperty('stateRoot');
    expect(redacted).not.toHaveProperty('logging');
    expect(redacted).not.toHaveProperty('git');
    expect(JSON.stringify(redacted)).not.toContain('secret');
    expect(Object.keys(redacted.roles)).toEqual(['code-reviewer', 'executor', 'team-executor']);
  });
});
