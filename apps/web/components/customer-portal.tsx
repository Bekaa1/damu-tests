"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, Download, LogOut, FileText, Users, Search } from "lucide-react";
import type { PublicReport, ReportEntry } from "../../../packages/core/report-edition";
import { Button, download, LoadState, useData, type Session } from "./ui";
import { ReadingView, reportDate } from "./report-document";

function DocumentFile({ entry }: { entry: ReportEntry }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  return (
    <div>
      <Button
        variant="secondary"
        busy={busy}
        onClick={async () => {
          setProblem(false);
          setBusy(true);
          try {
            await download("/client-reports/" + entry.id + "/pdf", entry.filename);
          } catch {
            setProblem(true);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Download size={16} /> Скачать PDF
      </Button>
      {problem && <p role="alert">Не удалось скачать отчёт. Обновите список и проверьте доступ.</p>}
    </div>
  );
}

function Catalogue() {
  const [search, setSearch] = useState("");
  const list = useData<ReportEntry[]>("/client-reports");
  const rows = list.data || [];
  const filtered = rows.filter((row) =>
    (row.title + " " + row.campaign).toLocaleLowerCase("ru").includes(search.toLocaleLowerCase("ru").trim()),
  );
  return (
    <>
      <div className="edition-heading">
        <div>
          <h1>Утверждённые отчёты</h1>
          <p>Последние версии, доступные вашей организации</p>
        </div>
        {rows.length > 5 && (
          <label className="edition-search">
            <Search size={18} />
            <input
              placeholder="Поиск по имени или кампании"
              aria-label="Поиск по имени или кампании"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        )}
      </div>
      <LoadState loading={list.loading} error={list.error}>
        {!rows.length ? (
          <div className="edition-box">Доступных отчётов пока нет.</div>
        ) : !filtered.length ? (
          <div className="edition-box">По этому запросу отчётов нет.</div>
        ) : (
          (["team", "individual"] as const).map((kind) => {
            const entries = filtered
              .filter((r) => r.kind === kind)
              .sort((a, b) => a.title.localeCompare(b.title, "ru"));
            if (!entries.length) return null;
            const Icon = kind === "team" ? Users : FileText;
            return (
              <section key={kind} className="edition-list">
                <h2>
                  {kind === "team" ? "Командные" : "Индивидуальные"} <span>{entries.length}</span>
                </h2>
                <div className="edition-box edition-flush">
                  {entries.map((row) => (
                    <div key={row.id} className="edition-row">
                      <span className="edition-icon">
                        <Icon size={21} />
                      </span>
                      <div className="edition-grow">
                        <strong>{row.title}</strong>
                        <p>
                          {row.campaign} · {reportDate(row.approvedAt)} · Версия&nbsp;{row.version}
                        </p>
                      </div>
                      <div className="edition-actions">
                        <Link className="btn primary" prefetch={false} href={"/client-reports/" + row.id}>
                          Просмотр
                        </Link>
                        <DocumentFile entry={row} />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })
        )}
      </LoadState>
    </>
  );
}

function ReportPage({ id }: { id: string }) {
  const { loading, error, data } = useData<PublicReport>("/client-reports/" + id);
  return (
    <>
      <Link className="edition-back" href="/client-reports">
        <ArrowLeft size={17} />
        Все отчёты
      </Link>
      <LoadState
        loading={loading}
        error={error ? "Эта версия больше недоступна. Вернитесь к списку утверждённых отчётов." : ""}
      >
        {data && (
          <>
            <div className="edition-heading">
              <span className="edition-status">
                <CheckCircle2 size={17} />
                Утверждён {reportDate(data.approvedAt)} · Версия {data.version}
              </span>
              <DocumentFile entry={data} />
            </div>
            <ReadingView document={data.document} />
          </>
        )}
      </LoadState>
    </>
  );
}

export function CustomerPortal({
  path,
  me,
  brand,
  signOut,
}: {
  path: string;
  me: Session;
  brand: ReactNode;
  signOut: () => Promise<void>;
}) {
  const id = /^\/client-reports\/([\w-]+)$/.exec(path)?.[1];
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const reread = () => {
      if (document.visibilityState === "visible") setRefresh((v) => v + 1);
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) reread();
    };
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", reread);
    return () => {
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", reread);
    };
  }, []);
  return (
    <div className="customer-portal" lang="ru">
      <header className="customer-header">
        <div>
          {brand}
          <div className="edition-grow">
            <strong>{me.organization.name}</strong>
            <p>{me.user.name} · Заказчик</p>
          </div>
          <button
            type="button"
            onClick={() => signOut().catch(() => setError("Не удалось выйти. Повторите попытку."))}
          >
            <LogOut size={18} />
            Выйти
          </button>
        </div>
      </header>
      <main key={refresh}>
        {error && <p role="alert">{error}</p>}
        {id ? <ReportPage id={id} /> : <Catalogue />}
      </main>
    </div>
  );
}
