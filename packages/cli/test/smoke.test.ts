import { describe, expect, it } from 'vitest';

import { main } from '../src/index.js';

describe('cli package', () => {
  it('returns a non-zero exit for an empty command', async () => {
    await expect(main([])).resolves.toBe(2);
  });
});
