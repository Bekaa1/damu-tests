import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import layout from "../packages/core/fund-layout.json";
import { HOLDING_COMPETENCIES } from "../packages/core/holding";
import { readFundWorkbook, reportCode } from "../apps/api/src/fund-import";
const people = [{ id: "one", name: "Иван  Иванов", fields: { style: "ранее внесённый текст" } }];
function book() {
  const b = new ExcelJS.Workbook();
  const tab = (name: string, headers: string[]) => {
    const sheet = b.addWorksheet(name);
    sheet.getRow(layout.start - 1).values = [null, ...headers];
    return sheet;
  };
  const person = tab(
    "Участники",
    layout.people.map((f) => f.label),
  );
  const fields: Record<string, unknown> = {
    code: reportCode("one"),
    name: "иван Иванов",
    games: "да",
    gameDate: new Date("2026-12-11T00:00:00Z"),
    C2: 4,
    C3: "не наблюдалось",
    plan1code: "с2",
    y: 2,
    x: 3,
    manager: "Памятка",
  };
  person.getRow(layout.start).values = [
    null,
    ...layout.people.map((f) => fields[f.key] ?? null),
  ] as ExcelJS.CellValue[];
  const target = tab("Цели", layout.targets);
  for (const [i, c] of HOLDING_COMPETENCIES.entries())
    target.getRow(layout.start + i).values = [null, c.id, c.name.ru];
  target.getCell("D8").value = 4;
  const team = tab("Команда", layout.teamHeaders);
  for (const [i, row] of layout.team.entries()) team.getRow(layout.start + i).values = [null, row.label];
  team.getCell("C8").value = "Сильные стороны команды";
  const bytes = async () => Buffer.from(await b.xlsx.writeBuffer());
  const cell = (key: string) =>
    person.getCell(layout.start, layout.people.findIndex((f) => f.key === key) + 2);
  return { bytes, cell, target, team, person };
}
describe("Fund XLSX import", () => {
  it("maps by participant code rather than order, ignores blanks, normalizes dates, requires evidence for confirmed targets", async () => {
    const { bytes, target } = book();
    const out = await readFundWorkbook(await bytes(), people);
    expect(out.count).toBe(1);
    expect(out.team.strengths).toBe("Сильные стороны команды");
    expect(out.rows.get("one")).toEqual({
      games: "Да",
      gameDate: "11.12.2026",
      C2: "4",
      C3: "Не наблюдалось",
      plan1code: "C2",
      x: "3",
      y: "2",
      manager: "Памятка",
    });
    expect(out.targets.C1).toEqual({ level: 4, confirmed: false, reference: "" });
    target.getCell("E8").value = "Подтверждено Фондом";
    await expect(readFundWorkbook(await bytes(), people)).rejects.toThrow(/основание/);
    target.getCell("F8").value = "Письмо от 18.12";
    expect((await readFundWorkbook(await bytes(), people)).targets.C1.confirmed).toBe(true);
  });
  it("rejects foreign, duplicate or mismatched participants and renamed columns", async () => {
    const { bytes, cell, person } = book();
    cell("code").value = reportCode("other");
    await expect(readFundWorkbook(await bytes(), people)).rejects.toThrow(/Код и ФИО/);
    cell("code").value = reportCode("one");
    cell("name").value = "Второй";
    await expect(readFundWorkbook(await bytes(), people)).rejects.toThrow(/Код и ФИО/);
    cell("name").value = people[0].name;
    person.getRow(9).values = person.getRow(8).values;
    await expect(readFundWorkbook(await bytes(), people)).rejects.toThrow(/повторно/);
    person.getCell("E7").value = "Изменено";
    await expect(readFundWorkbook(await bytes(), people)).rejects.toThrow(/столбец/);
  });
  it.each([
    ["C1", 0],
    ["C1", 6],
    ["x", 4],
    ["style", { formula: "1+1", result: 2 }],
    ["plan2code", "C9"],
    ["gameDate", "31.02.2026"],
    ["games", "Нет"],
    ["otherInterview", "Пока пусто"],
  ] as [string, ExcelJS.CellValue][])("does not import invalid cells in %s", async (key, value) => {
    const { bytes, cell } = book();
    cell(key).value = value;
    await expect(readFundWorkbook(await bytes(), people)).rejects.toThrow(/Участники/);
  });
  it("rejects invalid archives, active content and external links", async () => {
    const { bytes } = book();
    await expect(readFundWorkbook(Buffer.alloc(100), people)).rejects.toThrow(/xlsx/);
    for (const key of ["xl/vbaProject.bin", "xl/externalLinks/externalLink1.xml"]) {
      const z = await JSZip.loadAsync(await bytes());
      z.file(key, "bad");
      await expect(readFundWorkbook(await z.generateAsync({ type: "nodebuffer" }), people)).rejects.toThrow(
        /макросов/,
      );
    }
  });
});
