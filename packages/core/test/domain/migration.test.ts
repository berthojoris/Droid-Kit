import { describe, expect, it } from 'vitest';

import {
  DomainError,
  UnsupportedSchemaVersionError,
  migrateEvent,
  workflowEventSchema,
} from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const v0Event = loadValidFixture('event.v0.json');
const v0Record = v0Event as Record<string, unknown>;
const v1Event = loadValidFixture('event.v1.json');
const v1Record = v1Event as Record<string, unknown>;

describe('migrateEvent', () => {
  it('passes a current v1 event through unchanged', () => {
    const migrated = migrateEvent(v1Event);
    expect(migrated).toEqual(workflowEventSchema.parse(v1Event));
  });

  it('upgrades a v0 event to v1 and renames ts to at', () => {
    const migrated = migrateEvent(v0Event);
    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.at).toBe('2024-05-01T10:02:00Z');
    expect(migrated.revision).toBe(3);
    expect(migrated.actor).toBe('system');
    expect(migrated.type).toBe('run.created');
    expect(Object.hasOwn(migrated, 'ts')).toBe(false);
  });

  it('produces an event that validated payload rules accept', () => {
    expect(workflowEventSchema.safeParse(migrateEvent(v0Event)).success).toBe(true);
  });

  it('rejects an unsupported version with a typed error', () => {
    let error: unknown;
    try {
      migrateEvent({ ...v0Record, schemaVersion: 2 });
    } catch (caught: unknown) {
      error = caught;
    }
    expect(error).toBeInstanceOf(UnsupportedSchemaVersionError);
    if (error instanceof UnsupportedSchemaVersionError) {
      expect(error.code).toBe('unsupported-schema-version');
      expect(error.receivedVersion).toBe(2);
    }
  });

  it('rejects a missing schemaVersion', () => {
    const { schemaVersion, ...withoutVersion } = v1Event as Record<string, unknown>;
    expect(schemaVersion).toBe(1);
    expect(() => migrateEvent(withoutVersion)).toThrow(DomainError);
  });

  it('rejects a non-object document', () => {
    for (const raw of ['event', 42, null, ['event']]) {
      expect(() => migrateEvent(raw)).toThrow(DomainError);
    }
  });

  it('rejects a v0 event without a legacy ts field', () => {
    const { ts, ...withoutTs } = v0Event as Record<string, unknown>;
    expect(ts).toBe('2024-05-01T10:02:00Z');
    expect(() => migrateEvent(withoutTs)).toThrow(DomainError);
  });

  it('rejects a v0 event carrying both at and ts', () => {
    const ambiguous = { ...v0Record, at: '2024-05-01T10:02:00Z' };
    expect(() => migrateEvent(ambiguous)).toThrow(DomainError);
  });

  it('rejects a v0 event with a malformed ts value', () => {
    const malformed = { ...v0Record, ts: '2024-05-01 10:02:00' };
    expect(() => migrateEvent(malformed)).toThrow(DomainError);
  });

  it('rejects a non-string ts value', () => {
    const malformed = { ...v0Record, ts: 1714557720000 };
    expect(() => migrateEvent(malformed)).toThrow(DomainError);
  });

  it('wraps payload validation failures in a typed domain error', () => {
    const invalid = { ...v1Record, type: 'run.completed' };
    expect(() => migrateEvent(invalid)).toThrow(DomainError);
  });
});
