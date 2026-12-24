/** Injected time source so journal and snapshot writes are reproducible in tests. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};
