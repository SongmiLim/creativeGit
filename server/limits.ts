/**
 * Daily call limits for live AI, per visitor and in total.
 *
 * Counts live in this server instance's memory. Vercel may run several instances and restart them,
 * so this slows down heavy use but is NOT a guaranteed cap. The guaranteed cost cap is the
 * provider's free plan, which rejects calls instead of billing. For an exact count, implement
 * `UsageLimiter` on top of a shared store and pass it to createHandlers.
 */
export interface UsageLimiter {
  /** Counts one call. Returns a message for the user if the call is not allowed. */
  take(visitor: string): string | null | Promise<string | null>;
}

export class MemoryLimiter implements UsageLimiter {
  private day = "";
  private total = 0;
  private visitors = new Map<string, number>();

  constructor(private maxTotal: number, private maxPerVisitor: number, private now = () => new Date()) {}

  take(visitor: string): string | null {
    const day = this.now().toISOString().slice(0, 10); // UTC, like the provider's daily reset
    if (day !== this.day) {
      this.day = day;
      this.total = 0;
      this.visitors.clear();
    }
    const used = this.visitors.get(visitor) ?? 0;
    if (used >= this.maxPerVisitor) return `오늘 쓸 수 있는 AI 생성 ${this.maxPerVisitor}회를 모두 썼습니다. 한국 시간 오전 9시에 초기화됩니다.`;
    if (this.total >= this.maxTotal) return "이 사이트에서 오늘 쓸 수 있는 AI 생성 횟수를 모두 썼습니다. 한국 시간 오전 9시에 초기화됩니다.";
    this.total++;
    this.visitors.set(visitor, used + 1);
    return null;
  }
}
