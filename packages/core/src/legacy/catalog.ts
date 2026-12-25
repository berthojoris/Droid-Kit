import { z } from 'zod';

export const legacySurfaceEntrySchema = z.strictObject({
  legacyName: z.string().min(1),
  kind: z.enum(['skill', 'command', 'role', 'flag']),
  status: z.enum(['deprecated', 'merged', 'retired']),
  replacement: z.string().min(1),
  autoExecute: z.literal(false),
  guidance: z.string().min(1),
});
export type LegacySurfaceEntry = z.infer<typeof legacySurfaceEntrySchema>;

/**
 * Canonical migration map for deprecated, merged and retired OMX 0.28.5 surfaces.
 * None of these entries auto-execute legacy behavior.
 */
export const LEGACY_SURFACE_CATALOG: readonly LegacySurfaceEntry[] = [
  {
    legacyName: 'ralph',
    kind: 'skill',
    status: 'deprecated',
    replacement: '/dk-ultragoal',
    autoExecute: false,
    guidance: 'Use /dk-ultragoal for durable evidence-bound goal loops.',
  },
  {
    legacyName: 'ultrawork',
    kind: 'skill',
    status: 'deprecated',
    replacement: '/dk-team',
    autoExecute: false,
    guidance: 'Use /dk-team for bounded parallel execution with isolated worktrees.',
  },
  {
    legacyName: 'pipeline',
    kind: 'skill',
    status: 'deprecated',
    replacement: '/dk-autopilot',
    autoExecute: false,
    guidance: 'Use /dk-autopilot for staged interview -> plan -> execute -> QA orchestration.',
  },
  {
    legacyName: 'autoresearch-goal',
    kind: 'skill',
    status: 'deprecated',
    replacement: '/dk-autoresearch',
    autoExecute: false,
    guidance: 'Use /dk-autoresearch with an explicit script or independent architect validator.',
  },
  {
    legacyName: 'configure-discord',
    kind: 'skill',
    status: 'merged',
    replacement: '/dk-configure-notifications',
    autoExecute: false,
    guidance: 'Use /dk-configure-notifications with channel=discord and secretEnvRef.',
  },
  {
    legacyName: 'configure-telegram',
    kind: 'skill',
    status: 'merged',
    replacement: '/dk-configure-notifications',
    autoExecute: false,
    guidance: 'Use /dk-configure-notifications with channel=telegram and secretEnvRef.',
  },
  {
    legacyName: 'configure-slack',
    kind: 'skill',
    status: 'merged',
    replacement: '/dk-configure-notifications',
    autoExecute: false,
    guidance: 'Use /dk-configure-notifications with channel=slack and secretEnvRef.',
  },
  {
    legacyName: 'configure-openclaw',
    kind: 'skill',
    status: 'merged',
    replacement: '/dk-configure-notifications',
    autoExecute: false,
    guidance: 'Use /dk-configure-notifications with channel=openclaw and explicit opt-in.',
  },
  {
    legacyName: 'omx-explore',
    kind: 'command',
    status: 'retired',
    replacement: 'dk-explore',
    autoExecute: false,
    guidance: 'The standalone explore CLI command is retired; use the native dk-explore read-only droid.',
  },
  {
    legacyName: 'visual-verdict',
    kind: 'skill',
    status: 'retired',
    replacement: '/dk-visual-ralph',
    autoExecute: false,
    guidance: 'Use /dk-visual-ralph with an approved reference and semantic/accessibility checks.',
  },
  {
    legacyName: 'web-clone',
    kind: 'skill',
    status: 'retired',
    replacement: '/dk-visual-ralph',
    autoExecute: false,
    guidance: 'Automatic cloning is retired; supply an authorized reference to /dk-visual-ralph.',
  },
  {
    legacyName: 'ralph-init',
    kind: 'skill',
    status: 'deprecated',
    replacement: '/dk-ultragoal',
    autoExecute: false,
    guidance: 'Initialize goals through /dk-ultragoal and an approved plan card.',
  },
  {
    legacyName: 'prometheus-strict',
    kind: 'skill',
    status: 'deprecated',
    replacement: '/dk-ralplan',
    autoExecute: false,
    guidance: 'Use /dk-plan or /dk-ralplan for strict reviewed planning.',
  },
  {
    legacyName: 'missions',
    kind: 'command',
    status: 'deprecated',
    replacement: 'dk mission',
    autoExecute: false,
    guidance: 'Factory Missions are deprecated; DroidKit ships its local locked omd mission batch runner.',
  },
  {
    legacyName: 'tdd',
    kind: 'skill',
    status: 'merged',
    replacement: '/dk-ultraqa',
    autoExecute: false,
    guidance: 'Use /dk-ultraqa with --tests for bounded validator-backed verification cycles.',
  },
  {
    legacyName: 'build-fix',
    kind: 'skill',
    status: 'merged',
    replacement: '/dk-ultraqa',
    autoExecute: false,
    guidance: 'Use /dk-ultraqa with --build for bounded build-repair loops.',
  },
  {
    legacyName: 'security-review',
    kind: 'skill',
    status: 'merged',
    replacement: '/dk-code-review',
    autoExecute: false,
    guidance: 'Use /dk-code-review for independent code and architecture review lanes.',
  },
];

export const lookupLegacySurface = (name: string): LegacySurfaceEntry | undefined => {
  const normalized = name.trim().toLowerCase().replace(/^\//, '');
  return LEGACY_SURFACE_CATALOG.find((entry) => entry.legacyName.toLowerCase() === normalized);
};
