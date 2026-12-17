"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ReportReviewAction } from "./report-review";
import { REPORT_POLICY_VERSION } from "../../../packages/core/report-policy";
import { excludedFromTeam } from "../../../packages/core/team-decision";
import {
  FileText,
  Users,
  Sparkles,
  Download,
  Eye,
  Clock3,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import {
  useApp,
  useData,
  post,
  download,
  PageTitle,
  Panel,
  Button,
  Empty,
  LoadState,
  Avatar,
} from "./ui";

type ReportRow = {
  policyVersion?: string;
  id: string;
  membershipId: string | null;
  kind: string;
  language: string;
  readyAt?: string;
  assessmentCompletedAt?: string;
  generationMode?: string;
  status: string;
  createdAt: string;
  error: string | null;
  participantCount: number;
  createdByName?: string;
};
const inProgress = (report?: ReportRow) =>
  Boolean(report && ["pending", "processing"].includes(report.status));

async function previewPdf(id: string, language: string) {
  const win = window.open("", "_blank");
  if (!win) throw new Error("Разрешите открытие вкладки для просмотра PDF");
  win.opener = null;
  win.document.title = language === "kk" ? "Есепті көру" : "Просмотр отчёта";
  win.document.body.textContent =
    language === "kk" ? "PDF дайындалуда…" : "Подготавливаем PDF…";
  win.document.body.style.cssText =
    "font:18px Arial,sans-serif;color:#243746;padding:32px";
  try {
    const org = localStorage.getItem("assessflow.org");
    const response = await fetch("/api/generated-reports/" + id + "/pdf", {
      headers: org ? { "x-organization-id": org } : {},
    });
    if (!response.ok)
      throw new Error(
        (await response.json()).message || "Не удалось открыть отчёт",
      );
    const url = URL.createObjectURL(await response.blob());
    win.location.replace(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) {
    win.close();
    throw error;
  }
}

function ReportState({ report, internal = false }: { report?: ReportRow; internal?: boolean }) {
  const { t, me } = useApp();
  if (!report)
    return (
      <span className="text-muted">{t("Не сформирован", "Жасалмаған")}</span>
    );
  if (report.kind === "team" && report.participantCount < 5)
    return <span className="text-muted">{t("Командный отчёт скрыт: менее 5 участников", "Командалық есеп жасырылған: 5 қатысушыдан аз")}</span>;
  if (internal && report.status === "completed")
    return <span className="report-state"><FileText size={16}/>Черновик, тесты</span>;
  if (
    report.status === "completed" &&
    report.policyVersion !== REPORT_POLICY_VERSION
  )
    return (
      <span className="text-muted">
        {t("Нужна новая версия отчёта", "Есептің жаңа нұсқасы қажет")}
      </span>
    );
  if (report.status === "completed")
    return (
      <div>
        <span className="report-state ready">
          <CheckCircle2 size={16} />
          {t("Готов", "Дайын")}
        </span>
        {report.generationMode === "data" && (
          <p className="text-small text-muted">
            {t(
              "Базовый отчёт по данным. Расширенный анализ можно сформировать новой версией.",
              "Деректер бойынша негізгі есеп. Кеңейтілген талдауды жаңа нұсқамен жасауға болады.",
            )}
          </p>
        )}
        {report.readyAt && (
          <p className="text-small text-muted">
            {t("Доступен", "Қолжетімді")}:{" "}
            {new Date(report.readyAt).toLocaleString()}
            {report.assessmentCompletedAt && me.organization?.dataMode !== "synthetic"
              ? ` · ${Math.round((new Date(report.readyAt).getTime() - new Date(report.assessmentCompletedAt).getTime()) / 1000)} ${t("сек после завершения", "аяқталғаннан кейін сек")}`
              : ""}
          </p>
        )}
      </div>
    );
  if (inProgress(report))
    return (
      <span className="report-state">
        <Clock3 size={16} />
        {t(
          report.status === "pending" ? "В очереди" : "Формируется",
          report.status === "pending" ? "Кезекте" : "Жасалуда",
        )}
      </span>
    );
  if (report.status === "manual_review")
    return (
      <div>
        <span className="report-state">
          <AlertCircle size={16} />
          {t("На проверке у эксперта", "Сарапшы тексеруінде")}
        </span>
        <ReportReviewAction id={report.id} />
      </div>
    );
  return (
    <span className="report-state failed">
      <AlertCircle size={16} />
      {t("Не удалось сформировать", "Жасау мүмкін болмады")}
    </span>
  );
}
function PdfActions({ report }: { report: ReportRow }) {
  const { t, notify } = useApp();
  const [busy, setBusy] = useState(false);
  const currentPolicy = report.policyVersion === REPORT_POLICY_VERSION && (report.kind !== "team" || report.participantCount >= 5);
  const open = async (preview: boolean) => {
    setBusy(true);
    try {
      if (preview) await previewPdf(report.id, report.language);
      else
        await download(
          "/generated-reports/" + report.id + "/pdf",
          "AssessFlow-" + report.kind + "-" + report.language + ".pdf",
        );
    } catch (error) {
      notify((error as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="report-actions">
      <Button
        variant="secondary"
        disabled={busy || !currentPolicy}
        onClick={() => open(true)}
      >
        <Eye size={15} />
        {t("Просмотр", "Көру")}
      </Button>
      <Button busy={busy} disabled={!currentPolicy} onClick={() => open(false)}>
        <Download size={15} />
        PDF
      </Button>
      <ReportReviewAction id={report.id} />
    </div>
  );
}
function GenerationNotice() {
  const { t } = useApp();
  return (
    <div className="report-generation" role="status" aria-live="polite">
      <div>
        <Sparkles size={20} />
        <div>
          <strong>{t("Готовим отчёт", "Есеп дайындалуда")}</strong>
          <p>
            {t(
              "Анализируем результаты и составляем рекомендации. Можно продолжать работу: готовый PDF появится здесь автоматически.",
              "Нәтижелерді талдап, ұсыныстар дайындаудамыз. Жұмысты жалғастыра аласыз: дайын PDF осы жерде автоматты түрде пайда болады.",
            )}
          </p>
        </div>
      </div>
      <div className="report-indeterminate" aria-hidden="true">
        <span />
      </div>
    </div>
  );
}
export function ReportCenter({ kind }: { kind: "individual" | "team" }) {
  const { t, locale, campaign, campaigns, me, notify } = useApp();
  const people = useData<any[]>(
    campaign ? "/people?campaignId=" + campaign : null,
  );
  const reports = useData<ReportRow[]>(
    campaign
      ? "/generated-reports?campaignId=" + campaign + "&kind=" + kind
      : null,
  );
  const [busyId, setBusyId] = useState("");
  const [search, setSearch] = useState("");
  const rows = reports.data || [];
  const running = rows.some(inProgress);
  const selectedCampaign = campaigns.find((c) => c.id === campaign);
  const canGenerate = !selectedCampaign?.manualReview && (me.role === "admin" || me.role === "superadmin");
  const participants = (people.data || []).filter(
    (p) => p.role === "employee" && p.total > 0 && (kind === "individual" || p.teamDecision?.inScope !== false),
  );
  const ready = participants.filter((p) => p.status === "completed").length;
  const eligibleTeam = participants.filter((p) => p.status === "completed" && !excludedFromTeam(p)).length;
  const withScores = participants.filter((p) =>
    p.results?.some((r: any) => r.score),
  ).length;
  const current = rows.find((r) => r.language === locale);
  const { refreshSilently } = reports;
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshSilently();
    };
    const timer = window.setInterval(refreshWhenVisible, running ? 3000 : 8000);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [running, refreshSilently]);
  const generate = async (membershipId?: string, regenerate = false) => {
    setBusyId(membershipId || "team");
    try {
      await post("/generated-reports", {
        campaignId: campaign,
        kind,
        language: locale,
        ...(membershipId ? { membershipId } : {}),
        regenerate,
      });
      await refreshSilently();
      notify(
        t(
          "Отчёт формируется. Готовый файл появится здесь.",
          "Есеп жасалуда. Дайын файл осы жерде пайда болады.",
        ),
      );
    } catch (error) {
      notify((error as Error).message, "error");
    } finally {
      setBusyId("");
    }
  };
  const timestamp = (value: string) =>
    new Date(value).toLocaleString(locale === "ru" ? "ru-RU" : "kk-KZ", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  return (
    <>
      <PageTitle
        title={
          kind === "team"
            ? t("Командные отчёты", "Командалық есептер")
            : t("Индивидуальные отчёты", "Жеке есептер")
        }
        description={selectedCampaign?.manualReview ? "Внутренние отчёты по тестам и история версий." : t(
          "Наглядные результаты, персональные выводы и практические рекомендации.",
          "Көрнекі нәтижелер, жеке қорытындылар және практикалық ұсыныстар.",
        )}
      />
      <nav
        className="report-tabs"
        aria-label={t("Виды отчётов", "Есеп түрлері")}
      >
        <Link
          href="/reports"
          aria-current={kind === "individual" ? "page" : undefined}
        >
          <FileText size={18} />
          {t("Индивидуальные", "Жеке")}
        </Link>
        <Link
          href="/team-reports"
          aria-current={kind === "team" ? "page" : undefined}
        >
          <Users size={18} />
          {t("Командные", "Командалық")}
        </Link>
        {selectedCampaign?.canApprove && <Link href="/report-review">
          <FileText size={18} />Проверка и утверждение
        </Link>}
        {campaign && me.role === "superadmin" && me.organization?.purpose !== "pilot" && (
          <Link href="/report-access"><Users size={18} />Доступ заказчика</Link>
        )}
      </nav>
      {selectedCampaign?.manualReview && <div className="notice">
        <FileText size={18} />
        <div><strong>Черновик, тесты</strong><br />Здесь сохранены внутренние версии. Заказчик видит только отчёты, утверждённые назначенным экспертом.</div>
      </div>}
      {!campaign ? (
        <Empty
          title={t("Выберите кампанию оценки", "Бағалау науқанын таңдаңыз")}
        />
      ) : (
        <LoadState
          loading={people.loading || reports.loading}
          error={people.error || reports.error}
        >
          {!selectedCampaign?.manualReview && <section className="report-intro">
            <div>
              <span className="report-eyebrow">
                {kind === "team"
                  ? t("КОМАНДА В ЦЕЛОМ", "БҮКІЛ КОМАНДА")
                  : t("РАЗВИТИЕ КАЖДОГО УЧАСТНИКА", "ӘР ҚАТЫСУШЫНЫ ДАМЫТУ")}
              </span>
              <h2>
                {kind === "team"
                  ? selectedCampaign?.name
                  : t(
                      "Полная картина результатов",
                      "Нәтижелердің толық көрінісі",
                    )}
              </h2>
              <p>
                {kind === "team"
                  ? t(
                      "Краткий отчёт по тестам: групповые результаты и дополнительные источники по модели Холдинга. Не заменяет интегрированный экспертный отчёт по упражнениям и интервью.",
                      "Тесттер бойынша қысқаша есеп: топтық нәтижелер және Холдинг моделі бойынша қосымша дереккөздер. Жаттығулар мен сұхбатқа негізделген біріктірілген сараптамалық есепті алмастырмайды.",
                    )
                  : t(
                      "Графики по тестам, сильные стороны, зоны развития и индивидуальный план с конкретными действиями и сроками.",
                      "Тест графиктері, күшті жақтар, даму бағыттары және нақты әрекеттері мен мерзімдері бар жеке жоспар.",
                    )}
              </p>
              <div className="report-intro-meta">
                <span>{t("PDF · формат А4", "PDF · А4 пішімі")}</span>
                <span>{locale === "ru" ? "Русский" : "Қазақша"}</span>
                <span>
                  {t(
                    "Скачивание сразу после генерации",
                    "Жасалғаннан кейін бірден жүктеу",
                  )}
                </span>
              </div>
            </div>
            <div className="report-intro-count">
              <strong>
                {kind === "team" ? withScores : ready}
                <small> / {participants.length}</small>
              </strong>
              <span>
                {kind === "team"
                  ? t("участников с результатами", "нәтижесі бар қатысушылар")
                  : t("готовы к формированию отчёта", "есеп жасауға дайын")}
              </span>
            </div>
          </section>}
          {running ? <GenerationNotice /> : null}
          {kind === "team" ? (
            <>
              <Panel
                title={t(
                  "Отчёт по выбранной кампании",
                  "Таңдалған науқан бойынша есеп",
                )}
              >
                <div className="panel-body report-team-current">
                  <div>
                    <ReportState report={current} internal={selectedCampaign?.manualReview} />
                    <p className="text-muted">
                      {selectedCampaign?.manualReview && !current ? "Внутренних версий пока нет." : current
                        ? timestamp(current.createdAt)
                        : t(
                            "AI подготовит выводы и рекомендации по доступным результатам участников.",
                            "AI қатысушылардың қолжетімді нәтижелері бойынша қорытындылар мен ұсыныстар дайындайды.",
                          )}
                    </p>
                    {eligibleTeam < 5 ? <p className="text-muted">{t("менее 5 участников — командные результаты не раскрываются", "5 қатысушыдан аз — командалық нәтижелер ашылмайды")}</p> : null}
                    {current?.status === "failed" ? (
                      <p role="alert">{current.error}</p>
                    ) : null}
                  </div>
                  <div className="report-actions">
                    {current?.status === "completed" ? (
                      <PdfActions report={current} />
                    ) : null}
                    {canGenerate ? (
                      <Button
                        variant={
                          current?.status === "completed"
                            ? "secondary"
                            : "primary"
                        }
                        busy={busyId === "team"}
                        disabled={
                          eligibleTeam < 5 ||
                          inProgress(current) ||
                          current?.status === "manual_review"
                        }
                        onClick={() =>
                          generate(undefined, current?.status === "completed")
                        }
                      >
                        <Sparkles size={16} />
                        {current?.status === "completed"
                          ? t("Сформировать заново", "Қайта жасау")
                          : t("Сформировать отчёт", "Есеп жасау")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </Panel>
              <Panel
                className="section-gap"
                title={t(
                  "История командных отчётов",
                  "Командалық есептер тарихы",
                )}
              >
                {!rows.length ? (
                  <Empty title={t("Отчётов пока нет", "Әзірге есептер жоқ")} />
                ) : (
                  <div className="report-history">
                    {rows.map((row) => (
                      <div key={row.id}>
                        <div>
                          <strong>{timestamp(row.createdAt)}</strong>
                          <p className="text-muted">
                            {row.participantCount} {t("участников", "қатысушы")}{" "}
                            · {row.language.toUpperCase()} ·{" "}
                            {t("Сформировал", "Жасаған")}:{" "}
                            {row.createdByName || "—"}
                          </p>
                        </div>
                        <ReportState report={row} internal={selectedCampaign?.manualReview} />
                        {row.status === "completed" ? (
                          <PdfActions report={row} />
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
            </>
          ) : (
            <Panel
              title={t("Отчёты участников", "Қатысушылардың есептері")}
              action={
                <label className="report-search">
                  <span className="sr-only">
                    {t("Поиск участника", "Қатысушыны іздеу")}
                  </span>
                  <input
                    placeholder={t("Найти участника", "Қатысушыны табу")}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
              }
            >
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t("УЧАСТНИК", "ҚАТЫСУШЫ")}</th>
                      <th>{t("ТЕСТЫ", "ТЕСТТЕР")}</th>
                      <th>{t("AI-ОТЧЁТ", "AI-ЕСЕП")}</th>
                      <th>{t("ДЕЙСТВИЯ", "ӘРЕКЕТТЕР")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {participants
                      .filter((p) =>
                        (p.user.name + " " + p.unit)
                          .toLocaleLowerCase()
                          .includes(search.toLocaleLowerCase()),
                      )
                      .map((p) => {
                        const report = rows.find(
                          (r) =>
                            r.membershipId === p.id && r.language === locale,
                        );
                        const history = rows.filter(
                          (r) =>
                            r.membershipId === p.id && r.status === "completed",
                        );
                        return (
                          <tr key={p.id}>
                            <td>
                              <Link
                                href={"/people/" + p.id}
                                className="cell-person"
                              >
                                <Avatar name={p.user.name} />
                                <div>
                                  <strong>{p.user.name}</strong>
                                  <small>{p.unit}</small>
                                </div>
                              </Link>
                            </td>
                            <td>
                              {p.completed} / {p.total}
                            </td>
                            <td>
                              <ReportState report={report} internal={selectedCampaign?.manualReview} />
                              {report?.createdByName ? (
                                <p className="text-small text-muted">
                                  {t("Сформировал", "Жасаған")}:{" "}
                                  {report.createdByName}
                                </p>
                              ) : null}
                              {report?.error ? (
                                <p className="text-small text-muted">
                                  {report.error}
                                </p>
                              ) : null}
                              {history.length ? (
                                <details className="report-version-list">
                                  <summary>
                                    {t("История файлов", "Файлдар тарихы")} (
                                    {history.length})
                                  </summary>
                                  {history.map((r) => (
                                    <button
                                      key={r.id}
                                      type="button"
                                      disabled={
                                        r.policyVersion !==
                                        REPORT_POLICY_VERSION
                                      }
                                      onClick={() =>
                                        download(
                                          "/generated-reports/" + r.id + "/pdf",
                                          "AssessFlow-" + r.language + ".pdf",
                                        ).catch((e) =>
                                          notify(e.message, "error"),
                                        )
                                      }
                                    >
                                      {timestamp(r.createdAt)} ·{" "}
                                      {r.language.toUpperCase()} ·{" "}
                                      {r.createdByName || "—"}{" "}
                                      <Download size={13} />
                                    </button>
                                  ))}
                                </details>
                              ) : null}
                            </td>
                            <td>
                              <div className="report-row-actions">
                                {report?.status === "completed" ? (
                                  <PdfActions report={report} />
                                ) : null}
                                {canGenerate ? (
                                  <Button
                                    variant={
                                      report?.status === "completed"
                                        ? "ghost"
                                        : "secondary"
                                    }
                                    busy={busyId === p.id}
                                    disabled={
                                      p.status !== "completed" ||
                                      inProgress(report) ||
                                      report?.status === "manual_review"
                                    }
                                    onClick={() =>
                                      generate(
                                        p.id,
                                        report?.status === "completed",
                                      )
                                    }
                                  >
                                    <Sparkles size={15} />
                                    {report?.status === "completed"
                                      ? t(
                                          "Сформировать новую версию",
                                          "Жаңа нұсқасын жасау",
                                        )
                                      : t("Сформировать", "Жасау")}
                                  </Button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              {!participants.length ? (
                <Empty
                  title={t(
                    "В кампании пока нет участников",
                    "Науқанда әзірге қатысушылар жоқ",
                  )}
                />
              ) : null}
            </Panel>
          )}
        </LoadState>
      )}
    </>
  );
}
