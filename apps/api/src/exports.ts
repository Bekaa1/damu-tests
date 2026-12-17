import ExcelJS from "exceljs";
import { chromium } from "playwright";
import { z } from "zod";
import { BadRequestException } from "@nestjs/common";
import { createPerson, listPeople } from "./people";
import { getReport } from "./assessment";
import { orgId, requireRole, type Context } from "./access";
import { db, audit } from "./db";
import { withGeneratedReportAccess } from "./generated-reports";
import { REPORT_POLICY_VERSION } from "../../../packages/core/report-policy";
import { resolveProfileBinding } from "../../../packages/core/profile-binding";
import { reportCss, sanitizePdfText } from "./report-layout";
import { paginateProfessionalReport } from "./report-pagination";
import {
  generatedContentSchema,
  type ReportSnapshot,
} from "../../../packages/core/reporting";
const esc = (v: unknown) =>
  sanitizePdfText(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const loc = (v: any, language = "ru") =>
  typeof v === "string" ? v : v?.[language] || v?.ru || "";
const csvSafe = (v: string) => (/^[=+@\-\t\r]/.test(v) ? `'${v}` : v);
const participantStatusRu: Record<string, string> = {
  unassigned: "Не назначен",
  not_started: "Не начато",
  in_progress: "В процессе",
  completed: "Завершено",
};
const reportStatusRu: Record<string, string> = {
  approved: "Утверждён",
  draft: "Черновик",
  pending: "Ожидает проверки",
  processing: "Формируется",
  failed: "Ошибка формирования",
};
export async function exportPeople(ctx: Context, campaignId: string) {
  const people = await listPeople(ctx, campaignId);
  const w = new ExcelJS.Workbook();
  w.creator = "AssessFlow";
  const sheet = w.addWorksheet("Участники");
  sheet.columns = [
    { header: "ФИО", key: "name", width: 30 },
    { header: "Email", key: "email", width: 32 },
    { header: "Должность", key: "position", width: 30 },
    { header: "Подразделение", key: "unit", width: 25 },
    { header: "Пройдено", key: "completed", width: 12 },
    { header: "Назначено", key: "total", width: 12 },
    { header: "Статус", key: "status", width: 18 },
    { header: "Отчёт", key: "report", width: 18 },
    { header: "Номер профиля", key: "profileRow", width: 16 },
    { header: "Блок", key: "block", width: 10 },
    { header: "Целевой уровень модели", key: "targetLevelModel", width: 22 },
  ];
  for (const p of people.filter((p) => p.role === "employee"))
    sheet.addRow({
      name: csvSafe(p.user.name),
      email: csvSafe(p.user.email),
      position: csvSafe(p.position),
      unit: csvSafe(p.unit),
      profileRow: p.profileRow,
      block: p.block,
      targetLevelModel: p.targetLevelModel,
      completed: p.completed,
      total: p.total,
      status: participantStatusRu[p.status] || "Неизвестно",
      report: p.report
        ? reportStatusRu[p.report.status] || "Неизвестно"
        : "Не сформирован",
    });
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF142635" },
  };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = { from: "A1", to: "K1" };
  const results = w.addWorksheet("Первичные результаты");
  results.columns = [
    { header: "Участник", key: "name", width: 30 },
    { header: "Методика", key: "method", width: 35 },
    { header: "Шкала", key: "scale", width: 35 },
    { header: "Баллы / среднее", key: "value", width: 20 },
    { header: "Максимум", key: "max", width: 15 },
  ];
  for (const p of people)
    for (const r of p.results) {
      const s = r.score as any;
      if (!s) continue;
      if (s.scales) {
        for (const [id, scale] of Object.entries(s.scales) as [string, any][])
          results.addRow({
            name: csvSafe(p.user.name),
            method: loc(r.name),
            scale: loc(scale.name),
            value: scale.mean,
            max: scale.max,
          });
      } else
        results.addRow({
          name: csvSafe(p.user.name),
          method: loc(r.name),
          scale:
            s.algorithm === "sjt"
              ? "Предварительный индекс совпадения"
              : "Первичный балл",
          value: s.total,
          max: s.maximum,
        });
    }
  results.getRow(1).font = { bold: true };
  await audit(orgId(ctx), ctx.user.id, "data.exported", campaignId, {
    format: "xlsx",
  });
  return Buffer.from(await w.xlsx.writeBuffer());
}
function parseCsv(text: string): string[][] {
  const rows: string[][] = [],
    row: string[] = [];
  let cell = "",
    quoted = false;
  const delimiter = text.split("\n")[0].includes(";") ? ";" : ",";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === delimiter && !quoted) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" && !quoted) {
      row.push(cell.replace(/\r$/, ""));
      rows.push([...row]);
      row.length = 0;
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  if (quoted) throw new BadRequestException("Незакрытая кавычка в CSV");
  return rows;
}
export async function importPeople(ctx: Context, input: unknown) {
  requireRole(ctx, "admin");
  const d = z
    .object({ name: z.string(), base64: z.string().max(11 * 1024 * 1024) })
    .parse(input);
  const buffer = Buffer.from(d.base64, "base64");
  if (buffer.length > 8 * 1024 * 1024)
    throw new BadRequestException("Максимум 8 МБ");
  let rows: string[][] = [];
  if (d.name.toLowerCase().endsWith(".csv"))
    rows = parseCsv(buffer.toString("utf8").replace(/^\uFEFF/, ""));
  else if (d.name.toLowerCase().endsWith(".xlsx")) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer as any);
    book.worksheets[0]?.eachRow((row) =>
      rows.push(
        (row.values as any[])
          .slice(1)
          .map((v) =>
            typeof v === "object"
              ? (v?.text ?? v?.result ?? "")
              : String(v ?? ""),
          ),
      ),
    );
  } else throw new BadRequestException("Поддерживаются .xlsx и .csv");
  if (rows.length > 501)
    throw new BadRequestException("Максимум 500 сотрудников за импорт");
  const headers = rows.shift()?.map((v) => v.trim().toLowerCase()) || [];
  if (!["name", "email"].every((h) => headers.includes(h)) || !headers.some((h) => ["profile_row", "profilerow"].includes(h)))
    throw new BadRequestException("Нужны заголовки name, email, profile_row. Подразделение и должность берутся из исходного профиля.");
  const created: any[] = [],
    errors: { row: number; message: string }[] = [];
  for (const [i, row] of rows.entries()) {
    if (!row.some(Boolean)) continue;
    try {
      const person = Object.fromEntries(
        headers.map((h, j) => [h, ["profile_row", "profilerow"].includes(h) ? row[j] : row[j]?.trim() || undefined]),
      );
      const binding = resolveProfileBinding(person.profile_row ?? person.profilerow, { unit: person.unit, position: person.position });
      created.push(await createPerson(ctx, { ...person, ...binding, role: "employee" }));
    } catch (e) {
      errors.push({ row: i + 2, message: (e as Error).message });
    }
  }
  return { created, errors };
}
const pdfCss = `*{box-sizing:border-box}body{font-family:Arial,'DejaVu Sans',sans-serif;color:#243746;font-size:10px;margin:0}h1{font-size:25px;line-height:1.3;margin:12px 0 8px;font-weight:600}h2{font-size:16px;margin:23px 0 14px}h3{font-size:12px;margin:17px 0 9px}p{line-height:1.75;margin:7px 0;white-space:pre-wrap}table{border-collapse:collapse;width:100%;font-size:9px}th{text-align:left;background:#edf2f4;color:#627683;padding:10px}td{padding:10px;border-bottom:1px solid #e2e8eb;vertical-align:top;line-height:1.6}tr{break-inside:avoid}.page{break-after:page}.page:last-child{break-after:auto}.brand{font-size:14px;color:#326a5b;font-weight:bold;display:flex;justify-content:space-between;border-bottom:2px solid #253e4d;padding-bottom:14px}.brand img{height:35px;max-width:130px;object-fit:contain}.eyebrow{color:#74918d;font-size:9px;letter-spacing:1.7px;margin-top:20px}.sub{color:#8b9ba4;font-size:9px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:22px}.box{padding:15px;background:#f5f8f9;border:1px solid #e0e8eb;border-radius:5px;margin:15px 0}.bar{height:7px;background:#ecf1f3;border-radius:3px;margin:7px 0 13px}.bar span{display:block;height:100%;background:#6b9988;border-radius:3px}.row{display:flex;justify-content:space-between;font-size:10px}.muted{color:#81909a}.limit{font-size:8px;line-height:1.7;color:#89949d;margin-bottom:8px}.label{font-size:8px;color:#91a0a9}.matrix{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.matrix>div{border:1px solid #dce7e2;padding:10px;min-height:80px;background:#f4f8f5}.keep{break-inside:avoid}`;
export async function renderPdf(
  html: string,
  label: string,
  language = "ru",
  css = pdfCss,
  validateText?: (text: string, paragraphs: string[]) => void,
) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      route.request().url().startsWith("data:")
        ? route.continue()
        : route.abort(),
    );
    await page.setContent(
      `<html lang="${language}"><head><meta charset="utf-8"><style>${css}</style></head><body>${html}</body></html>`,
      { waitUntil: "load" },
    );
    if (css === reportCss) await paginateProfessionalReport(page);
    if (validateText)
      validateText(
        await page.locator("body").innerText(),
        await page.locator("p:not(.note),.quote").allTextContents(),
      );
    return await page.pdf({
      format: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      margin: { top: "17mm", bottom: "18mm", left: "18mm", right: "18mm" },
      headerTemplate: "<div></div>",
        footerTemplate: `<div style="font-size:${html.startsWith('<article class="fund-doc"')?"10.5pt":"8px"};color:#516b74;padding:0 18mm;width:100%;display:flex;justify-content:space-between"><span>AssessFlow · ${esc(label)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
  } finally {
    await browser.close();
  }
}
function scoreBars(
  scales: Record<string, any>,
  filter?: (id: string) => boolean,
) {
  return Object.entries(scales)
    .filter(([id]) => !filter || filter(id))
    .map(
      ([id, s]) =>
        `<div class="keep"><div class="row"><span>${esc(loc(s.name))}</span><b>${Number(s.mean).toFixed(2)} / ${s.max}</b></div><div class="bar"><span style="width:${Math.max(0, Math.min(100, ((s.mean - s.min) / (s.max - s.min)) * 100))}%"></span></div></div>`,
    )
    .join("");
}
export async function exportIndividualPdf(ctx: Context, id: string) {
  const { report } = await getReport(ctx, id);
  const current = await db.generatedReport.findFirst({
    where: {
      organizationId: orgId(ctx),
      campaignId: report.campaignId,
      membershipId: report.membershipId,
      kind: "individual",
      language: ctx.user.locale === "kk" ? "kk" : "ru",
      status: "completed",
      policyVersion: REPORT_POLICY_VERSION,
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!current)
    throw new BadRequestException(
      "Сформируйте новую версию в разделе «Отчёты».",
    );
  return exportGeneratedPdf(ctx, current.id);
}
export async function exportTeamPdf(ctx: Context, campaignId: string) {
  requireRole(ctx, "admin", "expert");
  const current = await db.generatedReport.findFirst({
    where: {
      organizationId: orgId(ctx),
      campaignId,
      kind: "team",
      language: ctx.user.locale === "kk" ? "kk" : "ru",
      status: "completed",
      policyVersion: REPORT_POLICY_VERSION,
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!current)
    throw new BadRequestException(
      "Сформируйте командный отчёт в разделе «Отчёты».",
    );
  return exportGeneratedPdf(ctx, current.id);
}
export async function exportGeneratedPdf(ctx: Context, id: string) {
  const read = () => withGeneratedReportAccess(ctx, id, async (tx, report) => {
    const sourceIds = ((report.snapshot as any)?.people || []).flatMap((p: any) =>
      (p.results || []).filter((r: any) => r.score && r.resultId).map((r: any) => r.resultId),
    );
    const invalidSources = await tx.testResult.count({ where: {
      organizationId: orgId(ctx), id: { in: sourceIds }, OR: [
        { result: { path: ["validity", "eligible"], equals: false } },
        { result: { path: ["excluded"], equals: true } },
      ],
    } });
    if (invalidSources) throw new BadRequestException("Отчёт содержит тест с недостаточным числом ответов. После повторного прохождения сформируйте новый отчёт.");
    if (report.status !== "completed") throw new BadRequestException("Отчёт ещё не готов");
    if (report.policyVersion !== REPORT_POLICY_VERSION) throw new BadRequestException("Этот файл создан по прежним правилам. Сформируйте новую версию отчёта.");
    const artifact = await tx.reportArtifact.findUnique({ where: { reportId: id } });
    if (!artifact) return { report, bytes: null };
    await tx.auditLog.create({ data: { organizationId: orgId(ctx), actorId: ctx.user.id, action: "generated_report.pdf_exported", entityId: id } });
    return { report, bytes: Buffer.from(artifact.bytes) };
  });
  let prepared = await read();
  if (prepared.bytes) return prepared.bytes;
  // Browser rendering is intentionally outside the DB fence. Reacquire all
  // current subject/policy locks before returning bytes or recording export.
  const { persistReportPdf } = await import("./report-lifecycle");
  await persistReportPdf(id, generatedContentSchema.parse(prepared.report.content));
  prepared = await read();
  if (!prepared.bytes) throw new BadRequestException("Отчёт ещё не готов");
  return prepared.bytes;
}
