import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';

import { z } from 'zod';

import {
  absolutePathSchema,
  evidenceIdSchema,
  evidenceSchema,
  evidenceStatusSchema,
  gitObjectIdSchema,
  nonNegativeIntSchema,
  opaqueIdSchema,
  positiveIntSchema,
  redactedArgvSchema,
  repoRelativePathSchema,
  reviewerSchema,
  runIdSchema,
  sha256Schema,
  taskIdSchema,
  testResultsSchema,
  utcTimestampSchema,
  type Evidence,
  type Reviewer,
} from '../domain/index.js';
import { isPlatformError, nodePathFs, realPathInside, type PathFs } from '../platform/index.js';
import { canonicalJson, sha256Hex, systemClock, type Clock } from '../state/index.js';

import { EvidenceRegistryError } from './errors.js';
import type { EvidenceFs } from './fs-port.js';

export const REVIEW_ROLES = ['reviewer', 'architecture-reviewer'] as const;
export const reviewRoleSchema = z.enum(REVIEW_ROLES);
export type ReviewRole = z.infer<typeof reviewRoleSchema>;

export const REVIEW_VERDICTS = ['approve', 'reject', 'blocked'] as const;
export const reviewVerdictSchema = z.enum(REVIEW_VERDICTS);
export type ReviewVerdict = z.infer<typeof reviewVerdictSchema>;

export const evidenceSourceSchema = z.strictObject({
  revision: positiveIntSchema,
  lastEventHash: sha256Schema,
});
export type EvidenceSource = z.infer<typeof evidenceSourceSchema>;

export const validatedArtifactSchema = z.strictObject({
  path: absolutePathSchema,
  sha256: sha256Schema,
  sizeBytes: nonNegativeIntSchema,
});
export type ValidatedArtifact = z.infer<typeof validatedArtifactSchema>;

const validationRecordBodySchema = z.strictObject({
  schemaVersion: z.literal(1),
  recordId: opaqueIdSchema,
  evidenceId: evidenceIdSchema,
  runId: runIdSchema,
  taskId: taskIdSchema.optional(),
  planRevision: nonNegativeIntSchema,
  sourceRevision: positiveIntSchema,
  sourceHash: sha256Schema,
  repoBase: gitObjectIdSchema,
  resultCommit: gitObjectIdSchema.optional(),
  diffSha: sha256Schema.optional(),
  status: evidenceStatusSchema,
  artifacts: z.array(validatedArtifactSchema).max(256),
  testResults: testResultsSchema.optional(),
  argv: redactedArgvSchema,
  cwd: repoRelativePathSchema,
  startedAt: utcTimestampSchema,
  endedAt: utcTimestampSchema,
  exitCode: z.int().optional(),
  validatedAt: utcTimestampSchema,
  validator: reviewerSchema,
});
type ValidationRecordBody = z.infer<typeof validationRecordBodySchema>;

export const validationRecordSchema = validationRecordBodySchema.extend({
  recordSha256: sha256Schema,
});
export type ValidationRecord = z.infer<typeof validationRecordSchema>;

export const reviewerReceiptSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    receiptId: opaqueIdSchema,
    evidenceId: evidenceIdSchema,
    recordSha256: sha256Schema,
    sourceRevision: positiveIntSchema,
    sourceHash: sha256Schema,
    role: reviewRoleSchema,
    verdict: reviewVerdictSchema,
    reviewer: reviewerSchema,
    author: reviewerSchema,
    reviewedAt: utcTimestampSchema,
  })
  .refine(
    (receipt) =>
      receipt.reviewer.identity !== receipt.author.identity &&
      (receipt.reviewer.sessionId === undefined ||
        receipt.author.sessionId === undefined ||
        receipt.reviewer.sessionId !== receipt.author.sessionId),
    { error: 'a reviewer cannot approve their own evidence', path: ['reviewer'] },
  );
export type ReviewerReceipt = z.infer<typeof reviewerReceiptSchema>;

export interface EvidenceRegistryOptions {
  /** Run directory, normally `.omd/runs/<runId>`; records live under `evidence/`. */
  readonly root: string;
  /** Project root that every declared artifact must resolve inside. */
  readonly artifactRoot: string;
  readonly fs: EvidenceFs;
  readonly pathFs?: PathFs;
  readonly clock?: Clock;
  readonly newRecordId?: () => string;
  readonly newReceiptId?: () => string;
}

export interface RecordEvidenceInput {
  readonly evidence: unknown;
  readonly source: EvidenceSource;
  readonly validator: Reviewer;
}

/** Narrow read contract shared by goal completion and integration gates. */
export interface EvidenceRecordReader {
  readRecord(evidenceId: string, expectedSource?: EvidenceSource): Promise<ValidationRecord>;
}

