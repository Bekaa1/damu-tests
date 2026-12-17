"use client";

import { useState } from "react";
import { Sheet, RefreshCw, FileCheck2 } from "lucide-react";
import type { ImportSummary } from "../../../packages/core/report-edition";
import { Button, post, useApp } from "./ui";

async function encode(file: File) {
  if (file.size > 4 * 1024 * 1024 || !file.name.toLowerCase().endsWith(".xlsx"))
    throw new Error("Выберите файл .xlsx размером до 4 МБ.");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
    reader.readAsDataURL(file);
  });
}

export function FundImport({
  path,
  revision,
  refresh,
  dirty,
}: {
  path: string;
  revision: number;
  refresh: () => void;
  dirty: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState("");
  const { notify } = useApp();
  const changed =
    !!summary &&
    (summary.individual > 0 ||
      summary.team ||
      summary.edits > 0 ||
      summary.targets > 0 ||
      summary.teamChanges > 0);
  async function act(apply: boolean) {
    setBusy(true);
    setError("");
    try {
      const result = await post<ImportSummary>(path + "/fund", {
        revision,
        intent: apply ? "apply" : "preview",
        file: file ? await encode(file) : undefined,
        fingerprint: apply ? summary?.fingerprint : undefined,
      });
      if (apply) {
        notify(
          "Новых индивидуальных черновиков — " +
            result.individual +
            ". " +
            (result.team ? "Командный отчёт обновлён." : "Командный отчёт без изменений."),
        );
        setSummary(null);
        setFile(null);
        refresh();
      } else setSummary(result);
    } catch (e) {
      setSummary(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="edition-box fund-import">
      <summary>
        <Sheet size={20} /> Загрузка Excel и обновление черновиков
      </summary>
      <div className="edition-stack">
        <p>
          Загрузите заполненный шаблон или оставьте поле пустым для обновления по данным платформы. Строки
          сверяются по коду и ФИО. Пустые ячейки сохраняют прежние значения. Уже утверждённые версии останутся
          без изменений.
        </p>
        <div className="edition-actions">
          <label className="fund-picker">
            Шаблон эксперта, XLSX до 4 МБ
            <span>{file?.name || "Выбрать файл Excel"}</span>
            <input
              type="file"
              accept=".xlsx"
              disabled={busy}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setSummary(null);
                setError("");
                e.target.value = "";
              }}
            />
          </label>
          {file && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setFile(null);
                setSummary(null);
                setError("");
              }}
            >
              Убрать файл
            </Button>
          )}
          <Button variant="secondary" busy={busy} disabled={dirty} onClick={() => act(false)}>
            <RefreshCw size={16} />
            {file ? "Проверить файл" : "Проверить и обновить"}
          </Button>
        </div>
        {dirty && <p>Сохраните изменения в текстах эксперта перед обновлением группы.</p>}
        {error && <p role="alert">{error}</p>}
        {summary && (
          <div className="edition-stack fund-result" aria-live="polite">
            <div>
              <strong>
                {changed
                  ? "Предварительная проверка. Данные ещё не сохранены."
                  : "Все версии актуальны. Новых данных нет."}
              </strong>
              {file && (
                <p>
                  Сопоставлено строк — {summary.matched}. Строк с изменениями — {summary.changed}, всего полей
                  — {summary.edits}. Целевых уровней — {summary.targets}. Командных полей —{" "}
                  {summary.teamChanges}.
                </p>
              )}
              <p>
                Завершили все тесты — {summary.completed}. Без номера профиля — {summary.missingProfiles}. Без
                полного набора оценок — {summary.missingScores}. Без КПД — {summary.missingKpi}.
              </p>
              {changed && (
                <p>
                  Новых индивидуальных версий — {summary.individual}.{" "}
                  {summary.team
                    ? "Командная версия будет собрана после индивидуальных."
                    : "Командная версия не изменится."}{" "}
                  Для публикации по-прежнему потребуется отдельное утверждение и доступ.
                </p>
              )}
            </div>
            {changed && (
              <div className="edition-actions">
                <Button busy={busy} disabled={dirty} onClick={() => act(true)}>
                  <FileCheck2 size={16} />
                  Сохранить черновики
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setSummary(null)}>
                  Отмена
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
