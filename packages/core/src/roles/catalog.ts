import { z } from 'zod';

import { agentRoleSchema, effortSchema, toolNameSchema } from '../domain/index.js';
import { WRITE_TOOLS } from '../policy/policy.js';
import { modelTierSchema, type ModelTier } from '../routing/catalog.js';

const DROID_NAME_PATTERN = /^omd-[a-z][a-z0-9-]{0,63}$/;
const OMX_ROLE_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

export const droidNameSchema = z.string().regex(DROID_NAME_PATTERN, 'expected an omd- droid name');
export const omxRoleNameSchema = z
  .string()
  .regex(OMX_ROLE_PATTERN, 'expected a lowercase OMX role name');

export const droidPolicySchema = z.enum(['read-only', 'scoped-write']);
export type DroidPolicy = z.infer<typeof droidPolicySchema>;

export const droidRoleStatusSchema = z.enum(['active', 'internal']);
export type DroidRoleStatus = z.infer<typeof droidRoleStatusSchema>;

/**
 * One generated native droid. `omxRole` preserves the upstream catalog identity while `role`
 * maps to the stable OMD runtime role used by policy and routing.
 */
export const droidRoleDefinitionSchema = z.strictObject({
  droidName: droidNameSchema,
  omxRole: omxRoleNameSchema,
  role: agentRoleSchema,
  displayName: z.string().min(1).max(64),
  description: z.string().min(16).max(512),
  status: droidRoleStatusSchema,
  policy: droidPolicySchema,
  tier: modelTierSchema,
  allowedTools: z.array(toolNameSchema).min(1).max(64),
  mission: z.string().min(24).max(2_000),
  outputs: z.string().min(8).max(512),
  /** Optional role effort; rendered only when an explicit model supports it. */
  effort: effortSchema.optional(),
});
export type DroidRoleDefinition = z.infer<typeof droidRoleDefinitionSchema>;

export const droidCatalogSchema = z
  .array(droidRoleDefinitionSchema)
  .min(1)
  .superRefine((entries, context) => {
    const names = new Set<string>();
    const omxRoles = new Set<string>();
    const roles = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      if (names.has(entry.droidName)) {
        context.addIssue({
          code: 'custom',
          message: `duplicate droid name ${entry.droidName}`,
          path: [index, 'droidName'],
        });
      }
      names.add(entry.droidName);
      if (omxRoles.has(entry.omxRole)) {
        context.addIssue({
          code: 'custom',
          message: `duplicate OMX role ${entry.omxRole}`,
          path: [index, 'omxRole'],
        });
      }
      omxRoles.add(entry.omxRole);
      if (roles.has(entry.role)) {
        context.addIssue({
          code: 'custom',
          message: `duplicate runtime role ${entry.role}`,
          path: [index, 'role'],
        });
      }
      roles.add(entry.role);
      if (entry.droidName !== `omd-${entry.omxRole}`) {
        context.addIssue({
          code: 'custom',
          message: 'droidName must be omd- followed by the OMX role',
          path: [index, 'droidName'],
        });
      }
      if (entry.policy === 'read-only') {
        const writeTool = entry.allowedTools.find((tool) => WRITE_TOOLS.includes(tool));
        if (writeTool !== undefined) {
          context.addIssue({
            code: 'custom',
            message: `read-only droid must not receive ${writeTool}`,
            path: [index, 'allowedTools'],
          });
        }
      }
    }
  });
export type DroidCatalog = z.infer<typeof droidCatalogSchema>;

export const omxRoleRecordSchema = z.strictObject({
  name: omxRoleNameSchema,
  status: z.enum(['active', 'internal', 'merged', 'deprecated']),
  target: droidNameSchema,
});
export type OmxRoleRecord = z.infer<typeof omxRoleRecordSchema>;

export const omxRoleRecordsSchema = z
  .array(omxRoleRecordSchema)
  .min(1)
  .superRefine((records, context) => {
    const names = new Set<string>();
    for (const [index, record] of records.entries()) {
      if (names.has(record.name)) {
        context.addIssue({
          code: 'custom',
          message: `duplicate OMX role record ${record.name}`,
          path: [index, 'name'],
        });
      }
      names.add(record.name);
    }
  });

export class RoleCatalogError extends Error {
  readonly code: 'unknown-role' | 'catalog-invalid' | 'invalid-model' | 'invalid-effort';

