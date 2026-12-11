"use client";
import { LayoutGrid, List, Maximize, Pause, Play, Volume2, VolumeX } from "lucide-react";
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
type Kind = "all" | "test" | "interview";
type View = "list" | "gallery";

function Stream({
  row,
  audible,
  onToggleAudio,
}: {
  row: Row;
  audible: boolean;
  onToggleAudio: () => void;
}) {
  const { t } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [audioReady, setAudioReady] = useState(false);
  const [status, setStatus] = useState<"connecting" | "live" | "ended" | "failed">("connecting");
  const [connection, retryConnection] = useState(0);
  const id = row.id;
  const withAudio = row.kind === "interview";

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    async function open() {
      const [{ Room, RoomEvent, Track }, access] = await Promise.all([
        import("livekit-client"),
        post("/video/" + id + "/watch"),
      ]);
      if (cancelled) return;
      const room = new Room({ adaptiveStream: true });
      stop = () => {
        void room.disconnect();
      };
      room
        .on(RoomEvent.TrackSubscribed, (track) => {
          if (cancelled) return;
          if (track.kind === Track.Kind.Video && video.current) {
            track.attach(video.current);
            setStatus("live");
          }
          if (track.kind === Track.Kind.Audio && audio.current) {
            // Keep muting under the gallery's control because LiveKit's attach() unmutes audio.
            audio.current.srcObject = new MediaStream([track.mediaStreamTrack]);
            setAudioReady(true);
          }
        })
        .on(RoomEvent.TrackUnsubscribed, (track) => {
          if (cancelled) return;
          if (track.kind === Track.Kind.Video && video.current) {
            track.detach(video.current);
            setStatus("connecting");
          }
          if (track.kind === Track.Kind.Audio && audio.current) {
            audio.current.srcObject = null;
            setAudioReady(false);
          }
        })
        .on(RoomEvent.Disconnected, () => {
          if (!cancelled) setStatus("ended");
        });
      await room.connect(access.url, access.token);
      if (cancelled) stop();
    }
    void open().catch(() => {
      if (!cancelled) setStatus("failed");
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [id, withAudio, connection]);

  return (
    <div className="video-archive-player">
      <div className="video-archive-frame">
        <video ref={video} muted playsInline autoPlay aria-label={row.name} />
        {status !== "live" && (
          <p className="video-archive-stream-status" role="status">
            {status === "connecting"
              ? t("Подключение к эфиру…", "Эфирге қосылуда…")
              : status === "ended"
                ? t("Эфир завершён", "Эфир аяқталды")
                : t("Не удалось подключиться к эфиру", "Эфирге қосылу мүмкін болмады")}
          </p>
        )}
      </div>
      {status === "failed" && (
        <Button
          variant="secondary"
          onClick={() => {
            setStatus("connecting");
            retryConnection((value) => value + 1);
          }}
        >
          {t("Подключиться снова", "Қайта қосылу")}
        </Button>
      )}
      {withAudio && (
        <>
          <audio ref={audio} muted={!audible} autoPlay />
          <Button
            variant={audible ? "primary" : "secondary"}
            disabled={status !== "live" || !audioReady}
            onClick={() => {
              const media = audio.current;
              if (!media?.srcObject) return;
              media.muted = audible;
              if (!audible) void media.play().catch(() => {});
              onToggleAudio();
            }}
          >
            {audible ? <Volume2 size={16} /> : <VolumeX size={16} />}
            {audible ? t("Выключить звук", "Дыбысты өшіру") : t("Включить звук", "Дыбысты қосу")}
          </Button>
        </>
      )}
    </div>
  );
}

function timeLabel(seconds: number) {
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = String(wholeSeconds % 60).padStart(2, "0");
  return minutes + ":" + remainder;
}

function Recording({ row, src }: { row: Row; src: string }) {
  const { t } = useApp();
  const player = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [failed, setFailed] = useState(false);
  const playLabel = playing ? t("Пауза", "Кідірту") : t("Воспроизвести", "Ойнату");

  return (
    <div ref={player} className="video-archive-player">
      <div className="video-archive-frame">
        <video
          ref={video}
          src={src}
          muted={muted}
          autoPlay
          playsInline
          aria-label={row.name}
          onDurationChange={(event) => {
            const value = event.currentTarget.duration;
            setDuration(Number.isFinite(value) ? value : 0);
          }}
          onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => setFailed(true)}
        />
      </div>
      {failed ? (
        <p role="alert">
          {t(
            "Не удалось открыть запись в браузере. Можно скачать MP4.",
            "Браузерде жазбаны ашу мүмкін болмады. MP4 файлын жүктеуге болады.",
          )}
        </p>
      ) : (
        <div className="row video-archive-controls">
          <Button
            variant="secondary"
            aria-label={playLabel}
            title={playLabel}
            onClick={() => {
              const media = video.current;
              if (!media) return;
              if (media.paused) void media.play().catch(() => {});
              else media.pause();
            }}
          >
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </Button>
          <input
            type="range"
            min={0}
            max={duration}
            step={0.1}
            value={Math.min(position, duration)}
            disabled={!duration}
            aria-label={t("Позиция воспроизведения", "Ойнату орны")}
            aria-valuetext={timeLabel(position) + " / " + timeLabel(duration)}
            onChange={(event) => {
              if (video.current) video.current.currentTime = event.currentTarget.valueAsNumber;
              setPosition(event.currentTarget.valueAsNumber);
            }}
          />
          <span>{timeLabel(position)} / {timeLabel(duration)}</span>
          {row.kind === "interview" && (
            <Button
              variant={muted ? "secondary" : "primary"}
              disabled={!duration}
              onClick={() => {
                if (video.current) video.current.muted = !muted;
                setMuted(!muted);
              }}
            >
              {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              {muted ? t("Включить звук", "Дыбысты қосу") : t("Выключить звук", "Дыбысты өшіру")}
            </Button>
          )}
          <Button
            variant="secondary"
            aria-label={t("Полноэкранный режим", "Толық экран режимі")}
            title={t("Полноэкранный режим", "Толық экран режимі")}
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
              else void player.current?.requestFullscreen?.().catch(() => {});
            }}
          >
            <Maximize size={16} />
          </Button>
        </div>
      )}
    </div>
  );
}

