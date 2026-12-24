import { describe, expect, it } from 'vitest';

import {
  JournalError,
  canonicalJson,
  eventContent,
  eventContentHash,
  sha256Hex,
  workflowEventSchema,
  type WorkflowEvent,
} from '../../src/index.js';

import { AT, RUN_ID } from './helpers.js';

const PREV_HASH = 'a'.repeat(64);

const event = (overrides: Record<string, unknown> = {}): WorkflowEvent =>
  workflowEventSchema.parse({
    schemaVersion: 1,
    eventId: '11111111-2222-4333-8444-555555555555',
    runId: RUN_ID,
    revision: 1,
    at: AT,
    actor: 'leader',
    type: 'run.transitioned',
    payload: { from: 'created', to: 'clarifying' },
    ...overrides,
  });

describe('canonicalJson', () => {
  it('sorts object keys recursively and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, 1] } })).toBe('{"a":{"c":[3,1],"d":2},"b":1}');
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalJson({ list: [{ z: 1, y: 2 }] })).toBe('{"list":[{"y":2,"z":1}]}');
  });

  it('is independent of key insertion order', () => {
    const first = { alpha: 1, beta: { gamma: 2, delta: 3 } };
    const second = { beta: { delta: 3, gamma: 2 }, alpha: 1 };
    expect(canonicalJson(first)).toBe(canonicalJson(second));
  });

  it('escapes strings and keeps JSON primitives literal', () => {
    expect(canonicalJson('a"b')).toBe('"a\\"b"');
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson(0)).toBe('0');
    expect(canonicalJson(-1.5)).toBe('-1.5');
  });

  it('drops undefined object members but refuses undefined values elsewhere', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(() => canonicalJson(undefined)).toThrow(JournalError);
    expect(() => canonicalJson([undefined])).toThrow(JournalError);
  });

  it('refuses values that cannot be hashed deterministically', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, () => 1, 1n, Symbol('x')]) {
      expect(() => canonicalJson(value)).toThrow(JournalError);
    }
  });
});

describe('eventContentHash', () => {
  it('matches a stable digest of the canonical form', () => {
    expect(sha256Hex('{"a":1}')).toBe(
      '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862',
    );
    expect(canonicalJson({ a: { d: 2, c: [3, 1] }, b: 1 })).toBe('{"a":{"c":[3,1],"d":2},"b":1}');
  });

  it('hashes the event without its prevHash field', () => {
    const plain = event();
    const chained = event({ prevHash: PREV_HASH });

    expect(eventContentHash(plain)).toBe(eventContentHash(chained));
    expect(eventContentHash(plain)).toBe(sha256Hex(canonicalJson(eventContent(plain))));
    expect(eventContent(plain)).not.toHaveProperty('prevHash');
  });

  it('changes when any other envelope field changes', () => {
    const base = eventContentHash(event());
    const variants = [
      event({ revision: 2 }),
      event({ at: '2024-05-01T10:00:01.000Z' }),
      event({ actor: 'system' }),
      event({ payload: { from: 'clarifying', to: 'planning' } }),
    ];

    for (const variant of variants) {
      expect(eventContentHash(variant)).not.toBe(base);
    }
  });

  it('is stable across reconstructions of the same event', () => {
    expect(eventContentHash(event())).toBe(eventContentHash(event()));
  });
});
