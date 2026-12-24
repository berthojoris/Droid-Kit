import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  AnalysisError,
  NodeAnalysisStore,
  analysisArtifacts,
  createAnalysis,
  type AnalysisInput,
} from '../../src/index.js';
import { sha256Hex } from '../../src/state/canonical.js';

const ANALYSIS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = new Date('2026-03-01T00:00:00.000Z');
const SOURCE_REL = 'packages/core/src/demo.ts';
const SOURCE_LINES = [
  'export const value = 1;',
  'export function add(a: number, b: number) {',
  '  return a + b;',
  '}',
  '',
];
const SOURCE_TEXT = SOURCE_LINES.join('\r\n');
const EXCERPT = SOURCE_LINES.slice(1, 4).join('\n');

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'omd-analyze-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const seedSource = async (root: string): Promise<void> => {
  const target = path.join(root, SOURCE_REL);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, SOURCE_TEXT);
};

const input = (overrides: Partial<AnalysisInput> = {}): AnalysisInput => ({
  question: 'How does the add helper combine its inputs?',
  scope: [SOURCE_REL],
  evidence: [
    {
      id: 'ev-add-body',
      path: SOURCE_REL,
      startLine: 2,
      endLine: 4,
      excerpt: EXCERPT,
    },
  ],
  findings: [
    {
      id: 'fnd-add-evidence',
      rank: 1,
      statement: 'The helper adds its two numeric arguments.',
      label: 'evidence',
      confidence: 'high',
      evidenceIds: ['ev-add-body'],
    },
    {
      id: 'fnd-add-inference',
      rank: 2,
      statement: 'Callers receive a number when both arguments are numbers.',
      label: 'inference',
      confidence: 'medium',
      evidenceIds: ['ev-add-body'],
      basis: 'The return expression uses numeric addition on the typed parameters.',
    },
    {
      id: 'fnd-add-unknown',
      rank: 3,
      statement: 'No callers were inspected in this report.',
      label: 'unknown',
      confidence: 'low',
      evidenceIds: [],
    },
  ],
  unknowns: [],
  ...overrides,
});

const create = (overrides: Partial<AnalysisInput> = {}) =>
  createAnalysis(input(overrides), NOW, () => ANALYSIS_ID);

const expectAnalysisError = async (
  action: () => unknown,
  code: AnalysisError['code'],
): Promise<void> => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AnalysisError);
    expect((error as AnalysisError).code).toBe(code);
    return;
  }
  throw new Error(`expected AnalysisError ${code}`);
};

