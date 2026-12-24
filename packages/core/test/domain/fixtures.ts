import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_ROOT = fileURLToPath(new URL('../fixtures/schema/', import.meta.url));

export const VALID_FIXTURES = [
  'agent-record.v1.json',
  'agent-spec.v1.json',
  'config.v1.json',
  'event.run-transitioned.v1.json',
  'event.v0.json',
  'event.v1.json',
  'evidence.v1.json',
  'plan.v1.json',
  'run.v1.json',
  'task.v1.json',
] as const;

export const INVALID_FIXTURES = [
  'agent-record.unknown-key.json',
  'config.max-workers.json',
  'event.bad-timestamp.json',
  'event.type-payload-mismatch.json',
  'evidence.bad-digest.json',
  'evidence.ended-before-started.json',
  'plan.receipt-mismatch.json',
  'run.bad-uuid.json',
  'run.unknown-key.json',
  'task.self-dependency.json',
] as const;

export type ValidFixtureName = (typeof VALID_FIXTURES)[number];
export type InvalidFixtureName = (typeof INVALID_FIXTURES)[number];

const readFixture = (relativePath: string): unknown => {
  const text = readFileSync(join(FIXTURE_ROOT, relativePath), 'utf8');
  return JSON.parse(text) as unknown;
};

export const loadValidFixture = (name: ValidFixtureName): unknown => readFixture(name);

export const loadInvalidFixture = (name: InvalidFixtureName): unknown =>
  readFixture(join('invalid', name));

export const declaredValidFixtureFiles = (): readonly string[] => [...VALID_FIXTURES].sort();

export const declaredFixtureFiles = (): readonly string[] =>
  [...VALID_FIXTURES, ...INVALID_FIXTURES.map((name) => join('invalid', name))].sort();

export const fixtureFilesOnDisk = (): readonly string[] => {
  const found: string[] = [];
  for (const entry of readdirSync(FIXTURE_ROOT, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      for (const nested of readdirSync(join(FIXTURE_ROOT, entry.name))) {
        found.push(join(entry.name, nested));
      }
    } else {
      found.push(entry.name);
    }
  }
  return found.sort();
};
