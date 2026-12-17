"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, ClipboardCheck, FileText, Search } from "lucide-react";
import { Button, LoadState, post, useApp, useData, download } from "./ui";
import { FundImport } from "./fund-import";
import { ReadingView, reportDate } from "./report-document";
import { decisionRules, type DecisionRule } from "../../../packages/core/team-decision";
import {
  blankText,
  editorialFields,
  statusNames,
  type EditionText,
  type ReportDocument,
  type ReviewerData,
  type ReviewEdition,
} from "../../../packages/core/report-edition";

type Person = ReviewerData["people"][number];
const labels: Record<string, string> = {
  fast_answers: "Очень быстрые ответы",
  too_fast: "Очень быстрые ответы",
  straightlining: "Серии одинаковых ответов",
  same_position: "Одинаковая позиция ответов",
  attention: "Контроль внимания",
  social_desirability: "Социально желательные ответы",
  contradictions: "Противоречивые ответы",
  slow_precise: "Низкий темп при высокой точности",
  unsupported_inferences: "Выводы без опоры на текст",
  flat_profile: "Однообразный профиль",
  ranking_mismatch: "Расхождение с выбором приоритетов",
};
const isComplete = (p: Person) => p.total > 0 && p.completed === p.total;
function status(p: Person) {
  if (!isComplete(p)) return "Не завершено · " + p.completed + " из " + p.total;
  if (p.decision.state === "excluded") return "Исключён экспертом";
  if (p.decision.state === "included") return "Включён экспертом";
  return p.evidence.length ? "В статистике · есть флаги" : "В статистике";
}

function DecisionForm({ person, path, refresh }: { person: Person; path: string; refresh: () => void }) {
  const { notify } = useApp();
  const [excluded, setExcluded] = useState(person.decision.state === "excluded");
  const [rule, setRule] = useState<DecisionRule>(person.decision.rule || "expert");
  const [hide, setHide] = useState(person.decision.hidePersonality);
  const [hideMotivation, setHideMotivation] = useState(Boolean(person.decision.hideMotivation));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="edition-box">
      <h2>
        <ClipboardCheck size={19} /> Участие в командной статистике
      </h2>
      <p>
        {status(person)}
        {person.decidedAt && " · " + reportDate(person.decidedAt, true)}
      </p>
      {person.reason && <p>Последнее решение эксперта — {person.reason}</p>}
      {person.evidence.map((e) => (
        <div key={e.testId} className="edition-evidence">
          <strong>{e.title}</strong>
          <p>{[...new Set(e.flags.map((f) => labels[f] || "Требуется проверка ответов"))].join(" · ")}</p>
          {e.fast != null && (
            <p>
              Ответов быстрее 2 секунд — {e.fast} из {e.timed}. Самая длинная серия одинаковых ответов —{" "}
              {e.longestRun}.
            </p>
          )}
          {e.pendingReview && <p>Интерпретация опросника ожидает отдельной проверки в карточке участника.</p>}
        </div>
      ))}
      {isComplete(person) ? (
        <form
          className="edition-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await post(path + "/decisions/" + person.id, {
                excluded,
                rule,
                hidePersonality: hide,
                hideMotivation,
                reason,
                revision: person.decision.revision,
                evidenceKey: person.evidenceKey,
              });
              notify("Решение записано. Уже утверждённые версии сохранены.");
              refresh();
            } catch (err) {
              notify((err as Error).message, "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="edition-cols">
            <label>
              Решение
              <select
                value={excluded ? "exclude" : "keep"}
                onChange={(e) => setExcluded(e.target.value === "exclude")}
              >
                <option value="keep">Учитывать в статистике</option>
                <option value="exclude">Исключить из статистики</option>
              </select>
            </label>
            <label>
              Основание
              <select value={rule} onChange={(e) => setRule(e.target.value as DecisionRule)}>
                {Object.entries(decisionRules).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="edition-check">
            <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
            Не интерпретировать личностный профиль из-за однообразных ответов
          </label>
          <label className="edition-check">
            <input
              type="checkbox"
              checked={hideMotivation}
              onChange={(e) => setHideMotivation(e.target.checked)}
            />
            Не интерпретировать мотивационный профиль из-за однообразных ответов
          </label>
          <label>
            Обоснование для внутреннего журнала
            <textarea
              rows={2}
              required
              minLength={3}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <p>
            В отчёте указывается только выбранное основание исключения. Изменение действует для новых версий.
          </p>
          <div>
            <Button busy={busy} disabled={reason.trim().length < 3}>
              Сохранить решение
            </Button>
          </div>
        </form>
      ) : (
        <p>Незавершённые тесты и попытки с недостаточным количеством ответов не входят в статистику.</p>
      )}
    </section>
  );
}

