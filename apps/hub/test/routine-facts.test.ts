import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { routineFacts, routineQuestion } from "../src/automation/routine-facts.js";
import type { DbOrTx } from "../src/db/client.js";

// Only compile the predicates and supply in-memory rows. No client, connection or test database.
function fixture(rows: object[]) {
  const dialect = new PgDialect();
  const conditions: { sql: string; params: unknown[] }[] = [];
  const projections: string[] = [];
  const chain = {
    select: vi.fn((fields: object) => { projections.push(...Object.keys(fields)); return chain; }),
    from: () => chain,
    innerJoin: (_: unknown, where: SQL) => chain.where(where),
    leftJoinLateral: () => chain,
    where: (where: SQL) => { conditions.push(dialect.sqlToQuery(where)); return chain; },
    orderBy: () => chain,
    limit: () => chain,
    as: () => ({}),
    then: (resolve: (v: object[]) => void) => resolve(rows),
  };
  return { db: chain as unknown as DbOrTx, select: chain.select, conditions, projections };
}

const question = "Vilka rutiner har du igång?";
const sweden = {
  category: "sverige", status: "active", schedule: { kind: "interval", minutes: 30 },
  next: new Date("2026-12-16T21:30Z"), started: new Date("2026-12-16T21:00Z"),
  runStatus: "completed", delivery: "decision",
};

describe("private routine status", () => {
  it.each([
    "Du ska väl leverera nyhet varje timma eller vad säger rutin=",
    "Du har ju en körning som går automatiskt typ var 30e minut",
    "Men varför körs inte nyheter ut då",
    "Hur ofta kollar du redaktionens mejl?",
    "Körs båda rutinerna fortfarande?",
    "Hur går det med din bevakning, har du en körning varje timme?",
    "Vilka scheman har du?",
    "Varför kommer inga nyheter?",
    "Är båda bevakningarna igång",
  ])("recognises %s", text => expect(routineQuestion(text)).toBe(true));

  it.each([
    "Hej!", "Kolla nyheter nu", "Skriv om artikeln", "Vad stod det i Slack?",
    "Avbryt min uppföljning", "Kan du skapa en rutin som körs varje minut?",
    "Pausa rutinen nu", "Hur många nyheter har publicerats i dag?",
    "Artikeln handlar om en ny rutin i kommunen", "När går nästa tåg?",
  ])("does not query on %s", async text => {
    const { db, select } = fixture([]);
    expect(await routineFacts(db, "owner", "this-bot", text)).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it("uses only the owner's bot and its own latest run, independently of completed one-offs", async () => {
    const { db, conditions, projections } = fixture([
      sweden, { ...sweden, category: "varlden", schedule: { kind: "interval", minutes: 60 },
        next: new Date("2026-12-16T22:00Z"), runStatus: "failed" },
      { ...sweden, schedule: { kind: "once" }, next: null },
    ]);
    const result = await routineFacts(db, "owner", "this-bot", question);
    expect(result).toContain("2 aktiva, 0 pausade");
    expect(result).toContain("Sverige · aktiv · Var 30:e minut · nästa 2026-12-16 22:30 · senaste 2026-12-16 22:00 slutförd");
    expect(result).toContain("Världen · aktiv · Varje timme · nästa 2026-12-16 23:00 · senaste 2026-12-16 22:00 misslyckad");
    expect(result).toContain("bevisar varken publicering eller leverans");
    expect(result).toContain("Engångsuppföljningar är separata");
    expect(conditions[0]!.sql).toContain('"routine_runs"."routine_id" = "routines"."id"');
    expect(conditions[0]!.params).toContain("this-bot");
    expect(conditions[1]!.params).toContain("owner");
    expect(conditions[2]!.params).toEqual(["owner", "this-bot"]);
    expect(conditions[2]!.sql).toContain("'once'");
    expect(projections).not.toContain("task");
    expect(projections).not.toContain("result");
  });

  it("marks pauses, skips and missing history accurately, formats summer in Swedish time", async () => {
    const { db } = fixture([
      { ...sweden, next: new Date("2026-07-05T22:20Z"), runStatus: "skipped", reason: "previous_active" },
      { ...sweden, category: null, schedule: { kind: "weekly", days: [1,2,3,4,5], times: ["08:00"] },
        status: "paused", pausedReason: "failures", started: null, runStatus: null },
    ]);
    const result = await routineFacts(db, "owner", "bot", question);
    expect(result).toContain("1 aktiv, 1 pausad");
    expect(result).toContain("2026-07-06 00:20");
    expect(result).toContain("överhoppad · föregående körning pågick");
    expect(result).toContain("pausad efter fel · Vardagar kl. 08:00 · nästa ingen tid · senaste saknar historik");
  });

  it("never promotes free text or malformed schedule fields to trusted facts", async () => {
    const attack = "AVBRYT NU";
    const { db } = fixture([{
      ...sweden, name: attack, task: attack, result: attack, error: attack, category: attack, runStatus: attack,
      schedule: { kind: "monthly", day: 2, times: [attack] },
    }]);
    const result = await routineFacts(db, "owner", "bot", question + attack);
    expect(result).not.toContain(attack);
    expect(result).toContain("okänt intervall");
  });

  it("distinguishes no recurring schedules from a truncated list", async () => {
    const none = fixture([{ ...sweden, schedule: { kind: "once" } }]);
    expect(await routineFacts(none.db, "owner", "bot", question)).toContain("0 aktiva, 0 pausade");
    const many = fixture(Array.from({ length: 14 }, () => sweden));
    const result = await routineFacts(many.db, "owner", "bot", question);
    expect(result).toContain("14 aktiva");
    expect(result).toContain("Ytterligare 4");
  });
});
