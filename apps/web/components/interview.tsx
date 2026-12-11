"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeft, Video } from "lucide-react";
import type { LocalTrack, Room } from "livekit-client";
import { interviewConsentText, interviewTitle } from "../../../packages/core/interview";
import { api, Badge, Button, isNetworkErrorMessage, LoadState, PageTitle, Panel, post, useApp, useData } from "./ui";

type Language = "ru" | "kk";
type InterviewStatus = "assigned" | "connecting" | "recording" | "processing" | "completed" | "interrupted";
type Assignment = { id: string; status: InterviewStatus };
type Details = Assignment & {
  active: boolean;
  consentVersion: string;
  questions: Record<Language, string[]>;
  instructions: Record<Language, string[]>;
  minimumSeconds: number;
};
type ExitGuard = RefObject<(() => boolean) | null>;
type Access = { id: string; url: string; token: string };
type RecordingStatus = { state: string; remainingSeconds: number; finishRequested: boolean };
type Capture = {
  id?: string;
  tracks?: LocalTrack[];
  room?: Room;
  timer?: ReturnType<typeof setTimeout>;
  stopped: boolean;
  finishing: boolean;
};

function disconnect(capture: Capture) {
  capture.stopped = true;
  clearTimeout(capture.timer);
  for (const track of capture.tracks ?? []) {
    track.detach();
    track.stop();
  }
  if (capture.room) void capture.room.disconnect().catch(() => {});
}

function abandon(capture: Capture) {
  disconnect(capture);
  if (capture.id && !capture.finishing) void api("/video/" + capture.id + "/abandon-interview", {
    method: "POST", keepalive: true, body: "{}",
  }).catch(() => {});
}

export function InterviewInvitation() {
  const { campaign, me, t, loc } = useApp();
  const { data, refreshSilently } = useData<Assignment | null>(
    campaign && me.video?.campaign === campaign ? "/my/interview?campaignId=" + encodeURIComponent(campaign) : null,
  );
  useEffect(() => {
    if (!campaign || me.video?.campaign !== campaign) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshSilently();
    };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 20_000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [campaign, me.video?.campaign, refreshSilently]);
  if (!data || me.video?.campaign !== campaign) return null;
  return (
    <section className="panel interview-invitation">
      <div className="row">
        <div className="test-icon"><Video size={21} /></div>
        <div>
          <h2>{loc(interviewTitle)}</h2>
          <p>{data.status === "completed"
            ? t("Интервью завершено", "Сұхбат аяқталды")
            : t("Назначено интервью с записью ответов", "Жауаптары жазылатын сұхбат тағайындалды")}</p>
        </div>
      </div>
      {/* Device permissions are scoped to this document's response headers. */}
      <a className="btn secondary" href={"/interview/" + data.id}>
        {data.status === "completed" ? t("Посмотреть статус", "Күйін көру") : t("Открыть интервью", "Сұхбатты ашу")}
      </a>
    </section>
  );
}

export function InterviewPage({ id, exitGuard }: { id: string; exitGuard: ExitGuard }) {
  const { t, loc } = useApp();
  const { data, loading, error } = useData<Details>("/interviews/" + id);
  return (
    <div className="stack">
      <a
        href="/cabinet"
        className="text-link"
        onClick={event => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
              exitGuard.current?.() === false) event.preventDefault();
        }}
      >
        <ArrowLeft size={15} /> {t("Мой кабинет", "Жеке кабинет")}
      </a>
      <PageTitle title={loc(interviewTitle)} />
      <LoadState loading={loading} error={error}>
        {data && <InterviewWorkspace key={id} assignment={data} exitGuard={exitGuard} />}
      </LoadState>
    </div>
  );
}

