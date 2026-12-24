import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { evidenceSchema, type Evidence } from '../../src/domain/index.js';
import {
  EvidenceRegistry,
  EvidenceRegistryError,
  NodeEvidenceFs,
  reviewRoleSchema,
  reviewerReceiptSchema,
  validationRecordSchema,
  type EvidenceSource,
  type ReviewerReceipt,
  type ValidationRecord,
} from '../../src/evidence/index.js';
import { sha256Hex } from '../../src/state/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SOURCE: EvidenceSource = {
  revision: 7,
  lastEventHash: 'a'.repeat(64),
};
const NOW = new Date('2024-05-01T10:00:00.000Z');
const EXECUTOR = { identity: 'executor-a', sessionId: 'session-executor-a' };
const REVIEWER = { identity: 'reviewer-b', sessionId: 'session-reviewer-b' };

const fixedClock = { now: (): Date => NOW };

let workspace: string;
let projectRoot: string;
let runRoot: string;
let artifactPath: string;
let artifactText: string;

const makeRegistry = (): EvidenceRegistry =>
  new EvidenceRegistry({
    root: runRoot,
    artifactRoot: projectRoot,
    fs: new NodeEvidenceFs(),
    clock: fixedClock,
    newRecordId: () => 'evr-0001',
    newReceiptId: () => 'rvw-0001',
  });

type ArtifactInput = { path: string; sha256: string; sizeBytes?: number } & Record<string, unknown>;

const artifactFor = (content: string, extra: Record<string, unknown> = {}): ArtifactInput => ({
  path: artifactPath,
  sha256: sha256Hex(content),
  sizeBytes: Buffer.byteLength(content, 'utf8'),
  ...extra,
});

const makeEvidence = (
  overrides: Partial<Omit<Evidence, 'artifacts'>> & {
    artifacts?: readonly ArtifactInput[];
  } = {},
): Evidence =>
  evidenceSchema.parse({
    schemaVersion: 1,
    evidenceId: 'ev-0001',
    runId: RUN_ID,
    planRevision: 3,
    repoBase: 'b'.repeat(40),
    resultCommit: 'c'.repeat(40),
    diffSha: 'd'.repeat(64),
    argv: ['pnpm', 'test'],
    cwd: 'packages/core',
    startedAt: '2024-05-01T09:00:00.000Z',
    endedAt: '2024-05-01T09:05:00.000Z',
    exitCode: 0,
    status: 'pass',
    artifacts: [artifactFor(artifactText)],
    testResults: { passed: 12, failed: 0, skipped: 0, durationMs: 300_000 },
    ...overrides,
  });