export interface ReviewInput {
  readonly record: ValidationRecord;
  readonly role: ReviewRole;
  readonly verdict: ReviewVerdict;
  readonly reviewer: Reviewer;
  readonly author: Reviewer;
}

const recordBody = (record: ValidationRecordBody): ValidationRecordBody => ({
  schemaVersion: record.schemaVersion,
  recordId: record.recordId,
  evidenceId: record.evidenceId,
  runId: record.runId,
  planRevision: record.planRevision,
  sourceRevision: record.sourceRevision,
  sourceHash: record.sourceHash,
  repoBase: record.repoBase,
  status: record.status,
  artifacts: [...record.artifacts],
  argv: record.argv,
  cwd: record.cwd,
  startedAt: record.startedAt,
  endedAt: record.endedAt,
  validatedAt: record.validatedAt,
  validator: record.validator,
  ...(record.taskId === undefined ? {} : { taskId: record.taskId }),
  ...(record.resultCommit === undefined ? {} : { resultCommit: record.resultCommit }),
  ...(record.diffSha === undefined ? {} : { diffSha: record.diffSha }),
  ...(record.testResults === undefined ? {} : { testResults: record.testResults }),
  ...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }),
});

const recordHash = (record: ValidationRecordBody): string => sha256Hex(canonicalJson(record));

const describeIssues = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(', ');

const sha256Bytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const parseEvidence = (input: unknown): Evidence => {
  const parsed = evidenceSchema.safeParse(input);
  if (!parsed.success) {
    throw new EvidenceRegistryError(
      'invalid-input',
      `evidence payload is invalid (${describeIssues(parsed.error.issues)})`,
    );
  }
  return parsed.data;
};

const parseEvidenceId = (input: string): string => {
  const parsed = evidenceIdSchema.safeParse(input);
  if (!parsed.success) {
    throw new EvidenceRegistryError('invalid-input', 'evidence id is invalid');
  }
  return parsed.data;
};

const parseReviewer = (input: Reviewer, role: string): Reviewer => {
  const parsed = reviewerSchema.safeParse(input);
  if (!parsed.success) {
    throw new EvidenceRegistryError(
      'invalid-input',
      `${role} identity is invalid (${describeIssues(parsed.error.issues)})`,
    );
  }
  return parsed.data;
};

const parseSource = (input: EvidenceSource): EvidenceSource => {
  const parsed = evidenceSourceSchema.safeParse(input);
  if (!parsed.success) {
    throw new EvidenceRegistryError(
      'invalid-input',
      `evidence source is invalid (${describeIssues(parsed.error.issues)})`,
    );
  }
  return parsed.data;
};

const mapPlatformFailure = (error: unknown, path: string): EvidenceRegistryError => {
  if (isPlatformError(error)) {
    if (error.code === 'realpath-failed') {
      return new EvidenceRegistryError('artifact-missing', `artifact is missing: ${path}`, error);
    }
    return new EvidenceRegistryError(
      'artifact-outside-root',
      `artifact path is outside the allowed root: ${path}`,
      error,
    );
  }
  return new EvidenceRegistryError('artifact-missing', `artifact cannot be read: ${path}`, error);
};

export class EvidenceRegistry {
  private readonly root: string;
  private readonly artifactRoot: string;
  private readonly fs: EvidenceFs;
  private readonly pathFs: PathFs;
  private readonly clock: Clock;
  private readonly newRecordId: () => string;
  private readonly newReceiptId: () => string;

  constructor(options: EvidenceRegistryOptions) {
    if (!isAbsolute(options.root) || !isAbsolute(options.artifactRoot)) {
      throw new EvidenceRegistryError(
        'invalid-input',
        'evidence root and artifact root must be absolute paths',
      );
    }
    this.root = resolve(options.root);
    this.artifactRoot = resolve(options.artifactRoot);
    this.fs = options.fs;
    this.pathFs = options.pathFs ?? nodePathFs;
    this.clock = options.clock ?? systemClock;
    this.newRecordId = options.newRecordId ?? (() => `evr-${randomUUID()}`);
    this.newReceiptId = options.newReceiptId ?? (() => `rvw-${randomUUID()}`);
  }

  get evidenceDirectory(): string {
    return join(this.root, 'evidence');
  }

  recordPath(evidenceId: string): string {
    return join(this.evidenceDirectory, `${parseEvidenceId(evidenceId)}.json`);
  }

  receiptPath(evidenceId: string, role: ReviewRole): string {
    const parsedRole = reviewRoleSchema.safeParse(role);
    if (!parsedRole.success) {
      throw new EvidenceRegistryError('invalid-input', 'review role is invalid');
    }
    return join(this.evidenceDirectory, `${parseEvidenceId(evidenceId)}.${parsedRole.data}.json`);
  }