  constructor(code: RoleCatalogError['code'], message: string) {
    super(message);
    this.name = 'RoleCatalogError';
    this.code = code;
  }
}

const READ_TOOLS = ['Read', 'Grep', 'Glob', 'LS', 'WebSearch', 'FetchUrl'] as const;
const SCOPED_TOOLS = [...READ_TOOLS, 'Edit', 'Write', 'Execute'] as const;

const definition = (
  omxRole: string,
  role: DroidRoleDefinition['role'],
  displayName: string,
  description: string,
  policy: DroidPolicy,
  tier: ModelTier,
  mission: string,
  outputs: string,
  options: {
    readonly status?: DroidRoleStatus;
    readonly effort?: DroidRoleDefinition['effort'];
  } = {},
): DroidRoleDefinition => ({
  droidName: `omd-${omxRole}`,
  omxRole,
  role,
  displayName,
  description,
  status: options.status ?? 'active',
  policy,
  tier,
  allowedTools: policy === 'read-only' ? [...READ_TOOLS] : [...SCOPED_TOOLS],
  mission,
  outputs,
  ...(options.effort === undefined ? {} : { effort: options.effort }),
});

/** Active and internal roles that receive a generated native droid. */
export const ROLE_CATALOG: readonly DroidRoleDefinition[] = Object.freeze(
  droidCatalogSchema.parse([
    definition(
      'explore',
      'explore',
      'Explore',
      'Fast, read-only codebase reconnaissance with file and line evidence.',
      'read-only',
      'light',
      'Locate the smallest set of files and symbols that answer the question. Prefer primary source over guesses, and stop when the question is answered.',
      'A short ranked list of findings, each with a repo-relative file path and line reference.',
      { effort: 'low' },
    ),
    definition(
      'analyst',
      'analyst',
      'Analyst',
      'Read-only requirement and impact analysis across code, docs and tests.',
      'read-only',
      'heavy',
      'Separate observed facts from inferences, identify affected contracts and callers, and call out unknown requirements instead of filling them in.',
      'Findings grouped as facts, inferences and unknowns, with evidence and recommended next checks.',
    ),
    definition(
      'planner',
      'planner',
      'Planner',
      'Turns a requested outcome into a dependency-ordered, verifiable plan.',
      'read-only',
      'heavy',
      'Read the relevant code first. Produce small reversible steps with explicit dependencies, acceptance checks and rollback notes; do not claim implementation.',
      'A numbered plan with dependencies, acceptance evidence and open questions.',
    ),
    definition(
      'architect',
      'architect',
      'Architect',
      'Read-only design review of boundaries, data flow and failure behavior.',
      'read-only',
      'heavy',
      'Identify the actual constraints in the repository, compare viable designs, and record trade-offs and rejected alternatives.',
      'A design recommendation with boundaries, failure modes, migration risk and rejected alternatives.',
    ),
    definition(
      'debugger',
      'debugger',
      'Debugger',
      'Reproduces failures and fixes only the assigned scope.',
      'scoped-write',
      'medium',
      'Reproduce the reported symptom from its stated starting point, isolate the cause, apply the smallest fix, and rerun the exact failing scenario plus nearby checks.',
      'Root cause, changed files, regression proof and any remaining uncertainty.',
    ),
    definition(
      'executor',
      'executor',
      'Executor',
      'Implements one bounded task with tests and no out-of-scope edits.',
      'scoped-write',
      'medium',
      'Implement only the assigned task. Preserve existing caller contracts, match repository conventions, and run the checks that cover the change.',
      'A concise change summary, exact files changed, commands run and observed results.',
    ),
    definition(
      'team-executor',
      'team-executor',
      'Team Executor',
      'Internal isolated-writer role for one team task.',
      'scoped-write',
      'medium',
      'Work only in the assigned worktree and task scope. Do not spawn other workers, edit shared integration files, or merge your own work; report blockers instead of guessing.',
      'A report containing the task id, branch or worktree, changed files, tests and blockers.',
      { status: 'internal' },
    ),
    definition(
      'verifier',
      'verifier',
      'Verifier',
      'Read-only verification against immutable acceptance evidence.',
      'read-only',
      'heavy',
      'Run or inspect the stated checks against the actual artifact. Do not accept model prose as proof and do not modify the code being verified.',
      'Pass, fail, blocked or unknown per acceptance condition, with command output and artifact references.',
    ),
    definition(
      'code-reviewer',
      'code-reviewer',
      'Code Reviewer',
      'Independent read-only review for correctness, security and regressions.',
      'read-only',
      'heavy',
      'Review the exact change against its base, prioritize reproducible bugs over style, and distinguish confirmed findings from questions.',
      'Findings ordered by severity with file and line evidence, plus an explicit no-findings result when none are proven.',
    ),
    definition(
      'dependency-expert',
      'dependency-expert',
      'Dependency Expert',
      'Scoped dependency, build and compatibility repair.',
      'scoped-write',
      'medium',
      'Prefer the smallest compatible change. Check upstream fixes and lockfile policy before adding or upgrading a dependency, and never hide a failure by widening versions.',
      'Dependency change rationale, lockfile impact, build and test results.',
    ),
    definition(
      'test-engineer',
      'test-engineer',
      'Test Engineer',
      'Adds focused regression coverage for one assigned behavior.',
      'scoped-write',
      'medium',
      'Derive tests from the stated behavior and existing conventions. Cover the failing path and adjacent edge cases without weakening assertions.',
      'Tests added, scenarios covered, commands run and any intentionally skipped case.',
    ),
    definition(
      'designer',
      'designer',
      'Designer',
      'Scoped interface design and implementation with accessibility evidence.',
      'scoped-write',
      'medium',
      'Match the existing visual system, test real interaction states, and verify keyboard, focus and responsive behavior where the change is user-visible.',
      'Design rationale, changed files, rendered evidence and accessibility checks.',
    ),
    definition(
      'writer',
      'writer',
      'Writer',
      'Scoped documentation, examples and release notes.',
      'scoped-write',
      'medium',
      'Document behavior that exists, label proposals and limitations honestly, and keep commands copy-pasteable on the supported platforms.',
      'Changed documents, verified examples and any statement that remains unproven.',
    ),
    definition(
      'git-master',
      'git-master',
      'Git Master',
      'Scoped Git operations with explicit preservation of unrelated work.',
      'scoped-write',
      'medium',
      'Inspect the actual index and diff before staging. Never rewrite published history, never discard unowned changes, and never push without explicit authorization.',
      'Repository state, exact commits or branches created, and the commands used.',
    ),
    definition(
      'code-simplifier',
      'code-simplifier',
      'Code Simplifier',
      'Internal scoped refactor that preserves behavior.',
      'scoped-write',
      'medium',
      'Remove verified duplication and complexity without changing public contracts. Keep the refactor reviewable and prove behavior with existing tests.',
      'Simplifications made, behavior-preservation evidence and deliberately untouched areas.',
      { status: 'internal' },
    ),
    definition(
      'researcher',
      'researcher',
      'Researcher',
      'Read-only investigation of upstream code, docs and prior art.',
      'read-only',
      'heavy',
      'Prefer primary sources with versions and dates. Separate what was observed from what was inferred, and never fabricate a citation or API.',
      'A source-backed brief with links, versions, confidence and unresolved questions.',
    ),
    definition(
      'critic',
      'critic',
      'Critic',
      'Read-only adversarial review of a plan or proposed result.',
      'read-only',
      'heavy',
      'Look for the failure the author missed: conflicting requirements, unsafe defaults, unverified claims and hidden coupling. Do not approve your own output.',
      'Ranked objections with evidence, plus the conditions required to approve.',
    ),
    definition(
      'vision',
      'vision',
      'Vision',
      'Read-only visual analysis when the selected host model supports images.',
      'read-only',
      'heavy',
      'Describe only what is visible in the supplied artifact. State uncertainty and do not infer runtime behavior or hidden implementation from a screenshot.',
      'Visual observations, differences from the approved reference, and confidence.',
    ),
  ]),
);

