import { z } from 'zod';

export const gitActionKindSchema = z.enum([
  'status',
  'diff',
  'log',
  'commit',
  'branch-create',
  'rebase',
  'amend',
  'reset-hard',
  'force-push',
  'push',
]);
export type GitActionKind = z.infer<typeof gitActionKindSchema>;

export const gitActionRequestSchema = z.strictObject({
  action: gitActionKindSchema,
  files: z.array(z.string().min(1).max(260)).max(200).default([]),
  unownedDirtyFiles: z.array(z.string().min(1).max(260)).max(500).default([]),
  branch: z.string().min(1).max(200).optional(),
  commitMessage: z.string().min(1).max(500).optional(),
  protectedBranches: z.array(z.string().min(1).max(200)).default(['main', 'master']),
  explicitApproval: z.boolean().default(false),
  approvedBy: z.string().min(1).max(128).optional(),
});
export type GitActionRequest = z.infer<typeof gitActionRequestSchema>;

export const gitActionDecisionSchema = z.strictObject({
  allowed: z.boolean(),
  mode: z.enum(['read-only', 'local-write', 'remote-or-rewrite']),
  requiresApproval: z.boolean(),
  reasons: z.array(z.string().min(1).max(500)),
  safeNextAction: z.string().max(300).optional(),
});
export type GitActionDecision = z.infer<typeof gitActionDecisionSchema>;

const READ_ONLY_ACTIONS = new Set<GitActionKind>(['status', 'diff', 'log']);
const REWRITE_OR_REMOTE_ACTIONS = new Set<GitActionKind>([
  'rebase',
  'amend',
  'reset-hard',
  'force-push',
  'push',
]);

/**
 * Evaluates whether a Git operation may proceed without violating dirty-tree preservation,
 * scoped-commit ownership or explicit approval gates for history rewrites and remote pushes.
 */
export const evaluateGitAction = (rawRequest: GitActionRequest): GitActionDecision => {
  const request = gitActionRequestSchema.parse(rawRequest);
  const reasons: string[] = [];

  if (READ_ONLY_ACTIONS.has(request.action)) {
    return gitActionDecisionSchema.parse({
      allowed: true,
      mode: 'read-only',
      requiresApproval: false,
      reasons: ['read-only inspection does not mutate repository state'],
    });
  }

  if (REWRITE_OR_REMOTE_ACTIONS.has(request.action)) {
    if (request.branch !== undefined && request.protectedBranches.includes(request.branch)) {
      if (request.action === 'force-push' || request.action === 'reset-hard') {
        return gitActionDecisionSchema.parse({
          allowed: false,
          mode: 'remote-or-rewrite',
          requiresApproval: true,
          reasons: [`${request.action} on protected branch ${request.branch} is refused`],
          safeNextAction: 'use a scoped feature branch instead of rewriting protected history',
        });
      }
    }
    if (!request.explicitApproval || request.approvedBy === undefined) {
      return gitActionDecisionSchema.parse({
        allowed: false,
        mode: 'remote-or-rewrite',
        requiresApproval: true,
        reasons: [`${request.action} requires explicit user approval with approver identity`],
        safeNextAction: 'request explicit approval before rewriting history or publishing remotely',
      });
    }
    return gitActionDecisionSchema.parse({
      allowed: true,
      mode: 'remote-or-rewrite',
      requiresApproval: true,
      reasons: [`${request.action} explicitly approved by ${request.approvedBy}`],
    });
  }

  if (request.action === 'commit') {
    if (request.files.length === 0) {
      reasons.push('scoped commit requires an explicit list of owned files');
    }
    if (request.commitMessage === undefined || request.commitMessage.trim().length === 0) {
      reasons.push('commit message is required');
    }
    const overlap = request.files.filter((file) => request.unownedDirtyFiles.includes(file));
    if (overlap.length > 0) {
      reasons.push(`commit includes unowned dirty files: ${overlap.join(', ')}`);
    }
    if (reasons.length > 0) {
      return gitActionDecisionSchema.parse({
        allowed: false,
        mode: 'local-write',
        requiresApproval: false,
        reasons,
        safeNextAction: 'stage only owned files and preserve unowned dirty changes',
      });
    }
    return gitActionDecisionSchema.parse({
      allowed: true,
      mode: 'local-write',
      requiresApproval: false,
      reasons: ['scoped local commit touches only declared owned files'],
    });
  }

  // branch-create
  if (request.branch === undefined || request.branch.trim().length === 0) {
    return gitActionDecisionSchema.parse({
      allowed: false,
      mode: 'local-write',
      requiresApproval: false,
      reasons: ['branch name is required'],
    });
  }
  return gitActionDecisionSchema.parse({
    allowed: true,
    mode: 'local-write',
    requiresApproval: false,
    reasons: [`local branch creation allowed for ${request.branch}`],
  });
};

export const gitMasterSkillMarkdown = (): string => `---
name: dk-git-master
description: Provide read-only Git advice, scoped local commits and explicit approval gating for history rewrites or remote pushes.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Execute
---

# DroidKit Git Master

Preserve unowned dirty work at all times. Never run automatic stash, reset, clean, rebase, amend
or push without explicit user authorization.

- Read-only advice (\`status\`, \`diff\`, \`log\`) runs safely without mutation.
- Local commits must list exact owned files and exclude unowned dirty files.
- History rewrites and remote pushes always require explicit user approval.

Task: $ARGUMENTS
`;

export const GIT_MASTER_COMMAND_MARKDOWN = `---
description: Safe Git advice, scoped local commits and gated push/rewrite checks
---

Load the \`dk-git-master\` skill for: $ARGUMENTS
`;
