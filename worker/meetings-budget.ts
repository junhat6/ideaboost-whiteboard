/**
 * 会議まとめの Workers AI の、1 日の neurons の予算（ADR 015）。
 *
 * アカウントは Workers Paid で、Workers AI の無料枠（1 日 1 万 neurons、00:00 UTC にリセット）を超えると
 * エラーで止まらずに従量課金される。そこで呼ぶ前に見積りを予約し、その日の合計が予算を超えるなら呼ばない。
 * 呼んだ後は実際の neurons で精算する。結果が分からない失敗は見積りのまま数える（少なく数えない）。
 * Project 全体で 1 つの Object（名前 MEETINGS_BUDGET_NAME）。Object の中は 1 本ずつ処理されるので、
 * 同時に押されても予約が予算を超えない。
 */
export const MEETINGS_BUDGET_NAME = "meetings-ai";
/** 無料枠 1 万のうち、ほかの Worker（埋め込み等）の分を残した、会議まとめの 1 日の上限。 */
export const MEETINGS_DAILY_NEURONS = 8000;

type Usage = { day: string; used: number };
interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}
const valid = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1_000_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class MeetingsBudgetStore {
  constructor(
    private storage: Storage,
    private limit = MEETINGS_DAILY_NEURONS,
  ) {}
  private async usage(day: string): Promise<Usage> {
    const saved = await this.storage.get<Usage>("usage");
    return saved?.day === day ? saved : { day, used: 0 };
  }
  /** 見積り分を予約する。その日の合計が上限を超えるなら予約せず false。 */
  async reserve(day: string, estimate: number) {
    if (!DAY.test(day) || !valid(estimate)) return { ok: false, used: null };
    const usage = await this.usage(day);
    if (usage.used + estimate > this.limit)
      return { ok: false, used: usage.used };
    usage.used += estimate;
    await this.storage.put("usage", usage);
    return { ok: true, used: usage.used };
  }
  /** 実際の neurons で精算する。日が変わった後の精算は、新しい日に持ち込まない。 */
  async settle(day: string, estimate: number, actual: number) {
    if (!DAY.test(day) || !valid(estimate) || !valid(actual)) return;
    const usage = await this.storage.get<Usage>("usage");
    if (usage?.day !== day) return;
    usage.used = Math.max(0, usage.used - estimate + actual);
    await this.storage.put("usage", usage);
  }
}
