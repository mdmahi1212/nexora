/** Exponential backoff 1 s → 30 s with jitter. */
export class Backoff {
  private attempt = 0;
  constructor(
    private min = 1000,
    private max = 30_000,
  ) {}
  next(): number {
    const base = Math.min(this.max, this.min * 2 ** this.attempt++);
    return base / 2 + Math.random() * (base / 2);
  }
  reset() {
    this.attempt = 0;
  }
}
