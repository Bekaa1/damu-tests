import React from "react";
import type { ReportDocument, ReportSection, EditionText } from "./report-edition";
import { editorialFields } from "./report-edition";

function Bars({ section }: { section: ReportSection }) {
  const reference = section.bars?.[0]?.label.startsWith("C1 · ") ? "Цель" : "Медиана";
  return (
    <div className="fd-bars">
      <div className="fd-row fd-h">
        <span>Показатель</span>
        <span></span>
        <span>{reference === "Цель" ? "Факт" : "Балл"}</span>
        <span>{reference}</span>
      </div>
      {section.bars?.map((bar, i) => (
        <div key={i} className="fd-row">
          <span>{bar.label}</span>
          <span className="fd-axis" aria-hidden="true">
            {bar.value != null && <i style={{ width: (100 * bar.value) / bar.max + "%" }} />}
            {bar.benchmark != null && <b style={{ left: (100 * bar.benchmark) / bar.max + "%" }} />}
          </span>
          <strong>{bar.caption}</strong>
          <span>{bar.reference}</span>
        </div>
      ))}
    </div>
  );
}
function Matrix({ value }: { value: NonNullable<ReportSection["matrix"]> }) {
  return (
    <div className="fd-matrix" role="img" aria-label="Матрица потенциала и результативности">
      {[3, 2, 1].map((n, j) => (
        <div key={n} className="fd-grid">
          <span>Потенциал {n}</span>
          {value.cells.slice(j * 3, j * 3 + 3).map((s, i) => (
            <strong className={value.active === j * 3 + i ? "fd-active" : ""} key={i}>
              {s}
            </strong>
          ))}
        </div>
      ))}
      <div className="fd-grid">
        <span />
        <span>1</span>
        <span>2</span>
        <span>3</span>
      </div>
      <div className="fd-axis-name">Результативность</div>
    </div>
  );
}
function Section({ item: s }: { item: ReportSection }) {
  return (
    <section
      className={
        "fd-section" +
        (s.startPage ? " fd-page" : "") +
        (s.chapter ? " fd-chapter" : "") +
        (!s.chapter && s.lines.length <= 2 && !s.table ? " fd-unit" : "")
      }
    >
      <h2>
        {s.chapter && <span>{s.chapter}</span>}
        {s.heading}
      </h2>
      {s.lines.map((line, i) => (
        <p className={line.startsWith("Данных недостаточно") ? "fd-missing" : undefined} key={i}>
          {line}
        </p>
      ))}
      {s.bars?.length ? <Bars section={s} /> : null}
      {s.table && (
        <div className="fd-wrap">
          <table data-size={s.table.columns.length}>
            <thead>
              <tr>
                {s.table.columns.map((v, i) => (
                  <th key={i} scope="col">
                    {v}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.table.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((v, k) => (
                    <td key={k} data-heading={s.table!.columns[k]}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s.matrix && <Matrix value={s.matrix} />}
      {s.note && <p className="fd-note">{s.note}</p>}
    </section>
  );
}
export function FundDocument({ document: doc, stamp }: { document: ReportDocument; stamp?: string }) {
  const personal = doc.format === "fund-person";
  const has = (key: keyof EditionText) => Object.prototype.hasOwnProperty.call(doc.text, key);
  function text(key: keyof EditionText) {
    if (!has(key)) return null;
    const manager = key === "manager";
    const value = doc.text[key];
    if (!value && key === "conclusion" && personal) return null;
    return (
      <Section
        key={key}
        item={{
          heading: editorialFields[key],
          lines: [value || "Данных недостаточно. Эксперт пока не заполнил этот раздел."],
          ...(manager ? { chapter: personal ? "09" : "06", startPage: !!value } : {}),
        }}
      />
    );
  }
  const join = personal ? doc.sections.findIndex((s) => s.chapter === "08") : doc.sections.length;
  return (
    <article className="fund-doc" lang="ru">
      <header className="fd-cover">
        <div className="fd-brand">
          <strong>AssessFlow</strong>
          <span>Даму · 2026</span>
        </div>
        <div className="fd-label">{personal ? "Индивидуальный отчёт" : "Результаты оценки"}</div>
        <h1>{doc.title}</h1>
        <p>{doc.subtitle}</p>
        <div className="fd-stamp">
          {stamp && <strong>{stamp}</strong>}
          <span>Конфиденциально</span>
        </div>
      </header>
      {doc.sections.slice(0, join).map((s, i) => (
        <Section key={i} item={s} />
      ))}
      {text("conclusion")}
      {text("risks")}
      {text("recommendations")}
      {doc.sections.slice(join).map((s, i) => (
        <Section key={"plan" + i} item={s} />
      ))}
      {text("manager")}
    </article>
  );
}
