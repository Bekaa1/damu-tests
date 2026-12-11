"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Button, LoadState, PageTitle, Panel, post, useApp, useData } from "./ui";

type Status = "unassigned" | "assigned" | "connecting" | "recording" | "processing" | "completed" | "interrupted";
type Row = { id: string; name: string; unit: string; position: string; status: Status };

const labels = {
  unassigned: ["Не назначено", "Тағайындалмаған"],
  assigned: ["Назначено", "Тағайындалды"],
  connecting: ["Подключается", "Қосылуда"],
  recording: ["Идёт запись", "Жазба жүріп жатыр"],
  processing: ["Сохранение", "Сақталуда"],
  completed: ["Завершено", "Аяқталды"],
  interrupted: ["Требуется новая запись", "Жаңа жазба қажет"],
} satisfies Record<Status, [string, string]>;

export function InterviewAdmin() {
  const { t, campaign, campaigns } = useApp();
  const { data, loading, error, refreshSilently } = useData<Row[]>(
    campaign ? "/interviews?campaignId=" + encodeURIComponent(campaign) : null,
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const open = campaigns.find(item => item.id === campaign)?.status === "active";
  const available = (data ?? []).filter(row => row.status === "unassigned");
  const toAssign = available.filter(row => selected.includes(row.id)).map(row => row.id);
  const all = available.length > 0 && available.length === toAssign.length;

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshSilently();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshSilently]);

  async function assign() {
    setBusy(true);
    setFailure("");
    setMessage("");
    try {
      const { count } = await post<{ count: number }>("/interviews/assign", { campaignId: campaign, membershipIds: toAssign });
      setSelected([]);
      setMessage(t("Назначено интервью — " + count, "Тағайындалған сұхбаттар — " + count));
      await refreshSilently();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle title={t("Интервью сотрудников", "Қызметкерлердің сұхбаттары")} />
      <Panel>
        <div className="interview-admin-actions">
          <Button onClick={() => void assign()} busy={busy} disabled={!open || toAssign.length === 0}>
            {t("Назначить интервью", "Сұхбат тағайындау")}{toAssign.length ? " (" + toAssign.length + ")" : ""}
          </Button>
          <Link className="text-link" href="/video">{t("Эфир и видеозаписи", "Эфир мен бейнежазбалар")}</Link>
        </div>
        {message && <p role="status">{message}</p>}
        {failure && <p role="alert">{failure}</p>}
        <LoadState loading={loading} error={error}>
          <div className="interview-table">
            <table>
              <thead><tr>
                <th>
                  <input type="checkbox" checked={all} disabled={!open || !available.length || busy}
                    aria-label={t("Выбрать всех без назначения", "Сұхбат тағайындалмағандардың барлығын таңдау")}
                    onChange={() => setSelected(all ? [] : available.map(row => row.id))} />
                </th>
                <th>{t("Сотрудник", "Қызметкер")}</th>
                <th>{t("Подразделение", "Бөлімше")}</th>
                <th>{t("Статус", "Күйі")}</th>
              </tr></thead>
              <tbody>
                {(data ?? []).map(row => (
                  <tr key={row.id}>
                    <td>{row.status === "unassigned" && open && (
                      <input type="checkbox" aria-label={row.name} checked={selected.includes(row.id)} disabled={busy}
                        onChange={event => {
                          const checked = event.target.checked;
                          setSelected(prev => checked ? [...prev, row.id] : prev.filter(id => id !== row.id));
                        }} />
                    )}</td>
                    <td><strong>{row.name}</strong><div className="text-small">{row.position}</div></td>
                    <td>{row.unit}</td>
                    <td><Badge status={row.status === "completed" ? "completed" : row.status === "recording" ? "in_progress" : "not_started"}>
                      {t(...labels[row.status])}
                    </Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </LoadState>
      </Panel>
    </div>
  );
}