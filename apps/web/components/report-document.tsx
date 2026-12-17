"use client";
import { FundDocument } from "../../../packages/core/fund-document";
import { fundCss } from "../../../packages/core/fund-css";
import {
  editorialFields,
  type EditionText,
  type ReportDocument,
} from "../../../packages/core/report-edition";

export const reportDate = (value: string, clock = false) =>
  new Date(value).toLocaleString("ru-RU", {
    timeZone: "Asia/Almaty",
    day: "numeric",
    month: "long",
    year: "numeric",
    ...(clock ? { hour: "2-digit", minute: "2-digit" } : {}),
  });

export function ReadingView({ document }: { document: ReportDocument }) {
  if (document.format)
    return (
      <>
        <style>{fundCss}</style>
        <FundDocument document={document} />
      </>
    );
  return (
    <article className="edition-paper">
      <header>
        <h1>{document.title}</h1>
        {document.subtitle && <p>{document.subtitle}</p>}
      </header>
      {document.sections.map((section, i) => (
        <section key={i}>
          <h2>{section.heading}</h2>
          {section.lines.map((v, j) => (
            <p key={j}>{v}</p>
          ))}
        </section>
      ))}
      {(Object.keys(editorialFields) as (keyof EditionText)[]).map(
        (k) =>
          document.text[k] && (
            <section key={k}>
              <h2>{editorialFields[k]}</h2>
              <p>{document.text[k]}</p>
            </section>
          ),
      )}
    </article>
  );
}
