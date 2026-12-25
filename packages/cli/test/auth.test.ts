import { describe, expect, it } from 'vitest';

import { run } from '../src/index.js';

const createIo = () => {
  let out = '';
  let err = '';
  return {
    io: {
      writeOut: (text: string) => {
        out += text;
      },
      writeErr: (text: string) => {
        err += text;
      },
    },
    getOut: () => out,
    getErr: () => err,
  };
};

describe('dk auth and doctor backend selection', () => {
  it('reports exec/droid-login as ready with no FACTORY_API_KEY required', async () => {
    const prev = process.env['FACTORY_API_KEY'];
    delete process.env['FACTORY_API_KEY'];
    try {
      const { io, getOut } = createIo();
      const code = await run(['auth', '--json'], io);
      expect(code).toBe(0);
      const parsed = JSON.parse(getOut()) as Record<string, unknown>;
      expect(parsed['backend']).toBe('exec');
      expect(parsed['authSource']).toBe('droid-login');
      expect(parsed['requiresFactoryApiKey']).toBe(false);
    } finally {
      if (prev !== undefined) process.env['FACTORY_API_KEY'] = prev;
    }
  });

  it('returns exit 3 and guidance when --backend sdk is requested without FACTORY_API_KEY', async () => {
    const prev = process.env['FACTORY_API_KEY'];
    delete process.env['FACTORY_API_KEY'];
    try {
      const { io, getOut } = createIo();
      const code = await run(['auth', '--backend', 'sdk', '--json'], io);
      expect(code).toBe(3);
      const parsed = JSON.parse(getOut()) as Record<string, unknown>;
      expect(parsed['promptRequired']).toBe(true);
      expect(parsed['requiresFactoryApiKey']).toBe(true);
    } finally {
      if (prev !== undefined) process.env['FACTORY_API_KEY'] = prev;
    }
  });
});
