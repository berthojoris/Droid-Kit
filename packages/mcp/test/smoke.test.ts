import { describe, expect, it } from 'vitest';

import { MCP_PACKAGE_VERSION } from '../src/index.js';

describe('mcp package', () => {
  it('exposes the package version', () => {
    expect(MCP_PACKAGE_VERSION).toBe('0.0.0');
  });
});
