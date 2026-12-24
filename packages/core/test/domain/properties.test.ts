import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DependencyCycleError,
  assertAcyclicDependencies,
  canonicalJson,
  sha256Hex,
} from '../../src/index.js';

const reorderKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reorderKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .reverse()
        .map(([key, nested]) => [key, reorderKeys(nested)]),
    );
  }
  return value;
};

describe('foundation properties', () => {
  it('canonical JSON ignores object key insertion order at every depth', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const shuffled = reorderKeys(value);
        expect(canonicalJson(shuffled)).toBe(canonicalJson(value));
        expect(sha256Hex(canonicalJson(shuffled))).toBe(sha256Hex(canonicalJson(value)));
      }),
      { numRuns: 200, seed: 20_261_224 },
    );
  });

  it('accepts generated dependency chains and rejects a back edge', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.stringMatching(/^T[0-9]{3}$/), { minLength: 2, maxLength: 20 }),
        (ids) => {
          const tasks = ids.map((id, index) => {
            const previous = index === 0 ? undefined : ids[index - 1];
            return { id, dependencies: previous === undefined ? [] : [previous] };
          });
          expect(() => {
            assertAcyclicDependencies(tasks);
          }).not.toThrow();

          const last = ids[ids.length - 1];
          if (last === undefined) throw new Error('generated graph is empty');
          const first = tasks[0];
          if (first === undefined) throw new Error('generated graph has no first task');
          const cyclic = [{ ...first, dependencies: [last] }, ...tasks.slice(1)];
          expect(() => {
            assertAcyclicDependencies(cyclic);
          }).toThrow(DependencyCycleError);
        },
      ),
      { numRuns: 100, seed: 20_261_224 },
    );
  });
});
