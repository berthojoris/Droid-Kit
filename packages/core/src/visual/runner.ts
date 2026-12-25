export interface VisualCaptureProbeResult {
  readonly available: boolean;
  readonly status: 'ready' | 'blocked';
  readonly message: string;
}

/**
 * Probes whether optional Playwright browser automation is installed without making it a
 * mandatory dependency or mutating the lockfile.
 */
const defaultPlaywrightLoader = async (): Promise<unknown> => {
  const moduleName: string = 'playwright';
  return import(moduleName);
};

export const probePlaywrightAvailability = async (
  loader: () => Promise<unknown> = defaultPlaywrightLoader,
): Promise<VisualCaptureProbeResult> => {
  try {
    await loader();
    return {
      available: true,
      status: 'ready',
      message: 'Playwright is available for live screenshot capture.',
    };
  } catch {
    return {
      available: false,
      status: 'blocked',
      message:
        'Optional Playwright dependency is not installed. Install Playwright explicitly to enable live screenshot capture; core Visual Ralph evaluation remains available offline.',
    };
  }
};
