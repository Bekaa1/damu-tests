"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, ShieldCheck, UserCheck } from "lucide-react";
import { rightsLabels, type GrantData, type ReportRights } from "../../../packages/core/report-edition";
import { Button, LoadState, post, useData, useApp } from "./ui";
import { reportDate } from "./report-document";

const emptyGrant = {
  email: "",
  name: "",
  writtenReference: "",
  individual: false,
  team: false,
  risks: false,
  manager: false,
};
const keys = Object.keys(rightsLabels) as (keyof ReportRights)[];
const actionTitles: Record<string, string> = {
  "report.customer_login": "Вход в кабинет",
  "report.opened": "Просмотр",
  "report.pdf": "Скачивание PDF",
};

export function ReportAccess() {
  const { campaign, notify, reload } = useApp();
  const path = "/report-access/" + encodeURIComponent(campaign);
  const { data, loading, error, refresh } = useData<GrantData>(path);
  const [busy, setBusy] = useState(false);
  const [reviewer, setReviewer] = useState("");
  const [form, setForm] = useState(emptyGrant);
  const [credentials, setCredentials] = useState<{ email: string; password: string } | null>(null);
  const [editing, setEditing] = useState(false);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      refresh();
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }
  const assigned = data?.experts.find((e) => e.id === data.reviewerId);
  return (
    <div className="edition-work">
      <Link href="/reports" className="edition-back">
        <ArrowLeft size={17} />К отчётам
      </Link>
      <div className="edition-heading">
        <div>
          <h1>Доступ заказчика</h1>
          <p>Права действуют только в выбранной кампании.</p>
        </div>
      </div>
      <LoadState loading={loading} error={error}>
        {data && (
          <div className="edition-stack">
            <section className="edition-box">
              <h2>
                <UserCheck size={20} /> Ответственный эксперт
              </h2>
              {data.reviewerId ? (
                <p>
                  {assigned
                    ? assigned.name + " · " + assigned.email
                    : "Проверьте назначения ответственного эксперта."}
                </p>
              ) : (
                <form
                  className="edition-stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const selected = data.experts.find((item) => item.id === reviewer);
                    if (
                      !selected ||
                      !confirm(
                        "Закрепить право утверждения за экспертом " +
                          selected.name +
                          "? В этой кампании старые отчёты останутся внутренними черновиками. Изменить эксперта в этом разделе будет нельзя.",
                      )
                    )
                      return;
                    void run(async () => {
                      await post(path + "/configure", { reviewerId: reviewer });
                      await reload();
                      notify("Эксперт назначен. Доступ заказчику пока закрыт.");
                    });
                  }}
                >
                  <p>
                    Только этот эксперт сможет исключать участников из командной статистики и утверждать
                    отчёты. Предыдущие версии сохранятся в истории.
                  </p>
                  <label>
                    Эксперт с назначенными участниками
                    <select required value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
                      <option value="">Выберите эксперта</option>
                      {data.experts.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name} · {e.email}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div>
                    <Button disabled={!reviewer} busy={busy}>
                      Назначить эксперта
                    </Button>
                  </div>
                </form>
              )}
            </section>
            {data.reviewerId && (
              <>
                {credentials && (
                  <section className="edition-box edition-signal" role="status">
                    <h2>Создан отдельный кабинет</h2>
                    <p>{credentials.email}</p>
                    <p>Пароль показывается один раз. Передайте его получателю защищённым способом.</p>
                    <code>{credentials.password}</code>
                    <div>
                      <Button variant="secondary" onClick={() => setCredentials(null)}>
                        Скрыть пароль
                      </Button>
                    </div>
                  </section>
                )}
                <section className="edition-box">
                  <h2>
                    <ShieldCheck size={20} />
                    {editing ? "Изменить права" : "Выдать доступ по письму"}
                  </h2>
                  {!(data.available.individual || data.available.team) ? (
                    <p>
                      Выдача доступа откроется, когда эксперт утвердит первый отчёт. До этого ни у кого из
                      заказчиков нет доступа к материалам кампании.
                    </p>
                  ) : (
                    <form
                      className="edition-stack"
                      id="grant-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (
                          !confirm(
                            "Предоставить " + form.email + " доступ к выбранным отчётам этой кампании?",
                          )
                        )
                          return;
                        void run(async () => {
                          const result = await post(path + "/grants", form);
                          setCredentials(
                            result.password ? { email: result.email, password: result.password } : null,
                          );
                          setForm(emptyGrant);
                          setEditing(false);
                          notify("Права сохранены");
                        });
                      }}
                    >
                      <p>
                        Заказчик увидит все утверждённые отчёты выбранного вида в этой кампании. Для него
                        используется отдельная учётная запись.
                      </p>
                      <div className="edition-cols">
                        <label>
                          Фамилия и имя
                          <input
                            required
                            minLength={2}
                            maxLength={150}
                            value={form.name}
                            readOnly={editing}
                            onChange={(e) => setForm({ ...form, name: e.target.value })}
                          />
                        </label>
                        <label>
                          Рабочая почта
                          <input
                            type="email"
                            required
                            value={form.email}
                            readOnly={editing}
                            onChange={(e) => setForm({ ...form, email: e.target.value })}
                          />
                        </label>
                      </div>
                      <label>
                        Основание доступа
                        <input
                          required
                          minLength={4}
                          maxLength={400}
                          placeholder="Номер и дата письма Фонда"
                          value={form.writtenReference}
                          onChange={(e) => setForm({ ...form, writtenReference: e.target.value })}
                        />
                      </label>
                      <div className="edition-cols">
                        {keys.map((k) => {
                          const disabled = (k === "team" || k === "individual") && !data.available[k];
                          return (
                            <label className="edition-check" key={k}>
                              <input
                                type="checkbox"
                                checked={form[k]}
                                disabled={disabled}
                                onChange={(e) => setForm({ ...form, [k]: e.target.checked })}
                              />
                              {rightsLabels[k]}
                              {disabled ? " · ещё не утверждён" : ""}
                            </label>
                          );
                        })}
                      </div>
                      <div className="edition-actions">
                        <Button busy={busy} disabled={!form.individual && !form.team}>
                          {editing ? "Сохранить права" : "Выдать доступ"}
                        </Button>
                        {editing && (
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setForm(emptyGrant);
                              setEditing(false);
                            }}
                          >
                            Отменить
                          </Button>
                        )}
                      </div>
                    </form>
                  )}
                </section>
                <section className="edition-box">
                  <h2>Получатели</h2>
                  {!data.recipients.length && <p>Доступ пока никому не выдан.</p>}
                  {data.recipients.map((g) => (
                    <div className="edition-row" key={g.membershipId}>
                      <div className="edition-grow">
                        <strong>{g.name}</strong>
                        <p>
                          {g.email} · {g.writtenReference}
                        </p>
                        <p>
                          {g.revokedAt
                            ? "Доступ отозван " + reportDate(g.revokedAt)
                            : keys
                                .filter((k) => g[k])
                                .map((k) => rightsLabels[k])
                                .join(" · ")}
                        </p>
                      </div>
                      <div className="edition-actions">
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() => {
                            setCredentials(null);
                            setForm({
                              name: g.name,
                              email: g.email,
                              writtenReference: g.revokedAt ? "" : g.writtenReference,
                              individual: g.individual && data.available.individual,
                              team: g.team && data.available.team,
                              risks: g.risks,
                              manager: g.manager,
                            });
                            setEditing(true);
                            document.getElementById("grant-form")?.scrollIntoView({ block: "center" });
                          }}
                        >
                          {g.revokedAt ? "Назначить заново" : "Изменить"}
                        </Button>
                        {!g.revokedAt && (
                          <Button
                            variant="ghost"
                            disabled={busy}
                            onClick={() => {
                              if (confirm("Отозвать доступ для " + g.name + " и завершить активные сеансы?"))
                                void run(async () => {
                                  await post(path + "/grants/" + g.membershipId + "/revoke");
                                  setCredentials(null);
                                  setEditing(false);
                                  setForm(emptyGrant);
                                  notify("Доступ отозван");
                                });
                            }}
                          >
                            Отозвать
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </section>
                <section className="edition-box">
                  <h2>Журнал доступа</h2>
                  <p>Последние 100 событий по времени Казахстана</p>
                  {data.events.map((event, i) => (
                    <div className="edition-row" key={i}>
                      <div className="edition-grow">
                        <strong>{event.actor}</strong>
                        <p>
                          {actionTitles[event.action]}
                          {event.title && " · " + event.title}
                        </p>
                      </div>
                      <time>{reportDate(event.createdAt, true)}</time>
                    </div>
                  ))}
                </section>
              </>
            )}
          </div>
        )}
      </LoadState>
    </div>
  );
}
