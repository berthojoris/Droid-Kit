import { describe, expect, it } from 'vitest';

import {
  DependencyCycleError,
  DomainError,
  MissingDependencyError,
  TASK_STATUSES,
  type TaskDependencyGraphNode,
  assertAcyclicDependencies,
  taskSchema,
} from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const task = taskSchema.parse(loadValidFixture('task.v1.json'));

const node = (id: string, dependencies: readonly string[]): TaskDependencyGraphNode => ({
  id,
  dependencies,
});

describe('taskSchema', () => {
  it('accepts the v1 fixture', () => {
    expect(task.schemaVersion).toBe(1);
    expect(task.dependencies).toEqual(['T006-scaffold']);
    expect(task.lease?.fencingToken).toBe(3);
  });

  it('accepts every documented task status', () => {
    for (const status of TASK_STATUSES) {
      expect(taskSchema.safeParse({ ...task, status }).success).toBe(true);
    }
  });

  it('rejects an undocumented status', () => {
    expect(taskSchema.safeParse({ ...task, status: 'done' }).success).toBe(false);
  });

  it('rejects a dependency on itself', () => {
    expect(
      taskSchema.safeParse({ ...task, dependencies: ['T006-scaffold', 'T007-domain-schemas'] })
        .success,
    ).toBe(false);
  });

  it('rejects duplicate dependencies', () => {
    expect(
      taskSchema.safeParse({ ...task, dependencies: ['T006-scaffold', 'T006-scaffold'] }).success,
    ).toBe(false);
  });

  it('rejects duplicate write paths', () => {
    expect(
      taskSchema.safeParse({ ...task, writePaths: ['packages/core', 'packages/core'] }).success,
    ).toBe(false);
  });

  it('rejects an absolute write path', () => {
    expect(taskSchema.safeParse({ ...task, writePaths: ['/etc/passwd'] }).success).toBe(false);
  });

  it('rejects attempts beyond maxAttempts', () => {
    expect(taskSchema.safeParse({ ...task, attempts: 3, maxAttempts: 2 }).success).toBe(false);
  });

  it('rejects a lease without a fencing token', () => {
    expect(
      taskSchema.safeParse({
        ...task,
        lease: { owner: 'agent-7f3a', expiresAt: '2024-05-01T10:40:00Z' },
      }).success,
    ).toBe(false);
  });

  it('rejects unknown keys', () => {
    expect(taskSchema.safeParse({ ...task, ownerPid: 4312 }).success).toBe(false);
  });

  it('rejects updatedAt earlier than createdAt', () => {
    expect(taskSchema.safeParse({ ...task, updatedAt: '2024-05-01T10:00:00Z' }).success).toBe(
      false,
    );
  });
});

describe('assertAcyclicDependencies', () => {
  it('accepts a diamond dependency graph', () => {
    expect(() => {
      assertAcyclicDependencies([
        node('T1', []),
        node('T2', ['T1']),
        node('T3', ['T1']),
        node('T4', ['T2', 'T3']),
      ]);
    }).not.toThrow();
  });

  it('rejects a direct cycle and reports the path', () => {
    let error: unknown;
    try {
      assertAcyclicDependencies([node('T1', ['T2']), node('T2', ['T1'])]);
    } catch (caught: unknown) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DependencyCycleError);
    if (error instanceof DependencyCycleError) {
      expect(error.code).toBe('dependency-cycle');
      expect(error.cycle).toEqual(['T1', 'T2', 'T1']);
    }
  });

  it('rejects an indirect cycle', () => {
    expect(() => {
      assertAcyclicDependencies([node('T1', ['T3']), node('T2', ['T1']), node('T3', ['T2'])]);
    }).toThrow(DependencyCycleError);
  });

  it('rejects a self-dependency even without the task schema checks', () => {
    expect(() => {
      assertAcyclicDependencies([node('T1', ['T1'])]);
    }).toThrow(DependencyCycleError);
  });

  it('rejects a dependency on an unknown task', () => {
    expect(() => {
      assertAcyclicDependencies([node('T1', ['T9'])]);
    }).toThrow(MissingDependencyError);
  });

  it('rejects duplicate task ids', () => {
    expect(() => {
      assertAcyclicDependencies([node('T1', []), node('T1', [])]);
    }).toThrow(DomainError);
  });
});