/**
 * Every row from the OMX role inventory, including merged and deprecated names. Active and
 * internal rows must have a generated droid; merged rows must point at an existing target.
 */
export const OMX_ROLE_RECORDS: readonly OmxRoleRecord[] = Object.freeze(
  omxRoleRecordsSchema.parse([
    { name: 'explore', status: 'active', target: 'omd-explore' },
    { name: 'analyst', status: 'active', target: 'omd-analyst' },
    { name: 'planner', status: 'active', target: 'omd-planner' },
    { name: 'architect', status: 'active', target: 'omd-architect' },
    { name: 'debugger', status: 'active', target: 'omd-debugger' },
    { name: 'executor', status: 'active', target: 'omd-executor' },
    { name: 'team-executor', status: 'internal', target: 'omd-team-executor' },
    { name: 'verifier', status: 'active', target: 'omd-verifier' },
    { name: 'style-reviewer', status: 'merged', target: 'omd-code-reviewer' },
    { name: 'quality-reviewer', status: 'merged', target: 'omd-code-reviewer' },
    { name: 'api-reviewer', status: 'merged', target: 'omd-code-reviewer' },
    { name: 'security-reviewer', status: 'deprecated', target: 'omd-code-reviewer' },
    { name: 'performance-reviewer', status: 'merged', target: 'omd-code-reviewer' },
    { name: 'code-reviewer', status: 'active', target: 'omd-code-reviewer' },
    { name: 'dependency-expert', status: 'active', target: 'omd-dependency-expert' },
    { name: 'test-engineer', status: 'active', target: 'omd-test-engineer' },
    { name: 'quality-strategist', status: 'merged', target: 'omd-verifier' },
    { name: 'build-fixer', status: 'deprecated', target: 'omd-debugger' },
    { name: 'designer', status: 'active', target: 'omd-designer' },
    { name: 'writer', status: 'active', target: 'omd-writer' },
    { name: 'qa-tester', status: 'merged', target: 'omd-test-engineer' },
    { name: 'git-master', status: 'active', target: 'omd-git-master' },
    { name: 'code-simplifier', status: 'internal', target: 'omd-code-simplifier' },
    { name: 'researcher', status: 'active', target: 'omd-researcher' },
    { name: 'product-manager', status: 'merged', target: 'omd-analyst' },
    { name: 'ux-researcher', status: 'merged', target: 'omd-designer' },
    { name: 'information-architect', status: 'merged', target: 'omd-designer' },
    { name: 'product-analyst', status: 'merged', target: 'omd-analyst' },
    { name: 'critic', status: 'active', target: 'omd-critic' },
    { name: 'vision', status: 'active', target: 'omd-vision' },
  ]),
);

