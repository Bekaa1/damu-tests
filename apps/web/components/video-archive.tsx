"use client";
import { useEffect, useRef, useState } from "react";
import { api, Button, post, useApp } from "./ui";

type Row = {
  id: string;
  name: string;
  test: Record<string, string>;
  kind?: "test" | "interview";
  state: "ready" | "recording" | "processing" | "conversion_failed";
  started: string;
  ended?: string;
  expires?: string;
};
function Stream({ id, withAudio }: { id: string; withAudio: boolean }) {
  const { t } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    async function open() {
      const [{ Room, RoomEvent, Track }, access] = await Promise.all([
        import("livekit-client"),
        post("/video/" + id + "/watch"),
      ]);
      if (cancelled) return;
      const room = new Room();
      stop = () => {
        void room.disconnect();
      };
      room
        .on(RoomEvent.TrackSubscribed, (track) => {
          if (!cancelled && video.current &&
              (track.kind === Track.Kind.Video || (withAudio && track.kind === Track.Kind.Audio)))
            track.attach(video.current);
        })
        .on(RoomEvent.Disconnected, () => {
          if (!cancelled) setError("ended");
        });
      await room.connect(access.url, access.token);
      if (cancelled) stop();
    }
    void open().catch((e: Error) => {
      if (!cancelled) setError(e.message);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [id, withAudio]);
  return (
    <>
      {error && (
        <p role="status">
          {error === "ended" ? t("Эфир завершён", "Эфир аяқталды") : error}
        </p>
      )}
      <video
        ref={video}
        muted={!withAudio}
        playsInline
        autoPlay
        controls
        style={{ width: "100%", maxWidth: 640, background: "#142631" }}
      />
    </>
  );
}
export function VideoArchive() {
  const { me, t, loc, locale, campaign } = useApp();
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState("");
  const [kind, setKind] = useState<"all" | "test" | "interview">("all");
  const [playbackError, setPlaybackError] = useState("");
  const visible = kind === "all" ? rows : rows.filter(row => (row.kind ?? "test") === kind);
  const current = visible.find(row => row.id === selected);
  const videoUrl = (id: string, action: "download" | "play") =>
    "/api/video/" +
    id +
    "/" +
    action +
    "?organization=" +
    encodeURIComponent(me.organization.id);
  function select(id: string) {
    setPlaybackError("");
    setSelected(id);
  }
  async function retry(id: string) {
    try {
      await post("/video/" + id + "/retry");
      setRows((prev) =>
        prev.map((row) =>
          row.id === id ? { ...row, state: "processing" } : row,
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await api<Row[]>(
          "/video?campaignId=" + encodeURIComponent(campaign),
        );
        if (!closed) {
          setRows(data);
          setError("");
          setSelected((id) =>
            data.some(
              (r) =>
                r.id === id && (r.state === "recording" || r.state === "ready"),
            )
              ? id
              : "",
          );
        }
      } catch (e) {
        if (!closed) setError((e as Error).message);
      } finally {
        if (!closed) {
          setLoading(false);
          timer = setTimeout(refresh, 5000);
        }
      }
    }
    void refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [campaign]);
  const date = (value: string) =>
    new Date(value).toLocaleString(locale === "ru" ? "ru-KZ" : "kk-KZ");
  return (
    <div className="stack">
      <h1>{t("Видеозаписи", "Бейнежазбалар")}</h1>
      <div className="row">
        <Button variant={kind === "all" ? "primary" : "secondary"} aria-pressed={kind === "all"} onClick={() => setKind("all")}>
          {t("Все", "Барлығы")}
        </Button>
        <Button variant={kind === "test" ? "primary" : "secondary"} aria-pressed={kind === "test"} onClick={() => setKind("test")}>
          {t("Тесты", "Тесттер")}
        </Button>
        <Button variant={kind === "interview" ? "primary" : "secondary"} aria-pressed={kind === "interview"} onClick={() => setKind("interview")}>
          {t("Интервью", "Сұхбат")}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {current && (
        <section className="panel stack">
          <h2>
            {current.name} · {loc(current.test)}
          </h2>
          {current.state === "recording" ? (
            <Stream key={current.id} id={current.id} withAudio={current.kind === "interview"} />
          ) : (
            <>
              <video
                key={current.id}
                src={videoUrl(current.id, "play")}
                controls
                autoPlay
                playsInline
                aria-label={loc(current.test)}
                style={{ width: "100%", maxWidth: 640, background: "#142631" }}
                onError={() =>
                  setPlaybackError(
                    t(
                      "Не удалось открыть запись в браузере. Можно скачать MP4.",
                      "Браузерде жазбаны ашу мүмкін болмады. MP4 файлын жүктеуге болады.",
                    ),
                  )
                }
              />
              {playbackError && <p role="alert">{playbackError}</p>}
            </>
          )}
          <Button variant="secondary" onClick={() => select("")}>
            {t("Закрыть", "Жабу")}
          </Button>
        </section>
      )}
      <section className="panel">
        {loading ? (
          <p>{t("Загрузка…", "Жүктелуде…")}</p>
        ) : !visible.length ? (
          <p>
            {t(
              "В этой категории пока нет видеозаписей.",
              "Бұл санатта әзірге бейнежазбалар жоқ.",
            )}
          </p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  {[
                    t("Участник", "Қатысушы"),
                    t("Тест или интервью", "Тест немесе сұхбат"),
                    t("Начало", "Басталуы"),
                    t("Хранится до", "Сақтау мерзімі"),
                    t("Видео", "Бейне"),
                  ].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>{loc(r.test)}</td>
                    <td>{date(r.started)}</td>
                    <td>{r.expires ? date(r.expires) : "—"}</td>
                    <td>
                      {r.state === "recording" ? (
                        <Button onClick={() => select(r.id)}>
                          {t("Смотреть эфир", "Эфирді көру")}
                        </Button>
                      ) : r.state === "processing" ? (
                        <span>{t("Готовится MP4…", "MP4 дайындалуда…")}</span>
                      ) : r.state === "conversion_failed" ? (
                        <div>
                          <span>
                            {t(
                              "Не удалось подготовить MP4",
                              "MP4 дайындау мүмкін болмады",
                            )}
                          </span>{" "}
                          <Button
                            variant="secondary"
                            onClick={() => void retry(r.id)}
                          >
                            {t("Повторить", "Қайталау")}
                          </Button>
                        </div>
                      ) : (
                        <div className="row">
                          <Button
                            variant="secondary"
                            onClick={() => select(r.id)}
                          >
                            {t("Смотреть запись", "Жазбаны көру")}
                          </Button>
                          <a
                            className="text-link"
                            href={videoUrl(r.id, "download")}
                            download
                          >
                            {t("Скачать MP4", "MP4 жүктеу")}
                          </a>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