function InterviewWorkspace({ assignment, exitGuard }: { assignment: Details; exitGuard: ExitGuard }) {
  const { locale, t } = useApp();
  const [phase, setPhase] = useState(assignment.status);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(assignment.minimumSeconds);
  const [error, setError] = useState("");
  const current = useRef<Capture | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const questions = useRef<HTMLElement>(null);

  useEffect(() => {
    if (phase === "recording" && current.current) questions.current?.scrollIntoView({ block: "start" });
  }, [phase]);

  useEffect(() => {
    if (phase !== "recording" || !current.current) return;
    const activeCapture = () => {
      const capture = current.current;
      return capture && !capture.stopped && !capture.finishing ? capture : null;
    };
    const confirmExit = () => {
      const capture = activeCapture();
      if (!capture) return true;

      const warning = locale === "kk"
        ? "Жазба жүріп жатыр. Сұхбаттан шығасыз ба?"
        : "Идёт запись. Выйти из интервью?";
      const consequence = locale === "kk"
        ? "Жазба үзіледі. Сұхбатты қайта бастау қажет болады. Шығуды растайсыз ба?"
        : "Запись прервётся. Интервью придётся начать заново. Подтвердить выход?";
      if (!window.confirm(warning) || !window.confirm(consequence)) return false;

      abandon(capture);
      current.current = null;
      setPhase("interrupted");
      return true;
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!activeCapture()) return;
      event.preventDefault();
      event.returnValue = true;
    };

    exitGuard.current = confirmExit;
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      if (exitGuard.current === confirmExit) exitGuard.current = null;
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [exitGuard, locale, phase]);

  useEffect(() => {
    function onHide() {
      const capture = current.current;
      if (capture) abandon(capture);
    }
    function onShow(event: PageTransitionEvent) {
      if (event.persisted && current.current?.stopped) {
        current.current = null;
        setPhase("interrupted");
      }
    }
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
      onHide();
    };
  }, []);

  useEffect(() => {
    if (current.current || !["connecting", "recording", "processing"].includes(phase)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await api<Details>("/interviews/" + assignment.id);
        if (!stopped) setPhase(data.status);
      } catch {
        // The current server-confirmed state is retained during transient failures.
      } finally {
        if (!stopped) timer = setTimeout(refresh, 3000);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [assignment.id, phase]);

  function fail(capture: Capture, reason: unknown) {
    if (capture.stopped || capture.finishing) return;
    abandon(capture);
    current.current = null;
    setPhase("interrupted");
    const name = reason instanceof Error ? reason.name : "";
    const message = reason instanceof Error ? reason.message : "";
    setError(name === "NotAllowedError"
      ? t("Разрешите доступ к камере и микрофону в настройках браузера.", "Браузерде камера мен микрофонға рұқсат беріңіз.")
      : name === "NotFoundError" || name === "NotReadableError"
        ? t("Проверьте подключение камеры и микрофона и закройте приложения, которые их используют.", "Камера мен микрофонды тексеріп, оларды пайдаланатын өзге қолданбаларды жабыңыз.")
        : !navigator.onLine || isNetworkErrorMessage(message)
          ? t("Связь прервалась. Проверьте интернет и начните запись заново.", "Байланыс үзілді. Интернетті тексеріп, жазбаны қайта бастаңыз.")
          : message || t("Запись прервана. Начните интервью заново.", "Жазба үзілді. Сұхбатты қайта бастаңыз."));
  }

  async function start() {
    if (!consent || current.current) return;
    const capture: Capture = { stopped: false, finishing: false };
    current.current = capture;
    setError("");
    setPhase("connecting");
    setSeconds(assignment.minimumSeconds);
    try {
      const { createLocalTracks, Room, RoomEvent, Track } = await import("livekit-client");
      if (capture.stopped) return;
      capture.tracks = await createLocalTracks({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: { facingMode: "user", resolution: { width: 640, height: 360, frameRate: 15 } },
      });
      if (capture.stopped) {
        disconnect(capture);
        return;
      }
      const camera = capture.tracks.find(track => track.kind === Track.Kind.Video);
      const mic = capture.tracks.find(track => track.kind === Track.Kind.Audio);
      if (!camera || !mic) throw new DOMException("", "NotFoundError");
      if (preview.current) camera.attach(preview.current);
      const access = await post<Access>("/interviews/" + assignment.id + "/camera", {
        accepted: true, version: assignment.consentVersion, locale,
      });
      capture.id = access.id;
      if (capture.stopped) {
        abandon(capture);
        return;
      }
      // beforeunload can be cancelled. Stop capture on pagehide instead.
      const room = new Room({ disconnectOnPageLeave: false });
      capture.room = room;
      const lost = () => fail(capture, null);
      room.on(RoomEvent.Disconnected, lost).on(RoomEvent.Reconnecting, lost);
      for (const track of capture.tracks)
        track.mediaStreamTrack.addEventListener("ended", lost, { once: true });
      await room.connect(access.url, access.token);
      if (capture.stopped) {
        disconnect(capture);
        return;
      }
      await Promise.all([
        room.localParticipant.publishTrack(camera, {
          source: Track.Source.Camera, videoCodec: "vp8", simulcast: false,
          videoEncoding: { maxBitrate: 400000, maxFramerate: 15 },
        }),
        room.localParticipant.publishTrack(mic, { source: Track.Source.Microphone }),
      ]);
      const pendingUntil = Date.now() + 90_000;
      async function monitor() {
        if (capture.stopped) return;
        try {
          if (!capture.finishing) {
            const status = await post<RecordingStatus>("/video/" + access.id + "/check");
            if (capture.stopped) return;
            if (capture.finishing) {
              capture.timer = setTimeout(monitor, 1000);
              return;
            }
            if (status.finishRequested) {
              disconnect(capture);
              current.current = null;
              setPhase("processing");
              return;
            }
            if (status.state === "recording") {
              setSeconds(status.remainingSeconds);
              setPhase("recording");
            } else if (!["connecting", "starting"].includes(status.state) || Date.now() > pendingUntil) {
              fail(capture, new Error(t("Запись не подтверждена. Начните интервью заново.", "Жазба расталмады. Сұхбатты қайта бастаңыз.")));
              return;
            }
            capture.timer = setTimeout(monitor, status.state === "recording" ? 3000 : 1000);
            return;
          }
          capture.timer = setTimeout(monitor, 1000);
        } catch (e) {
          fail(capture, e);
        }
      }
      void monitor();
    } catch (e) {
      fail(capture, e);
    }
  }

  async function finish() {
    const capture = current.current;
    if (!capture?.id || capture.finishing || seconds > 0) return;
    capture.finishing = true;
    setBusy(true);
    setError("");
    try {
      await post("/video/" + capture.id + "/finish-interview");
      disconnect(capture);
      current.current = null;
      setPhase("processing");
    } catch (e) {
      capture.finishing = false;
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (phase === "completed")
    return <Panel title={t("Интервью завершено", "Сұхбат аяқталды")}><p className="panel-body">{t("Запись сохранена.", "Жазба сақталды.")}</p></Panel>;

  const canStart = assignment.active && (phase === "assigned" || phase === "interrupted");
  const ownCapture = !!current.current;
  const time = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
  return (
    <div className={"interview-layout" + (phase === "recording" && ownCapture ? " is-recording" : "")}>
      <section className="stack" ref={questions}>
        {!(phase === "recording" && ownCapture) && <Panel title={t("Как пройти интервью", "Сұхбаттан өту тәртібі")}>
          <ul className="interview-instructions">
            {assignment.instructions[locale].map(text => <li key={text}>{text}</li>)}
          </ul>
        </Panel>}
        <Panel title={t("Вопросы интервью", "Сұхбат сұрақтары")}>
          <ol className="interview-questions">
            {assignment.questions[locale].map(question => <li key={question}>{question}</li>)}
          </ol>
        </Panel>
      </section>
      <div className="interview-controls">
        <Panel title={t("Запись интервью", "Сұхбат жазбасы")}>
          <div className="panel-body stack">
            <video ref={preview} className="interview-preview" hidden={!ownCapture} muted autoPlay playsInline />
            {phase === "connecting" && ownCapture && <p role="status">{t("Подключаем камеру и микрофон…", "Камера мен микрофон қосылуда…")}</p>}
            {phase === "recording" && ownCapture && (
              <>
                <Badge status="in_progress">{t("Идёт запись", "Жазба жүріп жатыр")}</Badge>
                {seconds > 0
                  ? <p>{t("До возможности завершения", "Аяқтауға дейін")} <strong className="interview-clock">{time}</strong></p>
                  : <p>{t("Минимальное время записи прошло.", "Жазбаның ең аз уақыты өтті.")}</p>}
                <Button disabled={seconds > 0} busy={busy} onClick={() => void finish()}>
                  {t("Завершить интервью", "Сұхбатты аяқтау")}
                </Button>
              </>
            )}
            {!ownCapture && (phase === "recording" || phase === "connecting") && (
              <p role="status">{t("Интервью уже открыто. Продолжите в той же вкладке или дождитесь закрытия записи.", "Сұхбат ашық. Сол қойындыда жалғастырыңыз немесе жазба жабылғанша күтіңіз.")}</p>
            )}
            {phase === "processing" && <p role="status">{t("Сохраняем запись и проверяем её длительность…", "Жазба сақталып, ұзақтығы тексерілуде…")}</p>}
            {phase === "interrupted" && !error && (
              <p role="status">{t("Интервью не завершено. Для зачёта начните новую запись и запишите не менее 30 минут.", "Сұхбат аяқталмады. Жаңа жазба бастап, кемінде 30 минут жазыңыз.")}</p>
            )}
            {!assignment.active && <p>{t("Кампания завершена.", "Науқан аяқталды.")}</p>}
            {error && <p className="notice error" role="alert">{error}</p>}
            {canStart && (
              <>
                <label className="row align-start">
                  <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
                  <span>{interviewConsentText[locale]}</span>
                </label>
                <Button disabled={!consent} onClick={() => void start()}>
                  {t(phase === "interrupted" ? "Начать запись заново" : "Начать запись", phase === "interrupted" ? "Жазбаны қайта бастау" : "Жазбаны бастау")}
                </Button>
              </>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
