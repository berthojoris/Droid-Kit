import { describe, expect, it } from 'vitest';

import {
  ReceiptMismatchError,
  agentRecordSchema,
  agentSpecSchema,
  assertPlanReceiptMatches,
  evidenceSchema,
  migrateEvent,
  omdConfigSchema,
  planSchema,
  runSchema,
  taskSchema,
} from '../../src/domain/index.js';
import {
  INVALID_FIXTURES,
  type InvalidFixtureName,
  type ValidFixtureName,
  declaredFixtureFiles,
  declaredValidFixtureFiles,
  fixtureFilesOnDisk,
  loadInvalidFixture,
  loadValidFixture,
} from './fixtures.js';

interface ValidCase {
  readonly name: ValidFixtureName;
  readonly parse: (raw: unknown) => unknown;
}

const migrateEventSucceeds = (raw: unknown): boolean => {
  try {
    migrateEvent(raw);
    return true;
  } catch {
    return false;
  }
};

const planWithReceiptSucceeds = (raw: unknown): boolean => {
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success) return false;
  if (parsed.data.reviewReceipt === undefined) return false;
  try {
    assertPlanReceiptMatches(parsed.data, parsed.data.reviewReceipt);
    return true;
  } catch (error) {
    if (error instanceof ReceiptMismatchError) return false;
    throw error;
  }
};

const VALID_CASES: readonly ValidCase[] = [
  { name: 'run.v1.json', parse: (raw) => runSchema.parse(raw) },
  { name: 'task.v1.json', parse: (raw) => taskSchema.parse(raw) },
  { name: 'evidence.v1.json', parse: (raw) => evidenceSchema.parse(raw) },
  { name: 'plan.v1.json', parse: (raw) => planSchema.parse(raw) },
  { name: 'agent-spec.v1.json', parse: (raw) => agentSpecSchema.parse(raw) },
  { name: 'agent-record.v1.json', parse: (raw) => agentRecordSchema.parse(raw) },
  { name: 'config.v1.json', parse: (raw) => omdConfigSchema.parse(raw) },
  { name: 'event.v1.json', parse: (raw) => migrateEvent(raw) },
  { name: 'event.run-transitioned.v1.json', parse: (raw) => migrateEvent(raw) },
  { name: 'event.v0.json', parse: (raw) => migrateEvent(raw) },
];

interface InvalidCase {
  readonly name: InvalidFixtureName;
  /** Reports whether the payload was accepted; every case must return false. */
  readonly accepts: (raw: unknown) => boolean;
}

const INVALID_CASES: readonly InvalidCase[] = [
  {
    name: 'run.bad-uuid.json',
    accepts: (raw) => runSchema.safeParse(raw).success,
  },
  {
    name: 'run.unknown-key.json',
    accepts: (raw) => runSchema.safeParse(raw).success,
  },
  {
    name: 'task.self-dependency.json',
    accepts: (raw) => taskSchema.safeParse(raw).success,
  },
  {
    name: 'event.bad-timestamp.json',
    accepts: (raw) => migrateEventSucceeds(raw),
  },
  {
    name: 'event.type-payload-mismatch.json',
    accepts: (raw) => migrateEventSucceeds(raw),
  },
  {
    name: 'evidence.bad-digest.json',
    accepts: (raw) => evidenceSchema.safeParse(raw).success,
  },
  {
    name: 'evidence.ended-before-started.json',
    accepts: (raw) => evidenceSchema.safeParse(raw).success,
  },
  {
    name: 'config.max-workers.json',
    accepts: (raw) => omdConfigSchema.safeParse(raw).success,
  },
  {
    name: 'agent-record.unknown-key.json',
    accepts: (raw) => agentRecordSchema.safeParse(raw).success,
  },
  {
    name: 'plan.receipt-mismatch.json',
    accepts: (raw) => planWithReceiptSucceeds(raw),
  },
];

describe('schema fixtures', () => {
  it('has one declared case for every fixture file on disk', () => {
    expect(fixtureFilesOnDisk()).toEqual(declaredFixtureFiles());
  });

  it('declares a case for every invalid fixture name', () => {
    expect(INVALID_CASES.map((entry) => entry.name).sort()).toEqual([...INVALID_FIXTURES].sort());
  });

  it('declares a case for every valid fixture name', () => {
    expect(VALID_CASES.map((entry) => entry.name).sort()).toEqual([...declaredValidFixtureFiles()]);
  });

  describe.each(VALID_CASES)('$name', ({ name, parse }) => {
    it('parses', () => {
      expect(parse(loadValidFixture(name))).toBeDefined();
    });
  });

  describe.each(INVALID_CASES)('$name', ({ name, accepts }) => {
    it('is rejected', () => {
      expect(accepts(loadInvalidFixture(name))).toBe(false);
    });
  });
});
