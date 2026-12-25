import { describe, expect, it } from 'vitest';

import { selectDroidBackend } from '../src/backend-select.js';

describe('selectDroidBackend', () => {
  it('defaults to exec backend using native droid login when FACTORY_API_KEY is unset', () => {
    const result = selectDroidBackend({ env: {} });
    expect(result.backend).toBe('exec');
    expect(result.authSource).toBe('droid-login');
    expect(result.ready).toBe(true);
    expect(result.requiresFactoryApiKey).toBe(false);
    expect(result.promptRequired).toBe(false);
  });

  it('selects sdk backend when FACTORY_API_KEY is present without leaking the key', () => {
    const secret = 'fk-secret-never-leak-123456';
    const result = selectDroidBackend({ env: { FACTORY_API_KEY: secret } });
    expect(result.backend).toBe('sdk');
    expect(result.authSource).toBe('factory-api-key');
    expect(result.ready).toBe(true);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('returns promptRequired when sdk backend is explicitly requested without FACTORY_API_KEY', () => {
    const result = selectDroidBackend({ preference: 'sdk', env: {} });
    expect(result.backend).toBe('sdk');
    expect(result.authSource).toBe('missing');
    expect(result.ready).toBe(false);
    expect(result.requiresFactoryApiKey).toBe(true);
    expect(result.promptRequired).toBe(true);
  });

  it('always allows explicit exec backend regardless of FACTORY_API_KEY', () => {
    const result = selectDroidBackend({ preference: 'exec', env: { FACTORY_API_KEY: 'abc' } });
    expect(result.backend).toBe('exec');
    expect(result.authSource).toBe('droid-login');
    expect(result.requiresFactoryApiKey).toBe(false);
  });
});