const errorCode = async (run: () => unknown): Promise<string> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(EvidenceRegistryError);
    return (error as EvidenceRegistryError).code;
  }
  throw new Error('expected an EvidenceRegistryError');
};

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'omd evidence '));
  projectRoot = path.join(workspace, 'project');
  runRoot = path.join(workspace, 'run');
  await mkdir(path.join(projectRoot, 'reports'), { recursive: true });
  artifactText = 'all tests passed\n';
  artifactPath = path.join(projectRoot, 'reports', 'test.log');
  await writeFile(artifactPath, artifactText, 'utf8');
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('EvidenceRegistry.recordEvidence', () => {
  it('validates artifacts, writes an immutable record and reads it back', async () => {
    const registry = makeRegistry();
    const record = await registry.recordEvidence({
      evidence: makeEvidence(),
      source: SOURCE,
      validator: EXECUTOR,
    });

    expect(record).toMatchObject({
      recordId: 'evr-0001',
      evidenceId: 'ev-0001',
      sourceRevision: 7,
      sourceHash: SOURCE.lastEventHash,
      status: 'pass',
      artifacts: [
        {
          path: artifactPath,
          sha256: sha256Hex(artifactText),
          sizeBytes: Buffer.byteLength(artifactText, 'utf8'),
        },
      ],
      validator: EXECUTOR,
    });
    expect(Array.from(await readFile(registry.recordPath('ev-0001')))).not.toHaveLength(0);

    const read = await registry.readRecord('ev-0001', SOURCE);
    expect(read).toEqual(record);
    expect(validationRecordSchema.parse(read)).toEqual(read);
    expect(await readdir(registry.evidenceDirectory)).toEqual(['ev-0001.json']);
  });

  it('rejects a missing artifact and writes nothing', async () => {
    await unlink(artifactPath);
    const registry = makeRegistry();

    expect(
      await errorCode(() =>
        registry.recordEvidence({ evidence: makeEvidence(), source: SOURCE, validator: EXECUTOR }),
      ),
    ).toBe('artifact-missing');
    await expect(readFile(registry.recordPath('ev-0001'))).rejects.toThrow();
  });

  it('rejects a digest mismatch and a size mismatch', async () => {
    const registry = makeRegistry();
    expect(
      await errorCode(() =>
        registry.recordEvidence({
          evidence: makeEvidence({
            artifacts: [artifactFor(artifactText, { sha256: 'e'.repeat(64) })],
          }),
          source: SOURCE,
          validator: EXECUTOR,
        }),
      ),
    ).toBe('artifact-mismatch');

    expect(
      await errorCode(() =>
        registry.recordEvidence({
          evidence: makeEvidence({
            artifacts: [artifactFor(artifactText, { sizeBytes: 1 })],
          }),
          source: SOURCE,
          validator: EXECUTOR,
        }),
      ),
    ).toBe('artifact-mismatch');
  });

  it('rejects a duplicate artifact path', async () => {
    const registry = makeRegistry();
    const evidence = makeEvidence({
      artifacts: [artifactFor(artifactText), artifactFor(artifactText)],
    });

    expect(
      await errorCode(() =>
        registry.recordEvidence({ evidence, source: SOURCE, validator: EXECUTOR }),
      ),
    ).toBe('duplicate-artifact');
  });

  it('rejects a declared artifact outside the artifact root', async () => {
    const outside = path.join(workspace, 'outside.txt');
    await writeFile(outside, 'outside', 'utf8');
    const registry = makeRegistry();

    expect(
      await errorCode(() =>
        registry.recordEvidence({
          evidence: makeEvidence({
            artifacts: [{ path: outside, sha256: sha256Hex('outside'), sizeBytes: 7 }],
          }),
          source: SOURCE,
          validator: EXECUTOR,
        }),
      ),
    ).toBe('artifact-outside-root');
  });

  it('rejects a symlink escape when links are available', async () => {
    const outsideDirectory = path.join(workspace, 'outside');
    await mkdir(outsideDirectory);
    const outsideFile = path.join(outsideDirectory, 'secret.log');
    await writeFile(outsideFile, 'secret', 'utf8');
    const link = path.join(projectRoot, 'link');
    try {
      await symlink(outsideDirectory, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return;
    }
    const registry = makeRegistry();
    const escaped = path.join(link, 'secret.log');

    expect(
      await errorCode(() =>
        registry.recordEvidence({
          evidence: makeEvidence({
            artifacts: [{ path: escaped, sha256: sha256Hex('secret'), sizeBytes: 6 }],
          }),
          source: SOURCE,
          validator: EXECUTOR,
        }),
      ),
    ).toBe('artifact-outside-root');
  });

  it('does not overwrite an existing record', async () => {
    const registry = makeRegistry();
    const input = { evidence: makeEvidence(), source: SOURCE, validator: EXECUTOR };
    await registry.recordEvidence(input);

    expect(await errorCode(() => registry.recordEvidence(input))).toBe('record-exists');
    const read = await registry.readRecord('ev-0001', SOURCE);
    expect(read.recordSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects malformed evidence without writing', async () => {
    const registry = makeRegistry();
    expect(
      await errorCode(() =>
        registry.recordEvidence({
          evidence: { evidenceId: 'ev-0001' },
          source: SOURCE,
          validator: EXECUTOR,
        }),
      ),
    ).toBe('invalid-input');
  });
});

describe('EvidenceRegistry.readRecord', () => {
  it('rejects unsafe evidence ids before touching the filesystem', async () => {
    const registry = makeRegistry();
    expect(() => registry.recordPath('../escape')).toThrow(EvidenceRegistryError);
    expect(await errorCode(() => registry.readRecord('../escape'))).toBe('invalid-input');
    expect(await errorCode(() => registry.readRecord(''))).toBe('invalid-input');
  });

  it('rejects missing, malformed and tampered records', async () => {
    const registry = makeRegistry();
    expect(await errorCode(() => registry.readRecord('ev-0001'))).toBe('record-missing');

    await mkdir(registry.evidenceDirectory, { recursive: true });
    await writeFile(registry.recordPath('ev-malformed'), 'not json', 'utf8');
    expect(await errorCode(() => registry.readRecord('ev-malformed'))).toBe('record-malformed');

    const record = await registry.recordEvidence({
      evidence: makeEvidence(),
      source: SOURCE,
      validator: EXECUTOR,
    });
    expect(
      await errorCode(() => {
        registry.assertFresh({ ...record, cwd: 'other' }, SOURCE);
      }),
    ).toBe('record-tampered');

    await writeFile(
      registry.recordPath(record.evidenceId),
      JSON.stringify({ ...record, cwd: 'packages/other' }),
      'utf8',
    );
    expect(await errorCode(() => registry.readRecord(record.evidenceId))).toBe('record-tampered');
  });

  it('rejects a record bound to a different journal source', async () => {
    const registry = makeRegistry();
    await registry.recordEvidence({
      evidence: makeEvidence(),
      source: SOURCE,
      validator: EXECUTOR,
    });

    expect(
      await errorCode(() =>
        registry.readRecord('ev-0001', { revision: 8, lastEventHash: 'f'.repeat(64) }),
      ),
    ).toBe('stale-source');
  });
});

describe('reviewer receipts', () => {
  const recordFor = async (): Promise<{ registry: EvidenceRegistry; record: ValidationRecord }> => {
    const registry = makeRegistry();
    const record = await registry.recordEvidence({
      evidence: makeEvidence(),
      source: SOURCE,
      validator: EXECUTOR,
    });
    return { registry, record };
  };

  it('writes and reads an independent approval bound to the record and source', async () => {
    const { registry, record } = await recordFor();
    const receipt = await registry.recordReview({
      record,
      role: 'reviewer',
      verdict: 'approve',
      reviewer: REVIEWER,
      author: EXECUTOR,
    });

    expect(receipt).toMatchObject({
      receiptId: 'rvw-0001',
      evidenceId: 'ev-0001',
      recordSha256: record.recordSha256,
      sourceRevision: SOURCE.revision,
      sourceHash: SOURCE.lastEventHash,
      role: 'reviewer',
      verdict: 'approve',
      reviewer: REVIEWER,
      author: EXECUTOR,
    });
    expect(await registry.readReceipt('ev-0001', 'reviewer')).toEqual(receipt);
    expect(() => {
      registry.assertReceiptBinding(record, receipt, SOURCE);
    }).not.toThrow();
    expect(reviewerReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(reviewRoleSchema.parse('architecture-reviewer')).toBe('architecture-reviewer');
  });

  it('rejects self-approval by identity and by session', async () => {
    const { registry, record } = await recordFor();
    expect(
      await errorCode(() =>
        registry.recordReview({
          record,
          role: 'reviewer',
          verdict: 'approve',
          reviewer: { identity: 'executor-a', sessionId: 'another-session' },
          author: EXECUTOR,
        }),
      ),
    ).toBe('self-approval');
    expect(
      await errorCode(() =>
        registry.recordReview({
          record,
          role: 'reviewer',
          verdict: 'approve',
          reviewer: { identity: 'someone-else', sessionId: EXECUTOR.sessionId },
          author: EXECUTOR,
        }),
      ),
    ).toBe('self-approval');
    expect(
      await errorCode(() =>
        registry.recordReview({
          record,
          role: 'reviewer',
          verdict: 'approve',
          reviewer: { identity: 'someone-else', sessionId: 'other' },
          author: { identity: 'someone-else', sessionId: 'other' },
        }),
      ),
    ).toBe('self-approval');
  });

  it('cannot approve a non-passing record but may reject it', async () => {
    const registry = makeRegistry();
    const evidence = makeEvidence({ status: 'fail', exitCode: 1, artifacts: [] });
    const record = await registry.recordEvidence({ evidence, source: SOURCE, validator: EXECUTOR });

    expect(
      await errorCode(() =>
        registry.recordReview({
          record,
          role: 'reviewer',
          verdict: 'approve',
          reviewer: REVIEWER,
          author: EXECUTOR,
        }),
      ),
    ).toBe('invalid-verdict');

    const rejected = await registry.recordReview({
      record,
      role: 'reviewer',
      verdict: 'reject',
      reviewer: REVIEWER,
      author: EXECUTOR,
    });
    expect(rejected.verdict).toBe('reject');
  });

  it('rejects a receipt after the source or record changed', async () => {
    const { registry, record } = await recordFor();
    const receipt = await registry.recordReview({
      record,
      role: 'reviewer',
      verdict: 'approve',
      reviewer: REVIEWER,
      author: EXECUTOR,
    });

    expect(() => {
      registry.assertReceiptBinding(record, receipt, {
        revision: 8,
        lastEventHash: 'f'.repeat(64),
      });
    }).toThrow(/bound to revision/);
    const tamperedRecord = { ...record, cwd: 'packages/other' };
    expect(() => {
      registry.assertReceiptBinding(tamperedRecord, receipt, SOURCE);
    }).toThrow(/digest/);
    const staleReceipt: ReviewerReceipt = { ...receipt, recordSha256: 'f'.repeat(64) };
    expect(() => {
      registry.assertReceiptBinding(record, staleReceipt, SOURCE);
    }).toThrow(/bind/);
  });

  it('does not overwrite a reviewer receipt', async () => {
    const { registry, record } = await recordFor();
    const input = {
      record,
      role: 'reviewer' as const,
      verdict: 'approve' as const,
      reviewer: REVIEWER,
      author: EXECUTOR,
    };
    await registry.recordReview(input);

    expect(await errorCode(() => registry.recordReview(input))).toBe('record-exists');
  });
});
