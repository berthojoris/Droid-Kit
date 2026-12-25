import { describe, expect, it } from 'vitest';

import {
  assertPathInside,
  containsLikelySecret,
  evaluateAdvisorRequest,
  evaluateGitAction,
  redactSensitiveText,
  validateSparkshellRequest,
  validateWikiEntryForWrite,
} from '@droidkit/core';

describe('T060 threat and security contract tests', () => {
  it('blocks shell wrapper injection in sparkshell', () => {
    expect(
      validateSparkshellRequest({
        argv: ['bash', '-c', 'rm -rf /'],
        maxOutputBytes: 4096,
        timeoutMs: 5000,
      }).valid,
    ).toBe(false);
    expect(
      validateSparkshellRequest({
        argv: ['cmd', '/c', 'dir'],
        maxOutputBytes: 4096,
        timeoutMs: 5000,
      }).valid,
    ).toBe(false);
    expect(
      validateSparkshellRequest({
        argv: ['powershell', '-Command', 'Get-Process'],
        maxOutputBytes: 4096,
        timeoutMs: 5000,
      }).valid,
    ).toBe(false);
    expect(
      validateSparkshellRequest({
        argv: ['git', 'status\0bad'],
        maxOutputBytes: 4096,
        timeoutMs: 5000,
      }).valid,
    ).toBe(false);
  });

  it('rejects path escape on Windows and POSIX forms', () => {
    expect(() => {
      assertPathInside('C:\\repo\\root', 'C:\\repo\\root2\\file');
    }).toThrow();
    expect(() => {
      assertPathInside('/repo/root', '/repo/root/../secret');
    }).toThrow();
    expect(() => {
      assertPathInside('/repo/root', 'C:\\repo\\root\\file');
    }).toThrow();
  });

  it('redacts credentials and refuses secret capture in wiki and advisors', () => {
    const leaky = 'OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwx';
    expect(containsLikelySecret(leaky)).toBe(true);
    expect(redactSensitiveText(leaky)).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(() =>
      validateWikiEntryForWrite({
        slug: 'bad-note',
        title: 'Bad',
        tags: [],
        source: 'local',
        body: leaky,
        updatedAt: '2026-12-25T08:00:00.000Z',
      }),
    ).toThrow();
    expect(
      evaluateAdvisorRequest(
        {
          provider: 'gemini',
          prompt: leaky,
          scopePaths: [],
          optIn: true,
          dataSharingConsent: true,
          timeoutMs: 5000,
        },
        { provider: 'gemini', available: true },
      ).code,
    ).toBe('secret-detected');
  });

  it('refuses force-push and reset-hard on protected branches', () => {
    expect(
      evaluateGitAction({
        action: 'force-push',
        branch: 'main',
        files: [],
        unownedDirtyFiles: [],
        protectedBranches: ['main', 'master'],
        explicitApproval: true,
        approvedBy: 'user',
      }).allowed,
    ).toBe(false);
    expect(
      evaluateGitAction({
        action: 'reset-hard',
        branch: 'master',
        files: [],
        unownedDirtyFiles: [],
        protectedBranches: ['main', 'master'],
        explicitApproval: true,
        approvedBy: 'user',
      }).allowed,
    ).toBe(false);
  });
});
