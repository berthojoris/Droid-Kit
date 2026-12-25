import {
  EXPECTED_HOOK_EVENTS,
  doctorInputSchema,
  doctorReportSchema,
  type DoctorCheck,
  type DoctorCheckId,
  type DoctorCheckStatus,
  type DoctorInput,
  type DoctorReport,
  type DoctorReportStatus,
} from './types.js';

const check = (
  id: DoctorCheckId,
  title: string,
  status: DoctorCheckStatus,
  summary: string,
): DoctorCheck => ({ id, title, status, summary });

const authCheck = (input: DoctorInput): DoctorCheck => {
  if (input.auth.mode === 'skip') {
    return check('auth', 'Live authentication smoke', 'skipped', 'live auth smoke not requested');
  }
  if (input.auth.status === 'pass') {
    return check('auth', 'Live authentication smoke', 'pass', 'authorized live SDK smoke passed');
  }
  if (input.auth.status === 'fail') {
    return check(
      'auth',
      'Live authentication smoke',
      'fail',
      input.auth.message === undefined
        ? 'authorized live SDK smoke failed'
        : `live SDK smoke failed: ${input.auth.message}`,
    );
  }
  return check(
    'auth',
    'Live authentication smoke',
    'warn',
    'live auth smoke was requested but did not run',
  );
};

const modelCheck = (input: DoctorInput): DoctorCheck => {
  if (!input.models.available) {
    return check(
      'models',
      'Model discovery',
      'fail',
      input.models.message === undefined
        ? 'model discovery or validation failed'
        : `model discovery failed: ${input.models.message}`,
    );
  }
  if (
    input.models.requested !== 'inherit' &&
    !input.models.discovered.includes(input.models.requested)
  ) {
    return check(
      'models',
      'Model discovery',
      'fail',
      `requested model ${input.models.requested} is not in the discovered catalog`,
    );
  }
  return check(
    'models',
    'Model discovery',
    'pass',
    `${String(input.models.discovered.length)} models discovered; request resolves`,
  );
};

const pluginCheck = (input: DoctorInput): DoctorCheck => {
  if (!input.plugin.manifestValid) {
    return check('plugin-scope', 'Plugin install', 'fail', 'plugin manifest is invalid');
  }
  if (input.plugin.installedScope === 'none') {
    return check('plugin-scope', 'Plugin install', 'fail', 'DroidKit is not installed');
  }
  if (input.plugin.installedScope !== input.expectedScope) {
    return check(
      'plugin-scope',
      'Plugin install',
      'fail',
      `installed at ${input.plugin.installedScope} scope but ${input.expectedScope} scope was requested`,
    );
  }
  return check(
    'plugin-scope',
    'Plugin install',
    'pass',
    `installed at the requested ${input.expectedScope} scope`,
  );
};

const hooksCheck = (input: DoctorInput): DoctorCheck => {
  if (input.hooks.malformed > 0) {
    return check(
      'hooks',
      'Hook registration',
      'fail',
      `${String(input.hooks.malformed)} malformed hook registrations`,
    );
  }
  if (input.hooks.registered !== EXPECTED_HOOK_EVENTS) {
    return check(
      'hooks',
      'Hook registration',
      'fail',
      `${String(input.hooks.registered)} hooks registered; ${String(EXPECTED_HOOK_EVENTS)} expected`,
    );
  }
  return check(
    'hooks',
    'Hook registration',
    'pass',
    `all ${String(EXPECTED_HOOK_EVENTS)} hook events registered`,
  );
};

const stateCheck = (input: DoctorInput): DoctorCheck => {
  if (input.state === undefined) {
    return check('state', 'State access', 'skipped', 'state write probe not supplied');
  }
  return input.state.writable
    ? check('state', 'State access', 'pass', 'state root is writable')
    : check('state', 'State access', 'fail', 'state root is not writable');
};

const overallStatus = (checks: readonly DoctorCheck[]): DoctorReportStatus => {
  if (checks.some((entry) => entry.status === 'fail')) return 'not-ready';
  if (checks.some((entry) => entry.status === 'warn')) return 'ready-with-warnings';
  return 'ready';
};

/**
 * Evaluates injected probe results without performing I/O. The caller owns CLI, SDK, filesystem
 * and network access, so a doctor run can stay read-only and a missing live credential can be
 * reported without being mistaken for a ready runtime.
 */
export const runDoctor = (rawInput: unknown, now: Date = new Date()): DoctorReport => {
  if (Number.isNaN(now.getTime())) throw new RangeError('doctor clock returned an invalid date');
  const input = doctorInputSchema.parse(rawInput);

  const checks: DoctorCheck[] = [
    input.cli.available
      ? check(
          'cli',
          'Droid CLI',
          'pass',
          input.cli.version === undefined
            ? 'droid is available'
            : `droid ${input.cli.version} is available`,
        )
      : check('cli', 'Droid CLI', 'fail', 'droid executable is unavailable'),
    input.engine.available
      ? check('engine', 'Engine adapter', 'pass', `${input.engine.backend} engine is available`)
      : check('engine', 'Engine adapter', 'fail', `${input.engine.backend} engine is unavailable`),
    authCheck(input),
    modelCheck(input),
    input.worktree.available
      ? check('worktree', 'Git worktree', 'pass', 'worktree isolation is available')
      : check(
          'worktree',
          'Git worktree',
          'fail',
          input.worktree.message === undefined
            ? 'worktree isolation is unavailable'
            : `worktree isolation is unavailable: ${input.worktree.message}`,
        ),
    hooksCheck(input),
    pluginCheck(input),
    input.settings.valid
      ? check('settings', 'Settings', 'pass', 'settings match the DroidKit schema')
      : check('settings', 'Settings', 'fail', 'settings do not match the DroidKit schema'),
    stateCheck(input),
  ];

  const status = overallStatus(checks);
  const authSmoke = input.auth.mode === 'skip' ? 'skipped' : input.auth.status;
  const nonAuthFailures = checks.some(
    (entry) => entry.id !== 'auth' && (entry.status === 'fail' || entry.status === 'warn'),
  );
  const installedReady = !nonAuthFailures;
  const runtimeReady = installedReady && authSmoke === 'pass' && status === 'ready';
  const issues = checks
    .filter((entry) => entry.status === 'fail' || entry.status === 'warn')
    .map((entry) => `${entry.id}: ${entry.summary}`);

  return doctorReportSchema.parse({
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    status,
    productionReady: runtimeReady,
    installedReady,
    runtimeReady,
    expectedScope: input.expectedScope,
    checks,
    authSmoke,
    issues,
  });
};
