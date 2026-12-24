import { describe, expect, it } from 'vitest';

import {
  AUTONOMY_LEVELS,
  REASONING_EFFORTS,
  SCHEMA_VERSION,
  absolutePathSchema,
  agentRoleSchema,
  autonomySchema,
  effortSchema,
  repoRelativePathSchema,
  redactedArgvSchema,
  runIdSchema,
  sha256Schema,
  taskIdSchema,
  utcTimestampSchema,
} from '../../src/domain/index.js';

const SHA256_HEX = '6cf124c075da213f83cb00ae3e60801a3c3bebfb290bc370814205a58d387738';
const UUID_V4 = '5f0f8f6a-6a0c-4a3a-9d3f-5b7c1a2b3c4d';

describe('SCHEMA_VERSION', () => {
  it('is 1 for every persisted document', () => {
    expect(SCHEMA_VERSION).toBe(1);
  });
});

describe('utcTimestampSchema', () => {
  it.each([
    '2024-05-01T10:00:00Z',
    '2024-05-01T10:00:00.123Z',
    '2024-12-31T23:59:59.123456789Z',
    '2024-02-29T10:00:00Z',
    '2024-02-29T23:59:59.999Z',
  ])('accepts %s', (value) => {
    expect(utcTimestampSchema.parse(value)).toBe(value);
  });

  it.each([
    '2024-05-01T10:00:00+02:00',
    '2024-05-01 10:00:00Z',
    '2024-05-01T10:00:00z',
    '2024-05-01',
    '1714557600000',
    '2024-13-01T10:00:00Z',
    '2024-02-30T10:00:00Z',
    '2024-04-31T10:00:00Z',
    '2023-02-29T10:00:00Z',
  ])('rejects %s', (value) => {
    expect(utcTimestampSchema.safeParse(value).success).toBe(false);
  });
});

describe('sha256Schema', () => {
  it('accepts 64 lowercase hex characters', () => {
    expect(sha256Schema.parse(SHA256_HEX)).toBe(SHA256_HEX);
  });

  it.each([
    SHA256_HEX.toUpperCase(),
    SHA256_HEX.slice(0, 63),
    `${SHA256_HEX}a`,
    'z'.repeat(64),
    '',
  ])('rejects %s', (value) => {
    expect(sha256Schema.safeParse(value).success).toBe(false);
  });
});

describe('taskIdSchema', () => {
  it.each(['T007-domain-schemas', 'a', 'Plan_1-x'])('accepts %s', (value) => {
    expect(taskIdSchema.parse(value)).toBe(value);
  });

  it.each(['1task', '-task', 'has space', 'with.dot', '', 'x'.repeat(65)])(
    'rejects %s',
    (value) => {
      expect(taskIdSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('absolutePathSchema', () => {
  it.each(['/work/omd', 'C:\\repo', 'C:/repo', '\\\\server\\share\\dir'])('accepts %s', (value) => {
    expect(absolutePathSchema.parse(value)).toBe(value);
  });

  it.each(['repo/src', '', './relative', '~/.omd', '/work/omd\u0000'])('rejects %s', (value) => {
    expect(absolutePathSchema.safeParse(value).success).toBe(false);
  });
});

describe('repoRelativePathSchema', () => {
  it.each(['packages/core', 'packages\\core', 'AGENTS.md', '.omd/settings.json'])(
    'accepts %s',
    (value) => {
      expect(repoRelativePathSchema.parse(value)).toBe(value);
    },
  );

  it.each(['/abs/path', 'C:/abs', 'C:relative', 'a//b', 'a/../b', './a', '', 'a\u0000b'])(
    'rejects %s',
    (value) => {
      expect(repoRelativePathSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('redactedArgvSchema', () => {
  it('accepts argv with arguments containing spaces', () => {
    expect(redactedArgvSchema.parse(['pnpm', 'test', '--', 'packages/core', 'a b'])).toHaveLength(
      5,
    );
  });

  it('rejects empty, non-string and shell-flattened argv', () => {
    const invalidArgv: readonly unknown[] = [
      [],
      [''],
      [42],
      ['sh', '-c', 'echo hi\nrm -rf /'],
      ['arg\u0000injected'],
      ['line\rbreak'],
    ];
    for (const value of invalidArgv) {
      expect(redactedArgvSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });
});

describe('runIdSchema', () => {
  it('accepts an RFC 9562 uuid and rejects an opaque id', () => {
    expect(runIdSchema.safeParse(UUID_V4).success).toBe(true);
    expect(runIdSchema.safeParse('run-1').success).toBe(false);
  });
});

describe('role and policy enums', () => {
  it('accepts documented agent roles only', () => {
    expect(agentRoleSchema.safeParse('executor').success).toBe(true);
    expect(agentRoleSchema.safeParse('team-executor').success).toBe(true);
    expect(agentRoleSchema.safeParse('sales').success).toBe(false);
  });

  it('accepts every documented autonomy level', () => {
    for (const level of AUTONOMY_LEVELS) {
      expect(autonomySchema.safeParse(level).success).toBe(true);
    }
    expect(autonomySchema.safeParse('extreme').success).toBe(false);
  });

  it('accepts every documented reasoning effort', () => {
    for (const effort of REASONING_EFFORTS) {
      expect(effortSchema.safeParse(effort).success).toBe(true);
    }
    expect(effortSchema.safeParse('max').success).toBe(false);
  });
});