function EditionEditor({
  path,
  latest,
  member,
  refresh,
  historical,
  changes,
  setChanges,
}: {
  path: string;
  latest?: ReviewEdition;
  member: string | null;
  refresh: () => void;
  historical: boolean;
  changes: Partial<EditionText>;
  setChanges: (patch: Partial<EditionText>) => void;
}) {
  const { notify } = useApp();
  const { data, loading, error } = useData<ReportDocument>(latest ? path + "/editions/" + latest.id : null);
  const [busy, setBusy] = useState(false);
  const values: EditionText = { ...blankText, ...data?.text, ...changes };
  const changed = Object.keys(changes).length > 0;
  async function act(action: "create" | "submit" | "approve") {
    if (
      action === "approve" &&
      !confirm(
        "Утвердить именно эту версию? Она станет доступна заказчикам с выданными правами и заменит предыдущую утверждённую версию.",
      )
    )
      return;
    setBusy(true);
    try {
      if (action === "create")
        await post(path + "/editions", {
          membershipId: member,
          previousVersion: latest?.version || 0,
          text: values,
        });
      else await post(path + "/editions/" + latest!.id, { action });
      if (action === "create") setChanges({});
      notify(
        action === "approve"
          ? "Версия утверждена"
          : action === "submit"
            ? "Отчёт на проверке"
            : "Черновик сохранён",
      );
      refresh();
    } catch (err) {
      notify((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <LoadState loading={loading} error={error}>
      {!historical && (
        <section className="edition-box edition-stack">
          <h2>
            <FileText size={19} /> Текст эксперта
          </h2>
          <p>
            Результаты тестов добавятся автоматически. В общих разделах указывайте только сведения, доступные
            всем получателям отчёта.
          </p>
          {(Object.keys(editorialFields) as (keyof EditionText)[]).map((k) => (
            <label key={k}>
              {editorialFields[k]}
              {(k === "risks" || k === "manager") && <small> · отдельное право</small>}
              <textarea
                rows={k === "conclusion" ? 4 : 2}
                maxLength={12000}
                value={values[k]}
                onChange={(e) => setChanges({ ...changes, [k]: e.target.value })}
              />
            </label>
          ))}
          <div className="edition-actions">
            <Button busy={busy} onClick={() => act("create")}>
              {latest ? "Сохранить новую версию" : "Собрать черновик"}
            </Button>
          </div>
          {changed && <p>Сохраните изменения и проверьте новую версию перед утверждением.</p>}
        </section>
      )}
      {data && latest && (
        <section className="edition-stack">
          <div className="edition-heading">
            <h2>Просмотр версии {latest.version}</h2>
            <span className="edition-status">
              {statusNames[latest.status]}
              {latest.supersededAt && " · архив"}
            </span>
            <Button
              variant="secondary"
              busy={busy}
              disabled={changed}
              onClick={async () => {
                setBusy(true);
                try {
                  const prefix = latest.approvedAt ? "" : "Черновик - ";
                  await download(
                    path + "/editions/" + latest.id + "/pdf",
                    prefix +
                      data.title.replace(/[\\/:*?"<>|]/g, " ") +
                      " - версия " +
                      latest.version +
                      ".pdf",
                  );
                } catch (e) {
                  notify((e as Error).message, "error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Скачать PDF
            </Button>
          </div>
          {data.format === "fund-person" &&
            data.sections.some((s) => s.lines.some((l) => l.includes("Данных недостаточно"))) && (
              <p>
                Есть разделы без данных. При проверке PDF сверьте объём с требованием 8–12 содержательных
                страниц без титула.
              </p>
            )}
          <ReadingView document={data} />
          {!historical && latest.status !== "approved" && (
            <div className="edition-actions">
              <Button
                disabled={changed}
                busy={busy}
                onClick={() => act(latest.status === "draft" ? "submit" : "approve")}
              >
                <CheckCircle2 size={17} />
                {latest.status === "draft" ? "Передать на проверку" : "Утвердить отчёт"}
              </Button>
            </div>
          )}
        </section>
      )}
    </LoadState>
  );
}

export function ReviewDesk() {
  const { campaign } = useApp();
  const path = "/report-review/" + encodeURIComponent(campaign);
  const { data, loading, error, refresh } = useData<ReviewerData>(path);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  const [flagged, setFlagged] = useState(false);
  // Keep unsaved expert text in memory while switching participants or
  // saving a quality decision. Never put report contents in localStorage.
  const [drafts, setDrafts] = useState<Record<string, Partial<EditionText>>>({});
  useEffect(() => {
    if (!Object.values(drafts).some((d) => Object.keys(d).length)) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [drafts]);
  const people = data?.people || [];
  const visible = people
    .filter(
      (p) =>
        (!flagged || p.evidence.length > 0) &&
        (p.name + " " + p.unit).toLowerCase().includes(query.toLowerCase().trim()),
    )
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const chosen = people.find((p) => p.id === selected);
  const included = people.filter((p) => isComplete(p) && p.decision.state !== "excluded").length;
  const excluded = people.filter((p) => isComplete(p) && p.decision.state === "excluded").length;
  const editions = (data?.editions || []).filter(
    (e) => e.subjectKey === (selected ? "person:" + selected : "team"),
  );
  const viewing = editions.find((e) => e.id === version) || editions[0];
  const draftKey = (selected || "team") + ":" + (viewing?.id || "new");
  const approved = editions.find((e) => e.status === "approved" && !e.supersededAt);
  const select = (id: string | null) => {
    setVersion("");
    setSelected(id);
    window.requestAnimationFrame(() =>
      document.getElementById("review-subject")?.scrollIntoView({ block: "start" }),
    );
  };
  return (
    <div className="edition-work">
      <Link href="/reports" className="edition-back">
        <ArrowLeft size={17} />К отчётам
      </Link>
      <div className="edition-heading">
        <div>
          <h1>Проверка и утверждение</h1>
          <p>Флаги качества сохраняются. Исключить участника можно только вручную.</p>
        </div>
      </div>
      <LoadState loading={loading} error={error}>
        {data?.fundRevision !== undefined && (
          <FundImport
            key={path + ":" + data.fundRevision}
            path={path}
            revision={data.fundRevision}
            dirty={Object.values(drafts).some((d) => Object.keys(d).length > 0)}
            refresh={() => {
              setVersion("");
              refresh();
            }}
          />
        )}
        <div className="edition-desk">
          <aside className="edition-box">
            <button className="edition-choice" aria-pressed={!selected} onClick={() => select(null)}>
              <strong>Командный отчёт</strong>
              <span>
                В статистике {included} из {people.length} · Исключено {excluded}
              </span>
            </button>
            <label className="edition-search">
              <Search size={16} />
              <input
                value={query}
                aria-label="Участник или подразделение"
                placeholder="Найти участника"
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <label className="edition-check">
              <input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} />
              Только с флагами
            </label>
            <div className="edition-roster">
              {visible.map((p) => (
                <button
                  key={p.id}
                  className="edition-choice"
                  aria-pressed={p.id === selected}
                  onClick={() => select(p.id)}
                >
                  <strong>{p.name}</strong>
                  <span>{status(p)}</span>
                </button>
              ))}
              {!visible.length && <p>Участники не найдены.</p>}
            </div>
          </aside>
          <div className="edition-stack" id="review-subject">
            <div>
              <h2>{chosen?.name || (selected ? "Участник недоступен" : "Командный отчёт")}</h2>
              {chosen?.unit && <p>{chosen.unit}</p>}
            </div>
            {chosen && (
              <DecisionForm
                key={chosen.id + ":" + chosen.decision.revision}
                person={chosen}
                path={path}
                refresh={refresh}
              />
            )}
            {(
              selected
                ? chosen && (data?.fundRevision !== undefined || isComplete(chosen))
                : (data?.fundRevision !== undefined ? people.length : included) >= 5
            ) ? (
              <>
                {!!editions.length && (
                  <label>
                    История версий
                    <select value={viewing.id} onChange={(e) => setVersion(e.target.value)}>
                      {editions.map((v) => (
                        <option key={v.id} value={v.id}>
                          Версия {v.version} · {statusNames[v.status]} · {reportDate(v.createdAt, true)}
                          {v.id === approved?.id ? " · действующая" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <EditionEditor
                  key={draftKey}
                  path={path}
                  member={selected}
                  changes={drafts[draftKey] || {}}
                  setChanges={(changes) => setDrafts((old) => ({ ...old, [draftKey]: changes }))}
                  latest={viewing}
                  historical={viewing?.id !== editions[0]?.id}
                  refresh={() => {
                    setVersion("");
                    refresh();
                  }}
                />
              </>
            ) : (
              !selected && (
                <div className="edition-box">
                  Для командного отчёта нужно минимум пять участников с завершёнными тестами.
                </div>
              )
            )}
          </div>
        </div>
      </LoadState>
    </div>
  );
}