  async recordEvidence(input: RecordEvidenceInput): Promise<ValidationRecord> {
    const evidence = parseEvidence(input.evidence);
    const source = parseSource(input.source);
    const validator = parseReviewer(input.validator, 'validator');
    const artifacts = await this.validateArtifacts(evidence);

    const body: ValidationRecordBody = {
      schemaVersion: 1,
      recordId: this.newRecordId(),
      evidenceId: evidence.evidenceId,
      runId: evidence.runId,
      planRevision: evidence.planRevision,
      sourceRevision: source.revision,
      sourceHash: source.lastEventHash,
      repoBase: evidence.repoBase,
      status: evidence.status,
      artifacts: [...artifacts],
      argv: evidence.argv,
      cwd: evidence.cwd,
      startedAt: evidence.startedAt,
      endedAt: evidence.endedAt,
      validatedAt: this.clock.now().toISOString(),
      validator,
      ...(evidence.taskId === undefined ? {} : { taskId: evidence.taskId }),
      ...(evidence.resultCommit === undefined ? {} : { resultCommit: evidence.resultCommit }),
      ...(evidence.diffSha === undefined ? {} : { diffSha: evidence.diffSha }),
      ...(evidence.testResults === undefined ? {} : { testResults: evidence.testResults }),
      ...(evidence.exitCode === undefined ? {} : { exitCode: evidence.exitCode }),
    };
    const record: ValidationRecord = {
      ...body,
      recordSha256: recordHash(body),
    };
    const written = await this.writeExclusive(
      this.recordPath(record.evidenceId),
      `${canonicalJson(record)}\n`,
    );
    if (!written)
      throw new EvidenceRegistryError('record-exists', 'evidence record already exists');
    return record;
  }

  async readRecord(evidenceId: string, expectedSource?: EvidenceSource): Promise<ValidationRecord> {
    const path = this.recordPath(evidenceId);
    const bytes = await this.fs.readFile(path);
    if (bytes === undefined) {
      throw new EvidenceRegistryError(
        'record-missing',
        `evidence record is missing: ${evidenceId}`,
      );
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
    } catch {
      throw new EvidenceRegistryError(
        'record-malformed',
        `evidence record is not JSON: ${evidenceId}`,
      );
    }
    const parsed = validationRecordSchema.safeParse(raw);
    if (!parsed.success) {
      throw new EvidenceRegistryError(
        'record-malformed',
        `evidence record is invalid: ${evidenceId}`,
      );
    }
    const record = parsed.data;
    this.validateRecordDigest(record);
    if (expectedSource !== undefined) this.assertFresh(record, expectedSource);
    return record;
  }

  async recordReview(input: ReviewInput): Promise<ReviewerReceipt> {
    this.validateRecordDigest(input.record);
    const role = reviewRoleSchema.safeParse(input.role);
    const verdict = reviewVerdictSchema.safeParse(input.verdict);
    if (!role.success || !verdict.success) {
      throw new EvidenceRegistryError('invalid-input', 'review role or verdict is invalid');
    }
    const reviewer = parseReviewer(input.reviewer, 'reviewer');
    const author = parseReviewer(input.author, 'author');
    this.assertIndependent(input.record, reviewer, author);
    if (verdict.data === 'approve' && input.record.status !== 'pass') {
      throw new EvidenceRegistryError(
        'invalid-verdict',
        'a reviewer cannot approve evidence whose status is not pass',
      );
    }

    const receipt: ReviewerReceipt = {
      schemaVersion: 1,
      receiptId: this.newReceiptId(),
      evidenceId: input.record.evidenceId,
      recordSha256: input.record.recordSha256,
      sourceRevision: input.record.sourceRevision,
      sourceHash: input.record.sourceHash,
      role: role.data,
      verdict: verdict.data,
      reviewer,
      author,
      reviewedAt: this.clock.now().toISOString(),
    };
    const parsed = reviewerReceiptSchema.safeParse(receipt);
    if (!parsed.success) {
      throw new EvidenceRegistryError('self-approval', 'reviewer receipt violates independence');
    }
    const written = await this.writeExclusive(
      this.receiptPath(receipt.evidenceId, receipt.role),
      `${canonicalJson(parsed.data)}\n`,
    );
    if (!written)
      throw new EvidenceRegistryError('record-exists', 'reviewer receipt already exists');
    return parsed.data;
  }

  async readReceipt(evidenceId: string, role: ReviewRole): Promise<ReviewerReceipt> {
    const path = this.receiptPath(evidenceId, role);
    const bytes = await this.fs.readFile(path);
    if (bytes === undefined) {
      throw new EvidenceRegistryError(
        'record-missing',
        `reviewer receipt is missing: ${evidenceId}`,
      );
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
    } catch {
      throw new EvidenceRegistryError(
        'record-malformed',
        `reviewer receipt is not JSON: ${evidenceId}`,
      );
    }
    const parsed = reviewerReceiptSchema.safeParse(raw);
    if (!parsed.success) {
      throw new EvidenceRegistryError(
        'record-malformed',
        `reviewer receipt is invalid: ${evidenceId}`,
      );
    }
    return parsed.data;
  }