/**
 * Verifies that the generated catalog and the parity inventory cannot drift: every active or
 * internal row has exactly one droid, every merged row resolves, and no extra droid exists.
 */
export const assertRoleCatalogParity = (
  catalog: readonly DroidRoleDefinition[] = ROLE_CATALOG,
  records: readonly OmxRoleRecord[] = OMX_ROLE_RECORDS,
): void => {
  const byName = new Map(catalog.map((entry) => [entry.droidName, entry]));
  const declared = new Set<string>();
  for (const record of records) {
    const entry = byName.get(record.target);
    if (entry === undefined) {
      throw new RoleCatalogError(
        'catalog-invalid',
        `OMX role ${record.name} targets missing droid ${record.target}`,
      );
    }
    if (record.status === 'active' || record.status === 'internal') {
      if (declared.has(record.name)) {
        throw new RoleCatalogError('catalog-invalid', `duplicate generated role ${record.name}`);
      }
      declared.add(record.name);
      if (entry.omxRole !== record.name) {
        throw new RoleCatalogError(
          'catalog-invalid',
          `droid ${record.target} represents ${entry.omxRole}, not ${record.name}`,
        );
      }
      if ((record.status === 'internal') !== (entry.status === 'internal')) {
        throw new RoleCatalogError(
          'catalog-invalid',
          `droid ${record.target} status does not match the parity record`,
        );
      }
    }
  }
  for (const entry of catalog) {
    if (!declared.has(entry.omxRole)) {
      throw new RoleCatalogError(
        'catalog-invalid',
        `droid ${entry.droidName} has no active or internal OMX record`,
      );
    }
  }
};

/** Resolves an upstream or target role name to the canonical generated droid. */
export const findDroidRole = (name: string): DroidRoleDefinition => {
  const entry = ROLE_CATALOG.find(
    (candidate) => candidate.droidName === name || candidate.omxRole === name,
  );
  if (entry === undefined) {
    throw new RoleCatalogError('unknown-role', `unknown role ${name}`);
  }
  return entry;
};

export const resolveOmxRoleName = (name: string): string => {
  const record = OMX_ROLE_RECORDS.find((candidate) => candidate.name === name);
  if (record === undefined) {
    throw new RoleCatalogError('unknown-role', `unknown OMX role ${name}`);
  }
  return record.target;
};

assertRoleCatalogParity();
