import { BadRequestException } from "@nestjs/common";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { HOLDING_COMPETENCIES } from "../../../packages/core/holding";
import layout from "../../../packages/core/fund-layout.json";
import type { EditionText } from "../../../packages/core/report-edition";

export type Values = Record<string, string>;
export type Target = { level: number; confirmed: boolean; reference: string };
export type FundSettings = { team: Values; targets: Record<string, Target> };
export type InputPerson = { id: string; name: string; fields: Values };
export const reportCode = (id: string) =>
  "AF-" + createHash("sha256").update(id).digest("hex").slice(0, 10).toUpperCase();
const invalid = (message: string): never => {
  throw new BadRequestException(message);
};
const normalize = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
export function editorial(values: Values): EditionText {
  return {
    conclusion: values.conclusion || "",
    recommendations: values.recommendations || "",
    risks: values.risks || "",
    manager: values.manager || "",
  };
}

// The upload is transient. Bound both the zip index and the actual inflated data before ExcelJS.
function inspectArchive(file: Buffer) {
  const safe = new JSZip();
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 22 || end + 22 > file.length || file.length > 4 * 1024 * 1024)
    invalid("Ожидается файл .xlsx до 4 МБ");
  const entries = file.readUInt16LE(end + 10);
  let offset = file.readUInt32LE(end + 16),
    total = 0;
  if (entries < 4 || entries > 140 || offset < 1 || offset + file.readUInt32LE(end + 12) !== end)
    invalid("Неверная структура документа Excel");
  const names = new Set<string>();
  for (let i = 0; i < entries; i++) {
    if (file.readUInt32LE(offset) !== 0x02014b50) invalid("Повреждён документ Excel");
    const size = file.readUInt32LE(offset + 20),
      raw = file.readUInt32LE(offset + 24),
      local = file.readUInt32LE(offset + 42);
    const n = file.readUInt16LE(offset + 28),
      fileName = file.toString("utf8", offset + 46, offset + 46 + n);
    const method = file.readUInt16LE(offset + 10);
    if (
      !/^(?:xl\/|docProps\/|_rels\/|\[Content_Types\]\.xml$)/.test(fileName) ||
      /[\x00\\]|\.\.|vbaProject|externalLinks|embeddings|activeX/i.test(fileName) ||
      names.has(fileName) ||
      ![0, 8].includes(method) ||
      file.readUInt16LE(offset + 8) & 1
    )
      invalid("Используйте обычный файл XLSX без макросов и внешних ссылок");
    names.add(fileName);
    if (
      file.readUInt32LE(local) !== 0x04034b50 ||
      file.readUInt16LE(local + 8) !== method ||
      file.readUInt16LE(local + 6) & 1 ||
      file.toString("utf8", local + 30, local + 30 + file.readUInt16LE(local + 26)) !== fileName
    )
      invalid("Не совпадают записи документа Excel");
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    total += raw;
    if (start + size > end || raw > 8 * 1024 * 1024 || total > 20 * 1024 * 1024)
      invalid("Слишком большой документ. Скопируйте значения в исходный шаблон.");
    const compressed = file.subarray(start, start + size);
    const inflated =
      method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, raw) });
    if (inflated.length !== raw || inflated.includes("<!DOCTYPE")) invalid("Неверное содержимое документа");
    if (!fileName.endsWith("/")) {
      // ExcelJS expects SpreadsheetML elements in the default namespace.
      // Rebuild from checked bytes only. A second ZIP parser must never see unchecked input.
      if (fileName.startsWith("xl/") && fileName.endsWith(".xml") && !fileName.startsWith("xl/theme/")) {
        const xml = inflated.toString("utf8");
        const prefix = xml.match(
          /xmlns:(\w+)=(["'])http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main\2/,
        )?.[1];
        safe.file(
          fileName,
          prefix
            ? xml
                .replaceAll("xmlns:" + prefix + "=", "xmlns=")
                .replace(new RegExp("(<\\/?)" + prefix + ":", "g"), "$1")
            : xml,
        );
      } else safe.file(fileName, inflated);
    }
    offset += 46 + n + file.readUInt16LE(offset + 30) + file.readUInt16LE(offset + 32);
  }
  if (offset !== end || !names.has("xl/workbook.xml")) invalid("Не удалось проверить документ Excel");
  return safe.generateAsync({ type: "arraybuffer" });
}
type Kind = "text" | "ref" | "date" | "score" | "yesno" | "competency" | "axis";
function read(sheet: ExcelJS.Worksheet, row: number, col: number, kind: string = "text"): string {
  const cell = sheet.getCell(row, col);
  const label = sheet.name + ", " + cell.address + ". ";
  let v: unknown = cell.value;
  if (v == null || v === "") return "";
  if (v instanceof Date && Number.isFinite(v.getTime())) {
    v = v.toLocaleDateString("ru-RU", { timeZone: "UTC" });
  } else if (typeof v === "object" && v && "richText" in v && Array.isArray(v.richText)) {
    v = v.richText.map((t) => t.text).join("");
  }
  if (typeof v !== "string" && typeof v !== "number")
    return invalid(label + "Вставьте значение без формулы или ссылки.");
  const text = String(v).trim();
  if (!text) return "";
  if (text.length > 12000 || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(text))
    invalid(label + "Слишком длинный текст или недопустимые символы.");
  switch (kind as Kind) {
    case "date": {
      const m = text.match(/^(\d{1,2})[./](\d{1,2})[./](20\d{2})$/);
      if (!m) return invalid(label + "Укажите дату в формате ДД.ММ.ГГГГ.");
      const date = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
      if (date.getUTCDate() !== +m[1] || date.getUTCMonth() + 1 !== +m[2])
        invalid(label + "Некорректная дата.");
      return date.toLocaleDateString("ru-RU", { timeZone: "UTC" });
    }
    case "score":
      if (normalize(text) === "не наблюдалось") return "Не наблюдалось";
      if (!/^[1-5]$/.test(text)) invalid(label + "Выберите балл от 1 до 5 или «Не наблюдалось».");
      break;
    case "competency": {
      const code = text.toUpperCase().replace(/^С/, "C");
      if (!/^C[1-8]$/.test(code)) invalid(label + "Выберите код от C1 до C8.");
      return code;
    }
    case "axis":
      if (!/^[1-3]$/.test(text)) invalid(label + "Для 9-box нужна координата 1, 2 или 3.");
      break;
    case "yesno": {
      if (!["да", "нет"].includes(normalize(text))) invalid(label + "Выберите «Да» или «Нет».");
      return normalize(text) === "да" ? "Да" : "Нет";
    }
  }
  return text;
}
function tab(w: ExcelJS.Workbook, name: string, headers: string[], limit: number) {
  const sheet = w.getWorksheet(name);
  if (!sheet) return invalid("Нет листа «" + name + "».");
  if (sheet.rowCount > limit + layout.start + 50 || sheet.columnCount > headers.length + 10)
    invalid("Лист «" + name + "» выходит за границы шаблона.");
  headers.forEach((h, i) => {
    if (read(sheet, layout.start - 1, i + 2) !== h)
      invalid("Лист «" + name + "». Не найден столбец «" + h + "». Сохраните порядок и заголовки шаблона.");
  });
  sheet.eachRow((r, n) => {
    if (n >= layout.start)
      r.eachCell((c, i) => {
        if (
          c.value != null &&
          String(c.value).trim() &&
          (i < 2 || i > headers.length + 1 || n >= limit + layout.start)
        )
          invalid(name + ", " + c.address + ". Данные за границами шаблона.");
      });
  });
  return sheet;
}
export async function readFundWorkbook(bytes: Buffer, people: InputPerson[]) {
  const w = new ExcelJS.Workbook();
  try {
    const normalized = await inspectArchive(bytes);
    await w.xlsx.load(normalized);
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    return invalid("Не удалось прочитать файл. Сохраните шаблон как .xlsx без пароля и макросов.");
  }
  if (w.worksheets.length !== 3) invalid("Используйте три листа исходного шаблона.");
  const roster = new Map(people.map((p) => [reportCode(p.id), p]));
  if (roster.size !== people.length) invalid("Неоднозначные коды участников.");
  const sheet = tab(
    w,
    "Участники",
    layout.people.map((f) => f.label),
    500,
  );
  const rows = new Map<string, Values>();
  let count = 0;
  for (let row = layout.start; row <= sheet.rowCount; row++) {
    const code = read(sheet, row, 2),
      name = read(sheet, row, 3);
    if (!code && !name && !sheet.getRow(row).actualCellCount) continue;
    const p = roster.get(code);
    if (!p || normalize(name) !== normalize(p.name))
      return invalid("Участники, строка " + row + ". Код и ФИО не соответствуют назначению в кампании.");
    if (rows.has(p.id)) invalid("Участники, строка " + row + ". Код встречается повторно.");
    const patch: Values = {};
    for (const [i, f] of layout.people.entries()) {
      const s = read(sheet, row, i + 2, f.type);
      if (f.type !== "ref" && s) patch[f.key] = s;
    }
    const combined = { ...p.fields, ...patch };
    if (
      (combined.games === "Нет" && combined.gameDate) ||
      (combined.otherInterview === "Нет" && combined.otherDate)
    )
      invalid("Участники, строка " + row + ". Указана дата события без участия.");
    if (Object.keys(patch).length) count++;
    rows.set(p.id, patch);
  }
  if (!rows.size) invalid("Нет строк с данными участников.");
  const goals = tab(w, "Цели", layout.targets, HOLDING_COMPETENCIES.length);
  const targets: FundSettings["targets"] = {};
  for (const [i, c] of HOLDING_COMPETENCIES.entries()) {
    const n = layout.start + i;
    if (read(goals, n, 2) !== c.id || read(goals, n, 3) !== c.name.ru)
      invalid("Цели, строка " + n + ". Не меняйте коды и названия компетенций.");
    const value = read(goals, n, 4),
      status = read(goals, n, 5),
      reference = read(goals, n, 6);
    if (!value && !status && !reference) continue;
    if (!/^[1-5]$/.test(value)) invalid("Цели, строка " + n + ". Нужен уровень от 1 до 5.");
    if (!["", "Предложение исполнителя", "Подтверждено Фондом"].includes(status))
      invalid("Цели, строка " + n + ". Выберите статус уровня.");
    const confirmed = status === "Подтверждено Фондом";
    if (confirmed && reference.length < 3)
      invalid("Цели, строка " + n + ". Укажите основание подтверждения Фондом.");
    targets[c.id] = { level: Number(value), confirmed, reference };
  }
  const team: Values = {};
  const group = tab(w, "Команда", layout.teamHeaders, layout.team.length);
  for (const [i, f] of layout.team.entries()) {
    if (read(group, layout.start + i, 2) !== f.label)
      invalid("Команда. Сохраните названия и порядок разделов.");
    const text = read(group, layout.start + i, 3);
    if (text) team[f.key] = text;
  }
  return { rows, count, team, targets };
}
