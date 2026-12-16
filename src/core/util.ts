import crypto from 'node:crypto';

export function uid(): string {
  return crypto.randomBytes(6).toString('hex');
}

export class Semaphore {
  private queue: (() => void)[] = [];
  private active = 0;
  constructor(public limit: number) {}
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.active < Math.max(1, this.limit)) {
      this.active++;
      return () => this.release();
    }
    await new Promise<void>((resolve, reject) => {
      const go = () => { signal?.removeEventListener('abort', onAbort); resolve(); };
      const onAbort = () => {
        const i = this.queue.indexOf(go);
        if (i >= 0) this.queue.splice(i, 1);
        reject(new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort);
      this.queue.push(go);
    });
    // slot was handed over by release()
    return () => this.release();
  }
  private release() {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}
