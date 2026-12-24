import { describe, expect, it } from 'vitest';

import { EVIDENCE_STATUSES, evidenceSchema } from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const evidence = evidenceSchema.parse(loadValidFixture('evidence.v1.json'));

describe('evidenceSchema', () => {
  it('accepts the v1 fixture', () => {
    expect(evidence.status).toBe('pass');
    expect(evidence.argv).toEqual(['pnpm', 'test', '--', 'packages/core']);
    expect(evidence.cwd).toBe('packages/core');
  });

  it('accepts every documented evidence status', () => {
    for (const status of EVIDENCE_STATUSES) {
      expect(evidenceSchema.safeParse({ ...evidence, status }).success).toBe(true);
    }
  });

  it('rejects an undocumented status', () => {
    expect(evidenceSchema.safeParse({ ...evidence, status: 'maybe' }).success).toBe(false);
  });

  it('rejects endedAt earlier than startedAt', () => {
    expect(evidenceSchema.safeParse({ ...evidence, endedAt: '2024-05-01T10:19:59Z' }).success).toBe(
      false,
    );
  });

  it('accepts a zero-length run where endedAt equals startedAt', () => {
    expect(evidenceSchema.safeParse({ ...evidence, endedAt: evidence.startedAt }).success).toBe(
      true,
    );
  });

  it('rejects an absolute cwd', () => {
    expect(evidenceSchema.safeParse({ ...evidence, cwd: '/work/omd-project' }).success).toBe(false);
  });

  it('rejects a shell string instead of argv', () => {
    expect(evidenceSchema.safeParse({ ...evidence, argv: 'pnpm test' }).success).toBe(false);
  });

  it('rejects argv containing a line break', () => {
    expect(
      evidenceSchema.safeParse({ ...evidence, argv: ['pnpm', 'test\nrm -rf /'] }).success,
    ).toBe(false);
  });

  it('rejects a non-hex diffSha', () => {
    expect(evidenceSchema.safeParse({ ...evidence, diffSha: 'not-a-digest' }).success).toBe(false);
  });

  it('rejects a malformed commit id', () => {
    expect(evidenceSchema.safeParse({ ...evidence, resultCommit: 'abc123' }).success).toBe(false);
  });

  it('rejects a fractional exit code', () => {
    expect(evidenceSchema.safeParse({ ...evidence, exitCode: 1.5 }).success).toBe(false);
  });

  it('rejects a negative artifact size', () => {
    expect(
      evidenceSchema.safeParse({
        ...evidence,
        artifacts: [{ ...evidence.artifacts[0], sizeBytes: -1 }],
      }).success,
    ).toBe(false);
  });

  it('allows a pass with no artifacts for analysis-only tasks', () => {
    expect(evidenceSchema.safeParse({ ...evidence, artifacts: [] }).success).toBe(true);
  });

  it('rejects unknown keys', () => {
    expect(evidenceSchema.safeParse({ ...evidence, env: { TOKEN: 'x' } }).success).toBe(false);
  });

  it('rejects an unknown artifact key', () => {
    expect(
      evidenceSchema.safeParse({
        ...evidence,
        artifacts: [{ path: '/work/artifact.log', sha256: 'a'.repeat(64), mode: 'rw' }],
      }).success,
    ).toBe(false);
  });
});
