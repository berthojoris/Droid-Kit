import { describe, expect, it } from 'vitest';

import {
  buildSessionTimeline,
  classifyWorkstreamResponse,
  compareTimelines,
  containsLikelySecret,
  evaluateAdvisorRequest,
  evaluateAutoresearchRound,
  evaluateGitAction,
  evaluateNotificationDelivery,
  evaluateVisualIteration,
  evaluateWorkstreamsGate,
  exportSanitizedSessions,
  lintWikiEntries,
  lookupLegacySurface,
  parseTypeScriptDiagnostics,
  redactSensitiveText,
  renderHud,
  resolveCodeGraphMode,
  scanSupervisionRuns,
  searchSessionEvents,
  searchWikiEntries,
  summarizeSessionFriction,
  summarizeSessionUsage,
  validateOwnedSkillName,
  validateSparkshellRequest,
  validateWikiEntryForWrite,
} from '../../src/index.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const NOW = '2026-12-25T08:00:00.000Z';

describe('M5–M7 extension modules', () => {
  it('T041 visual ralph enforces consent, viewport, calibration and semantic/a11y checks', () => {
    const baseRef = {
      referenceId: 'ref-1',
      sourceKind: 'mockup' as const,
      owner: 'design',
      approved: true,
      approvedBy: 'owner-1',
      approvedAt: NOW,
      sha256: HASH_A,
      viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
      interactionStates: ['default'],
      masks: [],
    };
    const threshold = {
      maxPixelDiffRatio: 0.05,
      calibratedFromRuns: 3,
      calibrationMaxNoise: 0.01,
      requireSemanticChecks: true,
      requireAccessibilityChecks: true,
    };
    const measurement = {
      candidateSha256: HASH_B,
      referenceSha256: HASH_A,
      viewport: baseRef.viewport,
      mismatchedPixels: 100,
      totalPixels: 10000,
      diffRatio: 0.01,
      maskedPixels: 0,
      commitSha: 'abcdef123',
      measuredAt: NOW,
    };

    expect(
      evaluateVisualIteration({
        reference: { ...baseRef, approved: false },
        threshold,
        iteration: 1,
        measurement,
        semanticChecks: [],
        evaluatedAt: NOW,
      }).verdict,
    ).toBe('blocked');

    expect(
      evaluateVisualIteration({
        reference: baseRef,
        threshold,
        iteration: 1,
        measurement,
        semanticChecks: [{ id: 'layout-1', kind: 'layout', passed: true }],
        evaluatedAt: NOW,
      }).verdict,
    ).toBe('blocked');

    expect(
      evaluateVisualIteration({
        reference: baseRef,
        threshold,
        iteration: 1,
        measurement,
        semanticChecks: [
          { id: 'layout-1', kind: 'layout', passed: true },
          { id: 'kb-1', kind: 'keyboard', passed: true },
        ],
        evaluatedAt: NOW,
      }).verdict,
    ).toBe('pass');
  });

  it('T043 autoresearch rejects self-certification, missing citations and unknown validators', () => {
    const contract = {
      researchId: 'res-1',
      question: 'What is the safest retry policy?',
      deliverablePath: '.dk/research/res-1.md',
      validatorMode: 'architect' as const,
      authorId: 'author-1',
      maxRounds: 3,
      requirePrimaryCitation: true,
    };
    const citations = [
      {
        id: 'c1',
        url: 'https://docs.example.com/spec',
        title: 'Official spec',
        contentSha256: HASH_A,
        accessedAt: NOW,
        primary: true,
      },
    ];

    expect(
      evaluateAutoresearchRound({
        contract,
        round: 1,
        artifactSha256: HASH_C,
        citations,
        validatorVerdict: {
          mode: 'architect',
          status: 'pass',
          validatorId: 'author-1',
          artifactSha256: HASH_C,
          summary: 'self approve',
          checkedAt: NOW,
        },
        evaluatedAt: NOW,
      }).verdict,
    ).toBe('blocked');

    expect(
      evaluateAutoresearchRound({
        contract,
        round: 1,
        artifactSha256: HASH_C,
        citations,
        validatorVerdict: {
          mode: 'architect',
          status: 'pass',
          validatorId: 'architect-2',
          artifactSha256: HASH_C,
          summary: 'verified independently',
          checkedAt: NOW,
        },
        evaluatedAt: NOW,
      }).verdict,
    ).toBe('pass');
  });

  it('T044 git-master preserves unowned dirty files and gates rewrites/pushes', () => {
    expect(
      evaluateGitAction({
        action: 'status',
        files: [],
        unownedDirtyFiles: [],
        protectedBranches: ['main'],
        explicitApproval: false,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateGitAction({
        action: 'push',
        branch: 'main',
        files: [],
        unownedDirtyFiles: [],
        protectedBranches: ['main'],
        explicitApproval: false,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateGitAction({
        action: 'commit',
        files: ['a.ts'],
        unownedDirtyFiles: ['a.ts'],
        commitMessage: 'fix',
        protectedBranches: ['main'],
        explicitApproval: false,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateGitAction({
        action: 'commit',
        files: ['b.ts'],
        unownedDirtyFiles: ['a.ts'],
        commitMessage: 'fix',
        protectedBranches: ['main'],
        explicitApproval: false,
      }).allowed,
    ).toBe(true);
  });

  it('T045 ask advisor enforces opt-in, consent, CLI presence and secret detection', () => {
    expect(
      evaluateAdvisorRequest(
        {
          provider: 'claude',
          prompt: 'hello',
          scopePaths: [],
          optIn: false,
          dataSharingConsent: true,
          timeoutMs: 5000,
        },
        { provider: 'claude', available: true },
      ).code,
    ).toBe('opt-in-required');
    expect(
      evaluateAdvisorRequest(
        {
          provider: 'claude',
          prompt: 'api_key=sk-1234567890abcdef12345',
          scopePaths: [],
          optIn: true,
          dataSharingConsent: true,
          timeoutMs: 5000,
        },
        { provider: 'claude', available: true },
      ).code,
    ).toBe('secret-detected');
    expect(containsLikelySecret('ghp_123456789012345678901234')).toBe(true);
    expect(redactSensitiveText('token=abcdefghij123456')).toContain('[REDACTED]');
  });

  it('T048 & T049 session observability and timeline analytics report unknown/partial coverage', () => {
    const events = [
      {
        eventId: '1',
        sessionId: 's1',
        kind: 'tool-call' as const,
        callId: 'c1',
        toolId: 'Read',
        summary: 'read api_key=SECRETVALUE123',
        status: 'ok' as const,
        at: '2026-12-25T08:00:00.000Z',
      },
      {
        eventId: '2',
        sessionId: 's1',
        kind: 'tool-result' as const,
        callId: 'c1',
        toolId: 'Read',
        summary: 'done',
        status: 'ok' as const,
        at: '2026-12-25T08:00:02.000Z',
      },
      {
        eventId: '3',
        sessionId: 's1',
        kind: 'usage' as const,
        summary: 'usage',
        status: 'ok' as const,
        tokensInput: 100,
        tokensOutput: 50,
        at: '2026-12-25T08:00:03.000Z',
      },
      {
        eventId: '4',
        sessionId: 's2',
        kind: 'permission-denied' as const,
        summary: 'denied',
        status: 'denied' as const,
        at: '2026-12-25T08:00:04.000Z',
      },
    ];
    expect(searchSessionEvents(events, 'read')[0]?.summary).toContain('[REDACTED]');
    expect(exportSanitizedSessions(events)).not.toContain('SECRETVALUE123');
    const usage = summarizeSessionUsage(events);
    expect(usage.coverage).toBe('partial');
    expect(usage.missingUsageSessions).toBe(1);
    expect(summarizeSessionFriction(events).deniedCalls).toBe(1);

    const timeline = buildSessionTimeline(events);
    expect(timeline.coverage).toBe('complete');
    expect(timeline.totalToolUnionMs).toBe(2000);
    expect(compareTimelines(timeline, timeline, 0.1).regressed).toBe(false);
  });

  it('T050 & T051 supervision scopes to project root and HUD renders read-only text', () => {
    const report = scanSupervisionRuns(
      '/repo/a',
      [
        {
          runId: 'r1',
          projectRoot: '/repo/a',
          status: 'blocked',
          lockHeld: false,
          pendingTasks: 1,
          summary: 'needs key',
        },
        {
          runId: 'r2',
          projectRoot: '/repo/b',
          status: 'failed',
          lockHeld: false,
          pendingTasks: 0,
          summary: 'secret leak',
        },
      ],
      { now: NOW },
    );
    expect(report.runCount).toBe(1);
    expect(report.findings[0]?.runId).toBe('r1');
    const hud = renderHud(
      {
        runId: 'r1',
        status: 'blocked',
        activeWorkers: 0,
        pendingTasks: 1,
        completedTasks: 2,
        elapsedSeconds: 30,
        freshness: 'fresh',
        observedAt: NOW,
        costCoverage: 'unknown',
      },
      'full',
    );
    expect(hud).toContain('DroidKit HUD (full)');
    expect(hud).toContain('cost-coverage: unknown');
  });

  it('T052, T053, T054 cover wiki secrets/links, notification dedupe and sparkshell/tsc', () => {
    const entry = validateWikiEntryForWrite({
      slug: 'architecture',
      title: 'Architecture Notes',
      tags: ['core'],
      source: 'local',
      body: 'See [[missing-page]] for details.',
      updatedAt: NOW,
    });
    expect(searchWikiEntries([entry], 'notes')).toHaveLength(1);
    expect(lintWikiEntries([entry])[0]?.code).toBe('broken-link');
    expect(validateOwnedSkillName('cancel').valid).toBe(false);
    expect(validateOwnedSkillName('dk-custom').valid).toBe(true);

    const notifEvent = {
      eventId: 'e1',
      runId: 'r1',
      kind: 'run-completed' as const,
      summary: 'ok',
      at: NOW,
    };
    expect(
      evaluateNotificationDelivery(
        {
          enabled: false,
          channel: 'webhook',
          maxRetries: 2,
          timeoutMs: 5000,
          rateLimitPerMinute: 10,
        },
        notifEvent,
        { seenEventIds: new Set(), recentDeliveryTimestampsMs: [], nowMs: Date.now() },
      ).status,
    ).toBe('disabled');
    expect(
      evaluateNotificationDelivery(
        {
          enabled: true,
          channel: 'discord',
          secretEnvRef: 'DISCORD_WEBHOOK',
          maxRetries: 2,
          timeoutMs: 5000,
          rateLimitPerMinute: 10,
        },
        notifEvent,
        { seenEventIds: new Set(['e1']), recentDeliveryTimestampsMs: [], nowMs: Date.now() },
      ).status,
    ).toBe('duplicate');

    expect(
      validateSparkshellRequest({
        argv: ['sh', '-c', 'echo hi'],
        maxOutputBytes: 4096,
        timeoutMs: 5000,
      }).valid,
    ).toBe(false);
    expect(
      validateSparkshellRequest({ argv: ['git', 'status'], maxOutputBytes: 4096, timeoutMs: 5000 })
        .valid,
    ).toBe(true);
    const diag = parseTypeScriptDiagnostics('src/a.ts(10,2): error TS2322: bad type', 2);
    expect(diag.kind).toBe('diagnostics');
    expect(diag.errorCount).toBe(1);
    expect(resolveCodeGraphMode(undefined)).toBe('off');
  });

  it('T056 & T057 cover legacy migration catalog and Workstreams gating', () => {
    expect(lookupLegacySurface('ralph')?.replacement).toBe('/dk-ultragoal');
    expect(lookupLegacySurface('visual-verdict')?.status).toBe('retired');
    expect(
      evaluateWorkstreamsGate({ enabled: false, orgAllowed: true, remoteConsent: true }).status,
    ).toBe('disabled');
    expect(
      evaluateWorkstreamsGate({ enabled: true, orgAllowed: true, remoteConsent: true }).status,
    ).toBe('experimental');
    expect(classifyWorkstreamResponse({ status: 403 }).status).toBe('forbidden');
    expect(classifyWorkstreamResponse({ status: 503 }).status).toBe('reconcile-before-retry');
  });
});