function LiveGallery({ rows }: { rows: Row[] }) {
  const { t, loc } = useApp();
  const [pageIndex, setPageIndex] = useState(0);
  const [audioId, setAudioId] = useState("");
  const pageSize = 9;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(pageIndex, pageCount - 1);
  const items = rows.slice(page * pageSize, (page + 1) * pageSize);

  function goToPage(next: number) {
    setPageIndex(next);
    setAudioId("");
  }

  if (!rows.length) {
    return (
      <section className="panel panel-padded">
        <p>{t("Сейчас нет активных эфиров.", "Қазір белсенді эфирлер жоқ.")}</p>
      </section>
    );
  }

  return (
    <section className="stack" aria-label={t("Активные эфиры", "Белсенді эфирлер")}>
      <div className="row between video-archive-toolbar">
        <h2>{t("Активные эфиры", "Белсенді эфирлер")} ({rows.length})</h2>
        {pageCount > 1 && (
          <div className="row">
            <Button variant="secondary" disabled={page === 0} onClick={() => goToPage(page - 1)}>
              {t("Назад", "Артқа")}
            </Button>
            <span>{page + 1} / {pageCount}</span>
            <Button variant="secondary" disabled={page + 1 === pageCount} onClick={() => goToPage(page + 1)}>
              {t("Далее", "Келесі")}
            </Button>
          </div>
        )}
      </div>
      <div className="video-archive-gallery">
        {items.map((row) => (
          <article key={row.id} className="panel video-archive-tile" aria-label={row.name}>
            <h3>{row.name}</h3>
            <p>{loc(row.test)}</p>
            <Stream
              row={row}
              audible={audioId === row.id}
              onToggleAudio={() => setAudioId((id) => id === row.id ? "" : row.id)}
            />
          </article>
        ))}
      </div>
    </section>
  );
}

export function VideoArchive() {
  const { me, t, loc, locale, campaign } = useApp();
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [view, setView] = useState<View>("list");
  const [audible, setAudible] = useState(false);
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
    setAudible(false);
    setSelected(id);
  }
  function changeView(next: View) {
    if (next === view) return;
    select("");
    setView(next);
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
      <div className="row between video-archive-toolbar">
        <div className="row video-archive-toolbar" role="group" aria-label={t("Категория", "Санат")}>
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
        <div className="row" role="group" aria-label={t("Вид", "Көрініс")}>
          <Button variant={view === "list" ? "primary" : "secondary"} aria-pressed={view === "list"} onClick={() => changeView("list")}>
            <List size={17} />
            {t("Список", "Тізім")}
          </Button>
          <Button variant={view === "gallery" ? "primary" : "secondary"} aria-pressed={view === "gallery"} onClick={() => changeView("gallery")}>
            <LayoutGrid size={17} />
            {t("Галерея", "Галерея")}
          </Button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {view === "list" && current && (
        <section className="panel panel-padded stack">
          <div className="row between video-archive-toolbar">
            <h2>
              {current.name} · {loc(current.test)}
            </h2>
            <Button variant="secondary" onClick={() => select("")}>
              {t("Закрыть", "Жабу")}
            </Button>
          </div>
          {current.state === "recording" ? (
            <Stream key={current.id} row={current} audible={audible} onToggleAudio={() => setAudible((value) => !value)} />
          ) : (
            <Recording key={current.id} row={current} src={videoUrl(current.id, "play")} />
          )}
        </section>
      )}
      {loading && (
        <section className="panel panel-padded">
          <p role="status">{t("Загрузка…", "Жүктелуде…")}</p>
        </section>
      )}
      {!loading && view === "gallery" && (
        <LiveGallery key={campaign + ":" + kind} rows={visible.filter((row) => row.state === "recording")} />
      )}
      {!loading && view === "list" && (
        <section className="panel">
          {!visible.length ? (
            <p className="panel-padded">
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
      )}
    </div>
  );
}
