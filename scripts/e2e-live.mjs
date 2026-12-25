/**
 * Opt-in proof against the real Droid CLI. It spends model credits, so it only runs with
 * DK_LIVE_SMOKE=1. Everything happens in a temporary repository; the plugin is installed there
 * with project scope and removed again.
 *
 * Usage: DK_LIVE_SMOKE=1 node scripts/e2e-live.mjs [--only plugin|cancel|team|quality|autopilot] [--keep] [--out <file>]
 */
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const runtime = path.join(repoRoot, 'plugins', 'droidkit', 'runtime', 'dk.mjs');
const MARKETPLACE = path.basename(path.resolve(repoRoot));
const LANE_FLAGS = ['--timeout-minutes', '8'];

const option = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

const execute = (command, args, cwd, timeout = 120_000) =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
        resolve({ code, stdout, stderr });
      },
    );
  });

const must = async (command, args, cwd, timeout) => {
  const result = await execute(command, args, cwd, timeout);
  if (result.code !== 0) {
    throw new Error(
      `${command} ${args.slice(0, 3).join(' ')} exited ${result.code}: ${result.stderr.slice(0, 600)}`,
    );
  }
  return result.stdout;
};

const check = (condition, message) => {
  if (!condition) throw new Error(message);
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createRepo = async (roots) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'dk-live-')));
  roots.push(root);
  const git = (...args) => must('git', args, root);
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'DroidKit E2E');
  await git('config', 'user.email', 'e2e@example.invalid');
  await git('config', 'commit.gpgsign', 'false');
  await git('config', 'core.autocrlf', 'false');
  await mkdir(path.join(root, 'src'));
  await mkdir(path.join(root, 'test'));
  await writeFile(
    path.join(root, 'package.json'),
    `${JSON.stringify({ name: 'dk-live-fixture', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  );
  await writeFile(
    path.join(root, 'src', 'text.js'),
    'export const upper = (value) => value.toUpperCase();\n',
  );
  await writeFile(
    path.join(root, 'test', 'text.test.js'),
    "import assert from 'node:assert/strict';\nimport test from 'node:test';\n\nimport { upper } from '../src/text.js';\n\ntest('upper', () => {\n  assert.equal(upper('a'), 'A');\n});\n",
  );
  await git('add', '.');
  await git('commit', '-q', '-m', 'Fixture');
  return root;
};

const dkFor = (root) => {
  let count = 0;
  const args = async (command, input, flag = '--input') => {
    const argv = [runtime, ...command, '--project', root];
    if (input !== undefined) {
      const file = path.join(root, '.git', `dk-input-${String((count += 1))}.json`);
      await writeFile(file, JSON.stringify(input));
      argv.push(flag, file);
    }
    return argv;
  };
  const dk = async (command, input) => {
    const result = await execute(process.execPath, await args(command, input), root, 600_000);
    if (result.code !== 0) {
      throw new Error(
        `dk ${command.slice(0, 2).join(' ')} exited ${result.code}: ${result.stderr.slice(0, 800)}`,
      );
    }
    return JSON.parse(result.stdout);
  };
  const start = async (command, input, flag) => {
    const child = spawn(process.execPath, await args(command, input, flag), {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const finished = new Promise((resolve) => {
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
    return { child, finished };
  };
  return { dk, start };
};

const events = async (root, runId) => {
  const file = path.join(root, '.dk', 'runs', runId, 'events.jsonl');
  const text = await readFile(file, 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
};

/** Waits for a journal event; a process that ends first is an error. */
const waitForEvent = async (root, runId, type, finished, timeoutMs) => {
  let ended;
  void finished.then((result) => (ended = result));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await events(root, runId)).some((event) => event.type === type)) return;
    if (ended !== undefined) {
      throw new Error(
        `the process ended (${ended.code}) before ${type}: ${ended.stderr.slice(0, 800)}`,
      );
    }
    await delay(500);
  }
  throw new Error(`no ${type} event in ${timeoutMs} ms`);
};

const count = (list, type) => list.filter((event) => event.type === type).length;

/** The answers are scripted here. A real interview gets them from the user. */
const interview = async (dk, runId, brief, criteria) => {
  let view = await dk(['interview', 'start', '--run', runId], {
    profile: 'quick',
    brief,
    repoFacts: [
      'src/text.js exports small pure string functions as ES modules',
      'test/text.test.js uses node:test; "node --run test" runs every test',
    ],
  });
  const id = view.interviewId;
  while (view.status === 'asking') {
    view = await dk(['interview', 'answer', '--run', runId, '--interview', id], {
      answer: `${brief} Only src/text.js and test/text.test.js may change. No new dependencies.`,
      clarityUpdates: [{ dimension: view.question.dimension, clarity: 0.95 }],
    });
  }
  await dk(['interview', 'finalize', '--run', runId, '--interview', id], {
    acceptanceCriteria: criteria,
    nonGoals: ['new files', 'new dependencies'],
  });
  return id;
};

/** Creates a plan that needs no review; the write paths come from the tasks. */
const directPlan = (dk, runId, objective, tasks) =>
  dk(['plan', 'create', '--run', runId], {
    mode: 'direct',
    title: objective.slice(0, 60),
    summary: objective,
    affectedPaths: [...new Set(tasks.flatMap((task) => task.writePaths))].map((file) => ({
      path: file,
      change: 'see the task',
    })),
    dependencyOrder: tasks.map((task) => task.title),
    acceptanceCriteria: tasks.flatMap((task) =>
      task.acceptanceCriteria.map((criterion) => ({
        criterion,
        verification: 'node --run test',
        kind: 'test',
      })),
    ),
    failureAndRollback: 'Delete the branch.',
    risks: [{ risk: 'none expected', mitigation: 'tests' }],
    complexity: 'low',
    nonGoals: [],
    assumptions: [],
  });

const directGoal = async (dk, runId, objective, tasks) => {
  const { planId } = await directPlan(dk, runId, objective, tasks);
  return dk(['goal', 'create', '--plan', planId], {
    title: objective.slice(0, 60),
    objective,
    tasks,
    checks: { final: [['node', '--run', 'test']] },
    invariants: [{ invariant: 'exported functions stay pure', source: 'src/text.js' }],
  });
};

/** Installed plugin -> skill -> bundled runtime -> session binding, in a real Droid session. */
const pluginScenario = async (roots) => {
  const root = await createRepo(roots);
  const listed = await must('droid', ['plugin', 'marketplace', 'list'], root);
  check(!listed.includes(MARKETPLACE), `marketplace ${MARKETPLACE} is already registered`);
  try {
    await must('droid', ['plugin', 'marketplace', 'add', path.resolve(repoRoot)], root);
    await must(
      'droid',
      ['plugin', 'install', `droidkit@${MARKETPLACE}`, '--scope', 'project'],
      root,
    );
    const plugins = await must('droid', ['plugin', 'list'], root);
    check(plugins.includes('droidkit'), 'the plugin is not listed after the install');

    const promptFile = path.join(root, '.git', 'prompt.md');
    await writeFile(
      promptFile,
      'Load the dk-deep-interview-workflow skill. Perform only its step 1: start one run with your ' +
        'DroidKit session id. Then stop and reply with the runId only.\n',
    );
    const stdout = await must(
      'droid',
      ['exec', '--auto', 'medium', '-o', 'json', '--cwd', root, '-f', promptFile],
      root,
      300_000,
    );
    const reply = JSON.parse(stdout);
    check(reply.is_error === false, 'the Droid session reported an error');
    const runs = await readdir(path.join(root, '.dk', 'runs')).catch(() => []);
    check(runs.length === 1, `expected one run, found ${runs.length}`);
    const directory = path.join(root, '.dk', 'hooks', 'sessions');
    const files = (await readdir(directory).catch(() => [])).filter((name) =>
      name.endsWith('.json'),
    );
    const bindings = await Promise.all(
      files.map(async (name) => JSON.parse(await readFile(path.join(directory, name), 'utf8'))),
    );
    check(
      bindings.some((entry) => entry.runId === runs[0] && entry.sessionId === reply.session_id),
      'the hook did not bind the real session to the run',
    );

    // A project-scoped install adds .factory/settings.json, which a user commits or ignores.
    await must('git', ['add', '.factory'], root);
    await must('git', ['commit', '-q', '-m', 'Enable DroidKit'], root);
    // The host session itself now executes a plan by following the ultragoal skill.
    const runId = runs[0];
    const { dk } = dkFor(root);
    const { planId } = await directPlan(
      dk,
      runId,
      'Add double(value) to src/text.js with a test.',
      [
        {
          title: 'Add double',
          writePaths: ['src/text.js', 'test/text.test.js'],
          acceptanceCriteria: ['double("ab") returns "abab"'],
        },
      ],
    );
    await writeFile(
      promptFile,
      `Load the dk-ultragoal-workflow skill and follow it to the end for planId ${planId} and runId ` +
        `${runId}. Use one task, and the final check ["node","--run","test"], which I approve. ` +
        'Give "goal close" a command timeout of 15 minutes. I agree to its credit use. Do the work ' +
        'yourself, not with a team. Reply with the branch name when the goal is closed.\n',
    );
    await must(
      'droid',
      ['exec', '--auto', 'medium', '-o', 'json', '--cwd', root, '-f', promptFile],
      root,
      1_200_000,
    );
    const status = await dk(['status', runId, '--json']);
    check(status.status === 'completed', `the skill left the run ${status.status}`);
    const all = await events(root, runId);
    check(count(all, 'worker.started') === 0, 'a worker did the task instead of the session');
    const shown = await must('git', ['show', `dk/${planId}:src/text.js`], root);
    check(/export (const|function) double\b/.test(shown), 'double is missing on the branch');
    check((await must('git', ['status', '--porcelain'], root)) === '', 'the checkout is dirty');
    return {
      installed: true,
      runStartedBySkill: true,
      sessionBoundToRun: true,
      goalClosedBySkill: true,
      evidenceRecords: count(all, 'evidence.recorded'),
    };
  } finally {
    await execute(
      'droid',
      ['plugin', 'uninstall', `droidkit@${MARKETPLACE}`, '--scope', 'project'],
      root,
    );
    await execute('droid', ['plugin', 'marketplace', 'remove', MARKETPLACE], root);
  }
};

/** Kills autopilot while a worker runs, then lets the same command finish the goal. */
const autopilotScenario = async (roots) => {
  const root = await createRepo(roots);
  const { dk, start } = dkFor(root);
  const { runId } = await dk(['run', 'start']);
  const interviewId = await interview(
    dk,
    runId,
    'Add slugify(value) to src/text.js: lower-case, trim, turn each run of characters other than a-z and 0-9 into one "-", without a "-" at the start or end.',
    [
      'slugify("  Hello, World! ") returns "hello-world"',
      'slugify("") and slugify("!!!") return ""',
      'node --run test passes and covers slugify',
    ],
  );
  const command = ['autopilot', 'run', '--run', runId, '--interview', interviewId, ...LANE_FLAGS];
  const checks = { final: [['node', '--run', 'test']] };

  const first = await start(command, checks, '--checks');
  await waitForEvent(root, runId, 'worker.started', first.finished, 1_500_000);
  await delay(3_000);
  first.child.kill('SIGKILL');
  await first.finished;
  const interrupted = await events(root, runId);
  check(count(interrupted, 'run.completed') === 0, 'the run finished before it was interrupted');
  await delay(35_000); // The dead owner's lock has to expire first.

  const second = await start(command, checks, '--checks');
  const result = await second.finished;
  check(result.code === 0, `resume exited ${result.code}: ${result.stderr.slice(0, 1500)}`);
  const report = JSON.parse(result.stdout);
  check(report.status === 'completed', `autopilot ended ${report.status}`);
  const status = await dk(['status', runId, '--json']);
  check(status.status === 'completed', 'the run is not completed');

  const probe = path.join(root, '.git', 'probe.mjs');
  await must('git', ['worktree', 'list'], root);
  await writeFile(
    probe,
    `import { pathToFileURL } from 'node:url';
const { slugify } = await import(pathToFileURL(process.argv[2]));
const cases = [['  Hello, World! ', 'hello-world'], ['', ''], ['!!!', ''], ['a--b  c', 'a-b-c']];
process.exit(cases.every(([input, output]) => slugify(input) === output) ? 0 : 1);
`,
  );
  await must(process.execPath, [probe, path.join(report.goal.worktree, 'src', 'text.js')], root);
  const changed = (await must('git', ['diff', '--name-only', 'main', report.goal.branch], root))
    .trim()
    .split('\n');
  check(
    changed.every((file) => ['src/text.js', 'test/text.test.js'].includes(file)),
    `unexpected files changed: ${changed.join(', ')}`,
  );
  check((await must('git', ['status', '--porcelain'], root)) === '', 'the checkout is dirty');
  const all = await events(root, runId);
  return {
    phases: report.phases,
    interruptedAfter: 'worker.started',
    workersStarted: count(all, 'worker.started'),
    evidenceRecords: count(all, 'evidence.recorded'),
    changedFiles: changed,
    independentBehaviorProbe: 'pass',
    finalStatus: status.status,
  };
};

/** Two independent tasks run at the same time and pass the same final gates as a goal. */
const teamScenario = async (roots) => {
  const root = await createRepo(roots);
  const { dk, start } = dkFor(root);
  const { runId } = await dk(['run', 'start']);
  const task = (id, name, behavior, example) => ({
    id,
    title: `Add ${name}`,
    objective: `Create src/${name}.js exporting ${name}(value): ${behavior}. Test it in test/${name}.test.js.`,
    writePaths: [`src/${name}.js`, `test/${name}.test.js`],
    acceptanceCriteria: [example],
  });
  const goal = await directGoal(dk, runId, 'Add the string helpers reverse and initials.', [
    task('T1', 'reverse', 'reverse the string by code points', 'reverse("ab") returns "ba"'),
    task(
      'T2',
      'initials',
      'the upper-cased first code point of every whitespace-separated word, joined without separator',
      'initials("ada lovelace") returns "AL"',
    ),
  ]);
  // The reviewers may find a real defect. Then the documented way on is a steered fix task.
  let fixRounds = 0;
  for (;;) {
    const team = await start(['team', 'run', '--run', runId, '--workers', '2', ...LANE_FLAGS]);
    const outcome = await team.finished;
    if (outcome.code === 0) break;
    const failure = JSON.parse(outcome.stderr).error;
    if (fixRounds === 2 || !failure.message.startsWith('code review')) {
      throw new Error(`team exited ${outcome.code}: ${outcome.stderr.slice(0, 900)}`);
    }
    fixRounds += 1;
    await dk(['goal', 'steer', '--run', runId], {
      kind: 'add',
      reason: 'review findings',
      task: {
        id: `FIX${fixRounds}`,
        title: 'Fix the review findings',
        objective: failure.candidates.join('\n').slice(0, 1800),
        dependencies: [],
        writePaths: ['reverse', 'initials'].flatMap((name) => [
          `src/${name}.js`,
          `test/${name}.test.js`,
        ]),
        acceptanceCriteria: ['every finding is fixed and tested'],
      },
    });
  }
  const all = await events(root, runId);
  let running = 0;
  let peak = 0;
  for (const event of all) {
    if (event.type === 'worker.started') peak = Math.max(peak, (running += 1));
    if (event.type === 'worker.stopped') running -= 1;
  }
  check(peak === 2, `the workers did not overlap (peak ${peak})`);
  const status = await dk(['status', runId, '--json']);
  check(status.status === 'completed', `the run is ${status.status}`);
  const load = async (name) =>
    must(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        await must('git', ['show', `${goal.branch}:src/${name}.js`], root),
      ],
      root,
    );
  await load('reverse');
  await load('initials');
  return {
    fixRounds,
    workersStarted: count(all, 'worker.started'),
    peakWorkers: peak,
    finalStatus: status.status,
  };
};

/** UltraQA has to repair a seeded bug, and the reviewers have to find another one. */
const qualityScenario = async (roots) => {
  const root = await createRepo(roots);
  const { dk, start } = dkFor(root);
  const git = (...args) => must('git', args, root);
  await writeFile(
    path.join(root, 'src', 'text.js'),
    'export const upper = (value) => value.trim();\n',
  );
  await git('commit', '-qam', 'Seed a bug');
  const { runId } = await dk(['run', 'start']);
  const goal = await directGoal(dk, runId, 'upper(value) returns the value in upper case.', [
    {
      id: 'T1',
      title: 'Keep upper correct',
      objective: 'upper(value) returns the value in upper case.',
      writePaths: ['src/text.js'],
      acceptanceCriteria: ['upper("a") returns "A"'],
    },
  ]);
  const qa = await dk(['ultraqa', 'run', '--run', runId, '--repair', ...LANE_FLAGS], {
    validators: [{ flag: 'tests', scenario: 'normal', argv: ['node', '--run', 'test'] }],
    maxCycles: 3,
  });
  const fixed = await git('diff', '--name-only', 'main', goal.branch);
  check(fixed.trim() === 'src/text.js', `the repair changed: ${fixed.trim()}`);

  await writeFile(
    path.join(root, 'src', 'text.js'),
    'export const upper = (value) => value.toUpperCase();\n\nexport const truncate = (value, max) =>\n  value.length > max ? `${value.slice(0, max)}...` : value;\n',
  );
  await git('commit', '-qam', 'Add truncate');
  const review = await start([
    'code-review',
    'run',
    '--base',
    'HEAD~1',
    '--objective',
    'Add truncate(value, max). The result, including the "..." suffix, is never longer than max.',
    ...LANE_FLAGS,
  ]);
  const reviewed = await review.finished;
  check(
    reviewed.code === 3,
    `code-review exited ${reviewed.code}: ${reviewed.stderr.slice(0, 600)}`,
  );
  const text = `${reviewed.stdout}${reviewed.stderr}`;
  check(/truncate/.test(text) && /src\/text\.js/.test(text), 'the seeded bug was not reported');
  return { qaStatus: qa.status ?? qa.result?.status, repaired: true, reviewBlockedSeededBug: true };
};

/** Cancels a team while its worker runs, then proves that nothing can restart the run. */
const cancelScenario = async (roots) => {
  const root = await createRepo(roots);
  const { dk, start } = dkFor(root);
  const { runId } = await dk(['run', 'start']);
  const goal = await directGoal(dk, runId, 'Add reverse(value) to src/text.js with a test.', [
    {
      id: 'T1',
      title: 'Add reverse',
      objective: 'Export reverse(value) from src/text.js and test it.',
      writePaths: ['src/text.js', 'test/text.test.js'],
      acceptanceCriteria: ['reverse("ab") returns "ba"'],
    },
  ]);
  const team = await start(['team', 'run', '--run', runId, ...LANE_FLAGS]);
  await waitForEvent(root, runId, 'worker.started', team.finished, 120_000);
  await delay(4_000);
  const requestedAt = Date.now();
  await dk(['cancel', runId, '--reason', 'live cancel check', '--json']);
  const stopped = await team.finished;
  const stopMs = Date.now() - requestedAt;
  check(
    stopped.code === 4,
    `team exited ${stopped.code} instead of 4: ${stopped.stderr.slice(0, 600)}`,
  );
  const status = await dk(['status', runId, '--json']);
  check(status.status === 'cancelled', `the run is ${status.status}`);
  const all = await events(root, runId);
  check(count(all, 'worker.started') === count(all, 'worker.stopped'), 'a worker was not settled');
  for (const command of [
    ['run', 'resume', '--run', runId, '--authorize'],
    ['team', 'run', '--run', runId],
  ]) {
    const refused = await (await start(command)).finished;
    check(refused.code === 4, `${command.slice(0, 2).join(' ')} was not refused`);
  }
  const head = (await must('git', ['rev-parse', 'main', goal.branch], root)).trim().split('\n');
  check(head[0] === head[1], 'the cancelled task reached the goal branch');
  return { teamExitCode: stopped.code, stopMs, finalStatus: status.status, resumeRefused: true };
};

const SCENARIOS = {
  plugin: pluginScenario,
  cancel: cancelScenario,
  team: teamScenario,
  quality: qualityScenario,
  autopilot: autopilotScenario,
};

const main = async () => {
  if (process.env.DK_LIVE_SMOKE !== '1') {
    process.stderr.write(
      'the live check is opt-in: it needs a signed-in Droid CLI and spends credits; set DK_LIVE_SMOKE=1\n',
    );
    process.exitCode = 2;
    return;
  }
  const only = option('--only');
  if (only !== undefined && !Object.hasOwn(SCENARIOS, only)) throw new Error(`unknown ${only}`);
  const report = {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    droid: (await must('droid', ['--version'], repoRoot)).trim(),
    scenarios: {},
  };
  const roots = [];
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    if (only !== undefined && only !== name) continue;
    const began = Date.now();
    process.stderr.write(`live ${name}: running\n`);
    const outcome = await scenario(roots).then(
      (details) => ({ status: 'pass', details }),
      (error) => ({ status: 'fail', error: error.message }),
    );
    report.scenarios[name] = { ...outcome, seconds: Math.round((Date.now() - began) / 1000) };
    process.stderr.write(`live ${name}: ${outcome.status}\n`);
  }
  const passed = Object.values(report.scenarios).every((entry) => entry.status === 'pass');
  if (process.argv.includes('--keep')) process.stderr.write(`kept: ${roots.join(', ')}\n`);
  else {
    for (const root of roots) {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  const text = `${JSON.stringify(report, null, 2)}\n`;
  const out = option('--out');
  if (out !== undefined) await writeFile(out, text);
  process.stdout.write(text);
  process.exitCode = passed ? 0 : 1;
};

await main();
