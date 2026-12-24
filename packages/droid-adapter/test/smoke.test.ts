import { describe, expect, it } from 'vitest';

import { ADAPTER_VERSION } from '../src/index.js';

describe('droid adapter package', () => {
  it('exposes the package version', () => {
    expect(ADAPTER_VERSION).toBe('0.0.0');
  });
});
