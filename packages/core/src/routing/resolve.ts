import { z } from 'zod';

import {
  configRoleKeySchema,
  effortSchema,
  modelReferenceSchema,
  type Effort,
  type ModelReference,
  type OmdConfig,
} from '../domain/index.js';

import {
  findModel,
  hostDefaultEffort,
  modelTierSchema,
  supportsEffort,
  type HostEffort,
  type ModelCatalog,
  type ModelCatalogEntry,
  type ModelTier,
} from './catalog.js';

export const routingRequestSchema = z.strictObject({
  tier: modelTierSchema.optional(),
  role: configRoleKeySchema.optional(),
  requestedModel: modelReferenceSchema.optional(),
  effort: effortSchema.optional(),
});

export type CandidateSource = 'explicit' | 'role' | 'tier';

export interface RoutingRequest {
  readonly tier?: ModelTier;
  readonly role?: string;
  /** An exact model id or `inherit`; overrides role and tier configuration. */
  readonly requestedModel?: ModelReference;
  readonly effort?: Effort;
}

export type RoutingBlockerCode =
  | 'invalid-request'
  | 'invalid-catalog'
  | 'empty-catalog'
  | 'unknown-model'
  | 'effort-unsupported'
  | 'no-candidate';

export interface RoutingBlocker {
  readonly code: RoutingBlockerCode;
  readonly message: string;
  readonly reference?: string;
}

export interface ResolvedRoute {
  readonly kind: 'inherit' | 'model';
  readonly requestedBy: CandidateSource;
  readonly resolvedTier: ModelTier;
  readonly modelId: string | null;
  readonly displayName: string | null;
  /** Effort to pass to the engine; `null` means leave the host default untouched. */
  readonly effort: Effort | null;
  readonly effortSource: 'explicit' | 'host-default' | 'not-applicable';
  readonly hostDefaultEffort: HostEffort | null;
  readonly fallbackFrom: readonly string[];
  readonly fallbackUsed: boolean;
  readonly catalogSource: string | null;
}

export type RoutingResult =
  | { readonly ok: true; readonly route: ResolvedRoute }
  | { readonly ok: false; readonly blockers: readonly RoutingBlocker[] };

interface Candidate {
  readonly source: CandidateSource;
  readonly reference: ModelReference;
}

const fail = (blockers: readonly RoutingBlocker[]): RoutingResult => ({ ok: false, blockers });

const inheritRoute = (
  source: CandidateSource,
  tier: ModelTier,
  fallbackFrom: readonly string[],
): ResolvedRoute => ({
  kind: 'inherit',
  requestedBy: source,
  resolvedTier: tier,
  modelId: null,
  displayName: null,
  effort: null,
  effortSource: 'not-applicable',
  hostDefaultEffort: null,
  fallbackFrom,
  fallbackUsed: fallbackFrom.length > 0,
  catalogSource: null,
});

const modelRoute = (
  entry: ModelCatalogEntry,
  catalog: ModelCatalog,
  source: CandidateSource,
  tier: ModelTier,
  effort: Effort | undefined,
  fallbackFrom: readonly string[],
): ResolvedRoute => ({
  kind: 'model',
  requestedBy: source,
  resolvedTier: tier,
  modelId: entry.id,
  displayName: entry.displayName ?? entry.id,
  effort: effort ?? null,
  effortSource: effort === undefined ? 'host-default' : 'explicit',
  hostDefaultEffort: hostDefaultEffort(entry),
  fallbackFrom,
  fallbackUsed: fallbackFrom.length > 0,
  catalogSource: catalog.source,
});

const duplicateModelIds = (catalog: ModelCatalog): readonly string[] => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const entry of catalog.entries) {
    if (seen.has(entry.id)) duplicates.add(entry.id);
    seen.add(entry.id);
  }
  return [...duplicates];
};

const candidatesFor = (
  config: OmdConfig,
  request: RoutingRequest,
  tier: ModelTier,
): Candidate[] => {
  const candidates: Candidate[] = [];
  if (request.requestedModel !== undefined) {
    candidates.push({ source: 'explicit', reference: request.requestedModel });
  }
  if (request.role !== undefined) {
    const roleReference = config.models.roles[request.role];
    if (roleReference !== undefined) candidates.push({ source: 'role', reference: roleReference });
  }
  candidates.push({ source: 'tier', reference: config.models.tiers[tier] });
  return candidates.filter(
    (candidate, index) =>
      candidates.findIndex((other) => other.reference === candidate.reference) === index,
  );
};

/**
 * Resolves a model reference to either native `inherit` or one exact catalog entry. An exact
 * reference is never treated as available because it appears in settings: the catalog must
 * contain it and, when an effort is requested, list that effort as supported.
 *
 * When `allowFallback` is false the first unavailable exact reference is terminal. When true,
 * resolution continues down the explicit -> role -> tier chain and records every skipped
 * reference; reaching `inherit` is a valid fallback because the host owns selection.
 */
export const resolveRoute = (
  config: OmdConfig,
  catalog: ModelCatalog,
  requestInput: RoutingRequest,
): RoutingResult => {
  const parsed = routingRequestSchema.safeParse(requestInput);
  if (!parsed.success) {
    return fail(
      parsed.error.issues.map((issue) => ({
        code: 'invalid-request',
        message: `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`,
      })),
    );
  }
  const request: RoutingRequest = {
    ...(parsed.data.tier === undefined ? {} : { tier: parsed.data.tier }),
    ...(parsed.data.role === undefined ? {} : { role: parsed.data.role }),
    ...(parsed.data.requestedModel === undefined
      ? {}
      : { requestedModel: parsed.data.requestedModel }),
    ...(parsed.data.effort === undefined ? {} : { effort: parsed.data.effort }),
  };
  const tier = request.tier ?? 'medium';

  const duplicates = duplicateModelIds(catalog);
  if (duplicates.length > 0) {
    return fail(
      duplicates.map((id) => ({
        code: 'invalid-catalog',
        message: 'model catalog contains a duplicate id',
        reference: id,
      })),
    );
  }

  const fallbackFrom: string[] = [];
  const blockers: RoutingBlocker[] = [];
  const candidates = candidatesFor(config, request, tier);

  for (const candidate of candidates) {
    if (candidate.reference === 'inherit')
      return { ok: true, route: inheritRoute(candidate.source, tier, fallbackFrom) };

    if (catalog.entries.length === 0) {
      blockers.push({
        code: 'empty-catalog',
        message: 'the model catalog is empty; an exact model reference cannot be validated',
        reference: candidate.reference,
      });
    } else {
      const entry = findModel(catalog, candidate.reference);
      if (entry === undefined) {
        blockers.push({
          code: 'unknown-model',
          message: 'the referenced model is not in the native catalog',
          reference: candidate.reference,
        });
      } else if (request.effort !== undefined && !supportsEffort(entry, request.effort)) {
        blockers.push({
          code: 'effort-unsupported',
          message: `model does not support the requested "${request.effort}" effort`,
          reference: candidate.reference,
        });
      } else {
        return {
          ok: true,
          route: modelRoute(entry, catalog, candidate.source, tier, request.effort, fallbackFrom),
        };
      }
    }

    if (!config.models.allowFallback) return fail(blockers);
    fallbackFrom.push(candidate.reference);
  }

  blockers.push({
    code: 'no-candidate',
    message: 'no configured model reference could be resolved against the native catalog',
  });
  return fail(blockers);
};
