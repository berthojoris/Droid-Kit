/** A small single-consumer async queue used by protocol adapters. */
export class AsyncQueue<T> {
  private readonly values: T[] = [];
  private readonly waiters = new Set<() => void>();
  private closed = false;

  push(value: T): void {
    if (this.closed) return;
    this.values.push(value);
    this.wake();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wake();
  }

  async *iterate(): AsyncGenerator<T> {
    for (;;) {
      while (this.values.length === 0 && !this.closed) {
        await new Promise<void>((resolve) => {
          this.waiters.add(resolve);
        });
      }
      const value = this.values.shift();
      if (value !== undefined) {
        yield value;
        continue;
      }
      if (this.closed) return;
    }
  }

  private wake(): void {
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }
}