describe('repository analysis', () => {
  it('verifies ranked evidence against the source, persists it and leaves source untouched', async () => {
    const root = await tempRoot();
    await seedSource(root);
    const sentinel = path.join(root, 'sentinel.txt');
    await writeFile(sentinel, 'untouched\n');
    const sentinelBefore = sha256Hex(await readFile(sentinel, 'utf8'));
    const created = create();
    expect(created.markdown).toContain('### 1. The helper adds its two numeric arguments.');
    expect(created.markdown).toContain('- Label: evidence');
    expect(created.markdown).toContain('- Label: inference');
    expect(created.markdown).toContain('- Label: unknown');
    expect(created.markdown).toContain(`${SOURCE_REL}:2-4`);
    expect(created.markdown).toContain('Read-only');
    expect(sha256Hex(created.markdown)).toBe(created.artifact.markdownSha256);

    const store = new NodeAnalysisStore(root);
    await store.save(created.artifact, created.markdown);
    const loaded = await store.load(ANALYSIS_ID);
    expect(loaded).toEqual(created.artifact);
    const artifacts = analysisArtifacts(root, ANALYSIS_ID);
    expect(await readFile(artifacts.markdownPath, 'utf8')).toBe(created.markdown);
    expect(await readdir(artifacts.directory)).toEqual(['analysis.json', 'report.md']);
    expect(sha256Hex(await readFile(sentinel, 'utf8'))).toBe(sentinelBefore);
    await expectAnalysisError(
      () => store.save(created.artifact, created.markdown),
      'record-exists',
    );
  });

  it('rejects evidence that does not match the cited source lines or paths', async () => {
    const root = await tempRoot();
    await seedSource(root);
    const wrongExcerpt = create({
      evidence: [
        {
          id: 'ev-add-body',
          path: SOURCE_REL,
          startLine: 2,
          endLine: 4,
          excerpt: 'not the source lines',
        },
      ],
    });
    await expectAnalysisError(
      () => new NodeAnalysisStore(root).save(wrongExcerpt.artifact, wrongExcerpt.markdown),
      'state-invalid',
    );

    const wrongRange = create({
      evidence: [
        {
          id: 'ev-add-body',
          path: SOURCE_REL,
          startLine: 2,
          endLine: 99,
          excerpt: EXCERPT,
        },
      ],
    });
    await expectAnalysisError(
      () => new NodeAnalysisStore(root).save(wrongRange.artifact, wrongRange.markdown),
      'state-invalid',
    );

    const missing = create({
      evidence: [
        {
          id: 'ev-add-body',
          path: 'packages/core/src/missing.ts',
          startLine: 1,
          endLine: 1,
          excerpt: 'missing',
        },
      ],
    });
    await expectAnalysisError(
      () => new NodeAnalysisStore(root).save(missing.artifact, missing.markdown),
      'state-invalid',
    );
  });

  it('rejects inference without a basis, rank gaps and unresolved evidence', async () => {
    await expectAnalysisError(
      () =>
        create({
          findings: [
            {
              id: 'fnd-add-inference',
              rank: 1,
              statement: 'An inference without a basis.',
              label: 'inference',
              confidence: 'medium',
              evidenceIds: ['ev-add-body'],
            },
          ],
        }),
      'invalid-input',
    );
    await expectAnalysisError(
      () =>
        create({
          findings: [
            {
              id: 'fnd-one',
              rank: 1,
              statement: 'First finding.',
              label: 'evidence',
              confidence: 'high',
              evidenceIds: ['ev-add-body'],
            },
            {
              id: 'fnd-two',
              rank: 3,
              statement: 'Third finding.',
              label: 'unknown',
              confidence: 'low',
              evidenceIds: [],
            },
          ],
        }),
      'invalid-input',
    );
    await expectAnalysisError(
      () =>
        create({
          findings: [
            {
              id: 'fnd-one',
              rank: 1,
              statement: 'A missing reference.',
              label: 'evidence',
              confidence: 'high',
              evidenceIds: ['ev-missing'],
            },
          ],
        }),
      'invalid-input',
    );
  });

  it('rejects unused evidence and path traversal', async () => {
    await expectAnalysisError(
      () =>
        create({
          evidence: [
            {
              id: 'ev-add-body',
              path: SOURCE_REL,
              startLine: 2,
              endLine: 4,
              excerpt: EXCERPT,
            },
            {
              id: 'ev-unused',
              path: 'README.md',
              startLine: 1,
              endLine: 1,
              excerpt: '# Unused',
            },
          ],
        }),
      'invalid-input',
    );
    await expectAnalysisError(
      () =>
        create({
          scope: ['../outside'],
          evidence: [
            {
              id: 'ev-add-body',
              path: '../outside',
              startLine: 1,
              endLine: 1,
              excerpt: 'outside',
            },
          ],
        }),
      'invalid-input',
    );
  });

  it('rejects source symlinks and keeps analysis junctions outside the project', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await writeFile(path.join(outside, 'secret.ts'), 'secret\n');
    await mkdir(path.dirname(path.join(root, SOURCE_REL)), { recursive: true });
    await symlink(path.join(outside, 'secret.ts'), path.join(root, SOURCE_REL), 'file');
    const symlinked = create({
      evidence: [
        {
          id: 'ev-add-body',
          path: SOURCE_REL,
          startLine: 1,
          endLine: 1,
          excerpt: 'secret',
        },
      ],
    });
    await expectAnalysisError(
      () => new NodeAnalysisStore(root).save(symlinked.artifact, symlinked.markdown),
      'state-invalid',
    );

    const junctionRoot = await tempRoot();
    await seedSource(junctionRoot);
    const junctionOutside = await tempRoot();
    await mkdir(path.join(junctionRoot, '.omd'));
    await symlink(junctionOutside, path.join(junctionRoot, '.omd', 'analysis'), 'junction');
    const created = create();
    await expectAnalysisError(
      () => new NodeAnalysisStore(junctionRoot).save(created.artifact, created.markdown),
      'state-invalid',
    );
    expect(await readdir(junctionOutside)).toEqual([]);
  });

  it('invalidates a report when the cited source changes after saving', async () => {
    const root = await tempRoot();
    await seedSource(root);
    const created = create();
    const store = new NodeAnalysisStore(root);
    await store.save(created.artifact, created.markdown);
    await writeFile(
      path.join(root, SOURCE_REL),
      SOURCE_TEXT.replace('return a + b;', 'return a - b;'),
    );
    await expectAnalysisError(() => store.load(ANALYSIS_ID), 'state-invalid');
  });

  it('rejects tampered report Markdown and record state', async () => {
    const root = await tempRoot();
    await seedSource(root);
    const created = create();
    const store = new NodeAnalysisStore(root);
    await store.save(created.artifact, created.markdown);
    const artifacts = analysisArtifacts(root, ANALYSIS_ID);
    await writeFile(artifacts.markdownPath, `${created.markdown}tampered`);
    await expectAnalysisError(() => store.load(ANALYSIS_ID), 'state-invalid');

    const recordRoot = await tempRoot();
    await seedSource(recordRoot);
    const recordStore = new NodeAnalysisStore(recordRoot);
    await recordStore.save(created.artifact, created.markdown);
    const recordPath = analysisArtifacts(recordRoot, ANALYSIS_ID).recordPath;
    const raw = JSON.parse(await readFile(recordPath, 'utf8')) as {
      findings: { statement: string }[];
    };
    const firstFinding = raw.findings[0];
    if (firstFinding === undefined) throw new Error('expected a finding');
    firstFinding.statement = 'Tampered statement';
    await writeFile(recordPath, `${JSON.stringify(raw)}\n`);
    await expectAnalysisError(() => recordStore.load(ANALYSIS_ID), 'state-invalid');
  });

  it('does not create a missing project root', async () => {
    const missing = path.join(await tempRoot(), 'missing');
    const created = create();
    await expectAnalysisError(
      () => new NodeAnalysisStore(missing).save(created.artifact, created.markdown),
      'state-invalid',
    );
    await expect(access(missing)).rejects.toThrow();
  });
});
