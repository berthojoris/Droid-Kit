import type { ClockPort } from '../ports/index.js';
import { PortError } from '../ports/index.js';

/** Deterministic clock for tests and dry runs. */
export class ManualClock implements ClockPort {
  private millis: number;

  constructor(iso: string) {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) throw new PortError('invalid-input', 'clock instant is invalid');
    this.millis = parsed;
  }

  now(): Date {
    return new Date(this.millis);
  }

  set(iso: string): void {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) throw new PortError('invalid-input', 'clock instant is invalid');
    this.millis = parsed;
  }

  advance(millis: number): void {
    if (!Number.isInteger(millis)) {
      throw new PortError('invalid-input', 'clock advance must be an integer');
    }
    this.millis += millis;
  }
}
