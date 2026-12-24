import { expect, it } from "vitest";
import { parseRoutineText } from "../src/automation/parse.js";
import { routineInstruction } from "../src/gateway/routine-directive.js";

const source = "Skapa rutinen Sport morgon, varje dag kl. 08.00, skriv tre ord";
const proposal = "varje dag kl 8: gör något annat";

it("keeps the owner's own routine name and task, not the proposed task", () => {
  const command = routineInstruction(source, proposal, undefined, "create");
  expect(command).toEqual({ name: "Sport morgon", text: "varje dag kl. 08.00: skriv tre ord", delivery: "thread" });
  expect(parseRoutineText(command!.text)).toEqual({
    ok: true, name: "Skriv tre ord", task: "skriv tre ord",
    schedule: { kind: "weekly", days: [1, 2, 3, 4, 5, 6, 7], times: ["08:00"] },
  });
});

it.each([
  ["vardagar kl 8", [1, 2, 3, 4, 5], "08:00"],
  ["varje fredag klockan 15:30", [5], "15:30"],
  ["helger 09.45", [6, 7], "09:45"],
  ["varje dag kl. 00.00", [1, 2, 3, 4, 5, 6, 7], "00:00"],
])("separates the fixed schedule %s and explicit delivery from the task", (when, days, time) => {
  const command = routineInstruction("Skapa rutinen Sport – översikt, " + when + ", sammanställ resultat, leverans i tråden.",
    when + ": läs något annat", "thread", undefined);
  expect(command).toEqual({ name: "Sport – översikt", text: when + ": sammanställ resultat", delivery: "thread" });
  expect(parseRoutineText(command!.text)).toMatchObject({
    task: "sammanställ resultat", schedule: { kind: "weekly", days, times: [time] },
  });
});

it("will not turn the name, delivery or a model's guess into the job", () => {
  const incomplete = "Skapa rutinen Sport morgon, varje dag kl. 08.00, leverans i tråden";
  for (const text of [
    incomplete, incomplete.replace("leverans", "skriv"), incomplete.replace("leverans", "rapportera"),
    "Skapa rutinen Sport morgon, varje dag kl. 08.00", "Starta rutinen och skriv",
    source.replace("skriv tre ord", "skriv inte ännu"), source.replace("08.00", "24.00"),
    source.replace("08.00", "8 och 10"), source + " eller läs nästa vecka", source + " kl. 10",
    source + ". Kolla kön varje minut.", source + ", leverans via mejl", source + "?",
    "Skapa inte rutinen Sport morgon, varje dag kl. 08.00, skriv tre ord",
    "Ändra rutinen: " + source + ", leverans i tråden",
  ]) expect(routineInstruction(text, proposal, undefined, "create"), text).toBeNull();
});

it("requires a matching time and preserves existing action and delivery constraints", () => {
  for (const action of ["append", "update"]) expect(routineInstruction(source, proposal, undefined, action)).toBeNull();
  for (const delivery of ["email", "board", "updates", "decision"])
    expect(routineInstruction(source, proposal, delivery, "create")).toBeNull();
  expect(routineInstruction(source, "varje minut: läs kön", undefined, "create")).toBeNull();
  expect(routineInstruction(source, "vardagar kl 8: läs kön", undefined, "create")).toBeNull();
  expect(routineInstruction(source, "varje dag kl 9: läs kön", undefined, "create")).toBeNull();
});
