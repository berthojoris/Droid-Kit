import { z } from 'zod';

import { utcTimestampSchema } from '../domain/primitives.js';

export const hudPresetSchema = z.enum(['minimal', 'focused', 'full']);
export type HudPreset = z.infer<typeof hudPresetSchema>;

export const hudStateSchema = z.strictObject({
  runId: z.string().min(1).max(128).optional(),
  status: z.enum(['idle', 'active', 'blocked', 'failed', 'completed', 'cancelled', 'unknown']),
  phase: z.string().min(1).max(64).optional(),
  activeWorkers: z.number().int().min(0).default(0),
  pendingTasks: z.number().int().min(0).default(0),
  completedTasks: z.number().int().min(0).default(0),
  elapsedSeconds: z.number().min(0).default(0),
  freshness: z.enum(['fresh', 'stale', 'unknown']),
  observedAt: utcTimestampSchema,
  blocker: z.string().max(300).optional(),
  costCoverage: z.enum(['complete', 'partial', 'unknown']).default('unknown'),
});
export type HudState = z.infer<typeof hudStateSchema>;

/**
 * Pure read-only HUD renderer. Monochrome plain text, readable at 80 columns, with no ANSI escape
 * sequences or mutation capability.
 */
export const renderHud = (rawState: HudState, preset: HudPreset = 'focused'): string => {
  const state = hudStateSchema.parse(rawState);
  const mode = hudPresetSchema.parse(preset);

  if (mode === 'minimal') {
    const id = state.runId ?? 'none';
    return `dk status=${state.status} run=${id} workers=${String(state.activeWorkers)} freshness=${state.freshness}\n`;
  }

  const lines = [
    `DroidKit HUD (${mode})`,
    `status: ${state.status}  freshness: ${state.freshness}`,
    `run: ${state.runId ?? 'none'}  phase: ${state.phase ?? 'none'}`,
    `tasks: ${String(state.completedTasks)} done, ${String(state.pendingTasks)} pending  workers: ${String(state.activeWorkers)}`,
  ];

  if (mode === 'full') {
    lines.push(
      `elapsed: ${String(Math.floor(state.elapsedSeconds))}s  cost-coverage: ${state.costCoverage}`,
    );
    lines.push(`observed: ${state.observedAt}`);
  }

  if (state.blocker !== undefined && state.blocker.length > 0) {
    lines.push(`blocker: ${state.blocker}`);
  }

  return `${lines.join('\n')}\n`;
};

export const hudSkillMarkdown = (): string => `---
name: dk-hud
description: Display a read-only status summary of the current DroidKit run, phase, workers, freshness and blockers.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit HUD

The HUD is strictly read-only and never mutates locks, tasks or source files.
Presets: \`minimal\`, \`focused\`, \`full\`.
Run \`node "\${DROID_PLUGIN_ROOT}/runtime/dk.mjs" hud --preset <preset>\` and show its output. Without a run it says so;
do not describe a run it does not report.

Arguments: $ARGUMENTS
`;

export const HUD_COMMAND_MARKDOWN = `---
description: Show read-only DroidKit run status HUD
---

Load the \`dk-hud\` skill with preset/options: $ARGUMENTS
`;
