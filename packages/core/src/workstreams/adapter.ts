import { z } from 'zod';

export const workstreamsConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  orgAllowed: z.boolean().default(false),
  remoteConsent: z.boolean().default(false),
  endpoint: z.url().optional(),
});
export type WorkstreamsConfig = z.infer<typeof workstreamsConfigSchema>;

export const workstreamGateDecisionSchema = z.strictObject({
  allowed: z.boolean(),
  status: z.enum(['ready', 'disabled', 'org-denied', 'consent-required', 'experimental']),
  message: z.string(),
});
export type WorkstreamGateDecision = z.infer<typeof workstreamGateDecisionSchema>;

/**
 * Capability and consent gate for optional Factory Workstreams integration.
 * Disabled by default; never falls back to unapproved remote execution.
 */
export const evaluateWorkstreamsGate = (rawConfig: WorkstreamsConfig): WorkstreamGateDecision => {
  const config = workstreamsConfigSchema.parse(rawConfig);
  if (!config.enabled) {
    return workstreamGateDecisionSchema.parse({
      allowed: false,
      status: 'disabled',
      message: 'Workstreams integration is disabled by default; core DroidKit runs locally.',
    });
  }
  if (!config.orgAllowed) {
    return workstreamGateDecisionSchema.parse({
      allowed: false,
      status: 'org-denied',
      message: 'organization policy does not enable Workstreams for this workspace.',
    });
  }
  if (!config.remoteConsent) {
    return workstreamGateDecisionSchema.parse({
      allowed: false,
      status: 'consent-required',
      message:
        'explicit cloud/remote data-sharing and cost consent is required before enabling Workstreams.',
    });
  }
  return workstreamGateDecisionSchema.parse({
    allowed: true,
    status: 'experimental',
    message:
      'Workstreams gate passed (experimental; reconcile after ambiguous starts before retrying).',
  });
};

export interface WorkstreamRemoteResponse {
  readonly status: number;
  readonly body?: unknown;
}

/**
 * Classifies a Workstreams HTTP response without retrying uncertain starts blindly.
 */
export const classifyWorkstreamResponse = (
  response: WorkstreamRemoteResponse,
): {
  readonly status: 'ok' | 'forbidden' | 'reconcile-before-retry' | 'error';
  readonly message: string;
} => {
  if (response.status >= 200 && response.status < 300) {
    return { status: 'ok', message: 'workstream request accepted' };
  }
  if (response.status === 401 || response.status === 403) {
    return {
      status: 'forbidden',
      message: `workstream request denied (HTTP ${String(response.status)}); do not retry without authorization`,
    };
  }
  if (response.status === 408 || response.status === 429 || response.status >= 500) {
    return {
      status: 'reconcile-before-retry',
      message: `ambiguous workstream response (HTTP ${String(response.status)}); list active workstreams before retrying`,
    };
  }
  return {
    status: 'error',
    message: `workstream request failed (HTTP ${String(response.status)})`,
  };
};
