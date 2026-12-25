import {
  NodePlanCardStore,
  PlanningConformanceError,
  authorizePlanExecution,
  renderPlanCard,
  type PlanCard,
} from '@droidkit/core';

export interface CliIo {
  readonly writeOut: (text: string) => void;
  readonly writeErr: (text: string) => void;
}

const HELP = [
  'Usage: omd plan card --project <absolute-path> --plan <plan-id> [options]',
  '',
  'Options:',
  '  --base <branch>       Base branch for the execution policy (default: main)',
  '  --branch <branch>     Execution branch (default: omd/<plan-id>)',
  '  --research <id>       Attach a completed research artifact',
  '  --json                Print the card as JSON',
  '  --require-approved    Exit 3 when the review gate is not approved',
  '  --help                Show this help',
  '',
  'The card is read-only lifecycle evidence, not a host permission.',
  '',
].join('\n');

interface ParsedOptions {
  readonly project: string;
  readonly plan: string;
  readonly base: string;
  readonly branch: string | undefined;
  readonly research: string | undefined;
  readonly json: boolean;
  readonly requireApproved: boolean;
}

const valueFlags = new Set(['--project', '--plan', '--base', '--branch', '--research']);
const booleanFlags = new Set(['--json', '--require-approved', '--help']);

const parseOptions = (
  args: readonly string[],
): ParsedOptions | { readonly help: true } | { readonly error: string } => {
  if (args.includes('--help')) return { help: true };
  const values = new Map<string, string>();
  const seen = new Set<string>();
  let json = false;
  let requireApproved = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === undefined) return { error: 'missing argument' };
    if (seen.has(argument)) return { error: `duplicate flag ${argument}` };
    seen.add(argument);
    if (booleanFlags.has(argument)) {
      if (argument === '--json') json = true;
      if (argument === '--require-approved') requireApproved = true;
      continue;
    }
    if (!valueFlags.has(argument)) return { error: `unknown argument ${argument}` };
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      return { error: `missing value for ${argument}` };
    }
    values.set(argument, value);
    index += 1;
  }
  const project = values.get('--project');
  const plan = values.get('--plan');
  if (project === undefined) return { error: 'missing --project' };
  if (plan === undefined) return { error: 'missing --plan' };
  return {
    project,
    plan,
    base: values.get('--base') ?? 'main',
    branch: values.get('--branch'),
    research: values.get('--research'),
    json,
    requireApproved,
  };
};

const printCard = (card: PlanCard, json: boolean, io: CliIo): void => {
  if (json) {
    io.writeOut(`${JSON.stringify(card, null, 2)}\n`);
  } else {
    io.writeOut(renderPlanCard(card));
  }
};

const exitForError = (error: PlanningConformanceError): number => {
  switch (error.code) {
    case 'invalid-input':
    case 'branch-invalid':
    case 'research-mismatch':
      return 2;
    case 'approval-missing':
      return 3;
    case 'state-invalid':
    case 'io':
      return 1;
  }
};

export const planCardCommand = async (args: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseOptions(args);
  if ('help' in parsed) {
    io.writeOut(HELP);
    return 0;
  }
  if ('error' in parsed) {
    io.writeErr(`dk plan card: ${parsed.error}\n`);
    return 2;
  }
  try {
    const store = new NodePlanCardStore(parsed.project);
    const card = await store.build(parsed.plan, {
      branchPolicy: {
        baseBranch: parsed.base,
        ...(parsed.branch === undefined ? {} : { executionBranch: parsed.branch }),
      },
      ...(parsed.research === undefined ? {} : { researchId: parsed.research }),
    });
    if (parsed.requireApproved) authorizePlanExecution(card);
    printCard(card, parsed.json, io);
    return 0;
  } catch (error) {
    if (error instanceof PlanningConformanceError) {
      io.writeErr(`dk plan card: ${error.message}\n`);
      return exitForError(error);
    }
    io.writeErr('dk plan card: unexpected failure\n');
    return 1;
  }
};
