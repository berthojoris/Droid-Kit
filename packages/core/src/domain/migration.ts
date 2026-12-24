import { z } from 'zod';

import { DomainError, UnsupportedSchemaVersionError } from './errors.js';
import { type WorkflowEvent, workflowEventSchema } from './event.js';
import { SCHEMA_VERSION } from './primitives.js';

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Pre-release events used `ts` for the timestamp and had no hash chain. Upgrading renames the
 * field and stamps the current version, nothing else; a document carrying both fields is
 * ambiguous and rejected.
 */
const upgradeEventFromV0 = (raw: Record<string, unknown>): Record<string, unknown> => {
  const { ts, ...rest } = raw;
  if (ts === undefined) {
    throw new DomainError('invalid-input', 'v0 event is missing the legacy "ts" field');
  }
  if (typeof ts !== 'string') {
    throw new DomainError('invalid-input', 'v0 event field "ts" must be a string');
  }
  if (rest['at'] !== undefined) {
    throw new DomainError('invalid-input', 'v0 event must not carry both "at" and "ts"');
  }
  return { ...rest, schemaVersion: SCHEMA_VERSION, at: ts };
};

/**
 * Reads a journal event at any supported schema version. Freshly written events pass through
 * the current schema unchanged; v0 events are upgraded in memory before validation.
 */
export const migrateEvent = (raw: unknown): WorkflowEvent => {
  if (!isJsonObject(raw)) {
    throw new DomainError('invalid-input', 'event must be a JSON object');
  }

  const version = raw['schemaVersion'];
  let candidate: Record<string, unknown>;
  if (version === undefined) {
    throw new DomainError('invalid-input', 'event is missing the schemaVersion field');
  } else if (version === SCHEMA_VERSION) {
    candidate = raw;
  } else if (version === 0) {
    candidate = upgradeEventFromV0(raw);
  } else {
    throw new UnsupportedSchemaVersionError(version);
  }

  const parsed = workflowEventSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new DomainError('invalid-input', `invalid event: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
};
