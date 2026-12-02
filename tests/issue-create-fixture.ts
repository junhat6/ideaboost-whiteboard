// Issue を作る経路（付箋からの Issue 化 ADR 019・PBI からのタスク作成 ADR 025・ツールバーからの PBI 作成 ADR 027）の試験で共有する偽物。
import { webcrypto } from "node:crypto";
import { createHandler } from "../server/github.mjs";
import type { Ledger, LedgerValues } from "../worker/coordinator.ts";

export class MemoryLedger implements Ledger {
  rows = new Map<string, unknown>();
  async get<T>(key: string) {
    return structuredClone(this.rows.get(key)) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.rows.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.rows.delete(key);
  }
  async transaction<T>(f: (tx: LedgerValues) => Promise<T>) {
    const before = new Map(this.rows);
    try {
      return await f(this);
    } catch (e) {
      this.rows = before;
      throw e;
    }
  }
}

/** Issue 作成に関わる GitHub の最小の偽物。各段の失敗を差し込める。 */
export function github({
  createFailure = null as null | "network" | 422,
  projectFailure = false,
  parentType = "PBI",
  parentState = "open" as "open" | "closed" | "missing",
  dropType = false,
  // 見積 h・担当者（#194）の段の偽物。
  hoursFailure = false,
  hoursPrivate = false,
  dropAssignees = false,
  assignable = ["alice", "bob"],
  // Sprint（milestone、#225）の段の偽物。番号 → state。dropMilestone は作成で黙って落ちる。
  milestones = { 3: "OPEN", 2: "CLOSED" } as Record<number, string>,
  dropMilestone = false,
  // Story points（#240）の段の偽物。pointsFailure は書き込みの失敗、pointsPrivate は欄の非公開。
  pointsFailure = false,
  pointsPrivate = false,
  // 書き込みは成功を返すが値が残らない（読み直しで食い違う）。fieldsFailure は欄の定義を読めない。
  pointsDrop = false,
  fieldsFailure = false,
} = {}) {
  const calls: { url: string; method: string; body: any }[] = [];
  let created: any = null;
  let item: any = null;
  let hours: number | null = null;
  let points: number | null = null;
  const fetch = async (url: string, opt: any) => {
    const body = opt.body ? JSON.parse(opt.body) : null;
    calls.push({ url, method: opt.method ?? "GET", body });
    if (url.includes("/access_tokens"))
      return Response.json({
        token: "SECRET",
        expires_at: "2099-01-01T00:00:00Z",
      });
    if (url.endsWith("/repos/engineer-first/idea-boost/issues")) {
      if (createFailure === "network") throw new TypeError("network");
      if (createFailure === 422)
        return Response.json({ message: "Validation Failed" }, { status: 422 });
      created = {
        number: 42,
        node_id: "I_new",
        type: body.type,
        parent: body.parent_issue_id === 1001 ? 7 : null,
        assignees: dropAssignees ? [] : (body.assignees ?? []),
        milestone: dropMilestone ? null : (body.milestone ?? null),
      };
      return Response.json(
        { number: 42, node_id: "I_new", html_url: "x" },
        { status: 201 },
      );
    }
    if (url.endsWith("/repos/engineer-first/idea-boost/issues/7")) {
      if (parentState === "missing")
        return Response.json({ message: "Not Found" }, { status: 404 });
      return Response.json({
        id: 1001,
        number: 7,
        html_url: "https://github.com/engineer-first/idea-boost/issues/7",
        state: parentState,
        type: { name: parentType },
      });
    }
    if (
      url.endsWith(
        "/repos/engineer-first/idea-boost/assignees?per_page=100&page=1",
      )
    )
      return Response.json(assignable.map((login) => ({ login })));
    if (url.endsWith("/orgs/engineer-first/issue-fields"))
      if (fieldsFailure)
        return Response.json({ message: "nope" }, { status: 500 });
      else
        return Response.json([
          {
            id: 123,
            name: "Estimate Hours",
            data_type: "number",
            visibility: hoursPrivate ? "org_only" : "all",
          },
          {
            id: 49067031,
            name: "Story points",
            data_type: "number",
            visibility: pointsPrivate ? "org_only" : "all",
          },
        ]);
    if (url.includes("/issues/42/issue-field-values")) {
      if (opt.method === "POST") {
        const [{ field_id, value }] = body.issue_field_values;
        if (field_id === 49067031) {
          if (pointsFailure)
            return Response.json({ message: "nope" }, { status: 422 });
          if (!pointsDrop) points = value;
          return Response.json([]);
        }
        if (hoursFailure)
          return Response.json({ message: "nope" }, { status: 422 });
        hours = value;
        return Response.json([]);
      }
      return Response.json([
        ...(hours === null
          ? []
          : [{ issue_field_id: 123, data_type: "number", value: hours }]),
        ...(points === null
          ? []
          : [{ issue_field_id: 49067031, data_type: "number", value: points }]),
      ]);
    }
    const q: string = body?.query ?? "";
    if (q.includes("NoteIssueContext"))
      return Response.json({
        data: {
          repository: { isPrivate: false },
          organization: {
            projectV2: {
              id: "P1",
              public: true,
              field: {
                id: "F1",
                options: [
                  { id: "O1", name: "未整理" },
                  { id: "O2", name: "作業中" },
                ],
              },
            },
          },
        },
      });
    if (q.includes("MilestoneTarget")) {
      const n = body.variables.number;
      return Response.json({
        data: {
          repository: {
            milestone: milestones[n]
              ? { number: n, state: milestones[n] }
              : null,
          },
        },
      });
    }
    if (q.includes("AddNoteIssue")) {
      if (projectFailure)
        return Response.json({ errors: [{ message: "nope" }] });
      item = { id: "ITEM42", status: null };
      return Response.json({
        data: { addProjectV2ItemById: { item: { id: "ITEM42" } } },
      });
    }
    if (q.includes("SetNoteIssueStatus")) {
      const option = body.variables.input.value.singleSelectOptionId;
      item.status = option === "O2" ? "作業中" : "未整理";
      return Response.json({ data: {} });
    }
    if (q.includes("NoteIssueReadback"))
      return Response.json({
        data: {
          repository: {
            issue: {
              id: created.node_id,
              issueType: dropType ? null : { name: created.type },
              parent: created.parent ? { number: created.parent } : null,
              milestone: created.milestone
                ? { number: created.milestone }
                : null,
              assignees: {
                nodes: created.assignees.map((login: string) => ({ login })),
              },
              projectItems: {
                nodes: item
                  ? [
                      {
                        isArchived: false,
                        project: { id: "P1" },
                        fieldValueByName: item.status
                          ? { name: item.status }
                          : null,
                      },
                    ]
                  : [],
              },
            },
          },
        },
      });
    throw new Error("unexpected " + url + " " + q.slice(0, 40));
  };
  return {
    calls,
    handler: createHandler({ fetch: fetch as any, crypto: webcrypto as any }),
    creates: () => calls.filter((c) => c.url.endsWith("/idea-boost/issues")),
    hourWrites: () =>
      calls.filter(
        (c) =>
          c.url.includes("/issue-field-values") &&
          c.method === "POST" &&
          c.body?.issue_field_values?.[0]?.field_id !== 49067031,
      ),
    pointWrites: () =>
      calls.filter(
        (c) =>
          c.url.includes("/issue-field-values") &&
          c.method === "POST" &&
          c.body?.issue_field_values?.[0]?.field_id === 49067031,
      ),
  };
}
