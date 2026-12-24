import type { Autonomy, ExecutionBackend, ModelReference, OmdConfig } from '../domain/index.js';

import type { ModelCatalog, ModelTier } from './catalog.js';

/**
 * Routing-only view of settings. Paths, logging policy, git flags and feature switches are
 * deliberately absent: routing diagnostics must not echo state locations or unrelated config.
 */
export interface RedactedRoutingConfig {
  readonly schemaVersion: 1;
  readonly backend: ExecutionBackend;
  readonly autonomy: Autonomy;
  readonly tiers: Readonly<Record<ModelTier, ModelReference>>;
  readonly roles: Readonly<Record<string, ModelReference>>;
  readonly allowFallback: boolean;
  readonly catalogSource: string;
  readonly catalogSize: number;
}

export const redactRoutingConfig = (
  config: OmdConfig,
  catalog: ModelCatalog,
): RedactedRoutingConfig => {
  const roles: Record<string, ModelReference> = {};
  for (const key of Object.keys(config.models.roles).sort()) {
    const reference = config.models.roles[key];
    if (reference !== undefined) roles[key] = reference;
  }
  const tiers: Record<ModelTier, ModelReference> = {
    light: config.models.tiers.light,
    medium: config.models.tiers.medium,
    heavy: config.models.tiers.heavy,
  };
  return {
    schemaVersion: config.schemaVersion,
    backend: config.execution.backend,
    autonomy: config.execution.autonomy,
    tiers,
    roles,
    allowFallback: config.models.allowFallback,
    catalogSource: catalog.source,
    catalogSize: catalog.entries.length,
  };
};

export const redactedRouteConfig = redactRoutingConfig;