  /** Checks a receipt against the exact record bytes and the current journal source. */
  assertReceiptBinding(
    record: ValidationRecord,
    receipt: ReviewerReceipt,
    expectedSource: EvidenceSource,
  ): void {
    this.validateRecordDigest(record);
    this.assertFresh(record, expectedSource);
    if (
      receipt.evidenceId !== record.evidenceId ||
      receipt.recordSha256 !== record.recordSha256 ||
      receipt.sourceRevision !== record.sourceRevision ||
      receipt.sourceHash !== record.sourceHash
    ) {
      throw new EvidenceRegistryError('stale-source', 'reviewer receipt does not bind this record');
    }
    this.assertIndependent(record, receipt.reviewer, receipt.author);
    if (receipt.verdict === 'approve' && record.status !== 'pass') {
      throw new EvidenceRegistryError('invalid-verdict', 'approval requires a passing record');
    }
  }

  /** Rejects a record produced against a different journal head. */
  assertFresh(record: ValidationRecord, expectedSource: EvidenceSource): void {
    this.validateRecordDigest(record);
    const source = parseSource(expectedSource);
    if (record.sourceRevision !== source.revision || record.sourceHash !== source.lastEventHash) {
      throw new EvidenceRegistryError(
        'stale-source',
        `evidence ${record.evidenceId} is bound to revision ${String(record.sourceRevision)}, not ${String(source.revision)}`,
      );
    }
  }

  private validateRecordDigest(record: ValidationRecord): void {
    if (recordHash(recordBody(record)) !== record.recordSha256) {
      throw new EvidenceRegistryError('record-tampered', 'evidence record digest does not match');
    }
  }

  private assertIndependent(record: ValidationRecord, reviewer: Reviewer, author: Reviewer): void {
    if (
      reviewer.identity === author.identity ||
      reviewer.identity === record.validator.identity ||
      (reviewer.sessionId !== undefined &&
        (reviewer.sessionId === author.sessionId ||
          reviewer.sessionId === record.validator.sessionId))
    ) {
      throw new EvidenceRegistryError(
        'self-approval',
        'a reviewer cannot review their own evidence',
      );
    }
  }

  private async validateArtifacts(evidence: Evidence): Promise<readonly ValidatedArtifact[]> {
    const declaredByPath = new Map<string, Evidence['artifacts'][number]>();
    for (const artifact of evidence.artifacts) {
      if (declaredByPath.has(artifact.path)) {
        throw new EvidenceRegistryError(
          'duplicate-artifact',
          `artifact is declared more than once: ${artifact.path}`,
        );
      }
      declaredByPath.set(artifact.path, artifact);
    }

    const verified: ValidatedArtifact[] = [];
    for (const artifact of evidence.artifacts) {
      let canonical: string;
      try {
        canonical = await realPathInside(this.artifactRoot, artifact.path, this.pathFs);
      } catch (error) {
        throw mapPlatformFailure(error, artifact.path);
      }
      const bytes = await this.fs.readFile(canonical);
      if (bytes === undefined) {
        throw new EvidenceRegistryError(
          'artifact-missing',
          `artifact is missing: ${artifact.path}`,
        );
      }
      const sha256 = sha256Bytes(bytes);
      if (sha256 !== artifact.sha256) {
        throw new EvidenceRegistryError(
          'artifact-mismatch',
          `artifact digest does not match: ${artifact.path}`,
        );
      }
      if (artifact.sizeBytes !== undefined && artifact.sizeBytes !== bytes.byteLength) {
        throw new EvidenceRegistryError(
          'artifact-mismatch',
          `artifact size does not match: ${artifact.path}`,
        );
      }
      verified.push({ path: artifact.path, sha256, sizeBytes: bytes.byteLength });
    }
    if (verified.length !== declaredByPath.size) {
      throw new EvidenceRegistryError('artifact-list-mismatch', 'artifact list is incomplete');
    }
    return verified.sort((left, right) => left.path.localeCompare(right.path));
  }

  private async writeExclusive(path: string, contents: string): Promise<boolean> {
    try {
      await this.fs.mkdir(this.evidenceDirectory);
      return await this.fs.writeExclusive(path, contents);
    } catch (error) {
      if (error instanceof EvidenceRegistryError) throw error;
      throw new EvidenceRegistryError('io', `cannot persist evidence file: ${path}`, error);
    }
  }
}
