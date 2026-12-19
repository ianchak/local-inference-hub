type Counter = { requests: number; completed: number; failed: number; inputTokens: number; outputTokens: number; reportedCostUsd: number };
export class Usage {
  private date = '';
  private counters = new Map<string, Counter>();
  private now() {
    const date = new Date().toISOString().slice(0, 10);
    if (this.date !== date) { this.date = date; this.counters.clear(); }
  }
  private counter(key: string) {
    this.now();
    let item = this.counters.get(key);
    if (!item) {
      item = { requests: 0, completed: 0, failed: 0, inputTokens: 0, outputTokens: 0, reportedCostUsd: 0 };
      this.counters.set(key, item);
    }
    return item;
  }
  reserve(key: string, limit: number) {
    const c = this.counter(key);
    if (c.requests >= limit) return false;
    c.requests++; return true;
  }
  finish(key: string, ok: boolean, usage?: {inputTokens?: number; outputTokens?: number; costUsd?: number}) {
    const c = this.counter(key);
    if (ok) c.completed++; else c.failed++;
    const valid = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;
    c.inputTokens += valid(usage?.inputTokens);
    c.outputTokens += valid(usage?.outputTokens);
    c.reportedCostUsd += valid(usage?.costUsd);
  }
  snapshot() {
    this.now();
    return { dayUtc: this.date, counters: Object.fromEntries(this.counters), note: 'Process-local counters; not provider balances or spend caps. Streaming token counts may be unavailable.' };
  }
}
