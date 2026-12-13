"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeft, Mic, Video } from "lucide-react";
import { interviewConsentText, interviewTitle } from "../../../packages/core/interview";
import { Badge, Button, LoadState, PageTitle, Panel, useApp, useData } from "./ui";
import { interviewAudio, useInterviewCapture } from "./interview-capture";

type Language = "ru" | "kk";
type InterviewStatus = "assigned" | "connecting" | "recording" | "processing" | "completed" | "interrupted";
type Assignment = { id: string; status: InterviewStatus };
type Details = Assignment & {
  active: boolean;
  consentVersion: string;
  questionsVersion: number;
  questions: Record<Language, string[]>;
  instructions: Record<Language, string[]>;
  minimumSeconds: number;
};
type ExitGuard = RefObject<(() => boolean) | null>;
type MicrophoneState =
  | { status: "idle" | "opening" | "denied" | "unavailable" }
  | { status: "listening"; level: number; heard: boolean };
type MicrophoneSession = { context: AudioContext; stream?: MediaStream; timer?: number };

function useMicrophoneCheck() {
  const [state, setState] = useState<MicrophoneState>({ status: "idle" });
  const active = useRef<MicrophoneSession | null>(null);
  const release = useCallback(() => {
    const session = active.current;
    if (!session) return;
    active.current = null;
    window.clearInterval(session.timer);
    session.stream?.getTracks().forEach(track => track.stop());
    void session.context.close().catch(() => {});
  }, []);

  const stop = useCallback(() => {
    release();
    setState({ status: "idle" });
  }, [release]);

  useEffect(() => {
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      release();
    };
  }, [release, stop]);

  async function start() {
    if (active.current) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      setState({ status: "unavailable" });
      return;
    }

    let session: MicrophoneSession | undefined;
    try {
      session = { context: new AudioContext() };
      active.current = session;
      setState({ status: "opening" });
      await session.context.resume();
      if (active.current !== session) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: interviewAudio });
      if (active.current !== session) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      session.stream = stream;
      const mic = stream.getAudioTracks()[0];
      if (mic?.readyState !== "live") throw new Error("No live microphone track");
      mic.addEventListener("ended", () => {
        if (active.current !== session) return;
        release();
        setState({ status: "unavailable" });
      }, { once: true });

      const analyser = session.context.createAnalyser();
      session.context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      setState({ status: "listening", level: 0, heard: false });
      session.timer = window.setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        const decibels = 20 * Math.log10(Math.sqrt(energy / samples.length));
        const level = Math.round(Math.min(100, Math.max(0, (decibels + 60) * 2)));
        const signal = decibels > -42;
        setState(previous => {
          if (previous.status !== "listening") return previous;
          const heard = previous.heard || signal;
          return previous.level === level && previous.heard === heard ? previous : { status: "listening", level, heard };
        });
      }, 100);
    } catch (error) {
      if (session && active.current !== session) return;
      release();
      const name = error instanceof Error ? error.name : "";
      setState({ status: name === "NotAllowedError" || name === "SecurityError" ? "denied" : "unavailable" });
    }
  }

  return { state, start, stop };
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
  const [consent, setConsent] = useState(false);
  const microphoneCheck = useMicrophoneCheck();
  const preview = useRef<HTMLVideoElement>(null);
  const questions = useRef<HTMLElement>(null);
  const {
    phase, seconds, error, loaded, busy, offline, hasDraft, failed, locked, capture, start, finish, leave, discard,
  } = useInterviewCapture(assignment, preview);
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  useEffect(() => {
    if (phase === "recording" && capture.current) questions.current?.scrollIntoView({ block: "start" });
  }, [capture, phase]);

  useEffect(() => {
    if (phase !== "recording" || !capture.current) return;
    const confirmExit = () => {
      if (!capture.current || capture.current.stoppedAt) return true;
      const warning = locale === "kk" ? "Жазба жүріп жатыр. Сұхбаттан шығасыз ба?" : "Идёт запись. Выйти из интервью?";
      const consequence = locale === "kk"
        ? "Жазба кідіртіледі. Осы браузерде кейін жалғастыра аласыз. Шығуды растайсыз ба?"
        : "Запись встанет на паузу. Продолжить можно будет в этом браузере. Подтвердить выход?";
      if (!window.confirm(warning) || !window.confirm(consequence)) return false;
      leaveRef.current();
      return true;
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!capture.current || capture.current.stoppedAt) return;
      event.preventDefault();
      event.returnValue = true;
    };
    exitGuard.current = confirmExit;
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      if (exitGuard.current === confirmExit) exitGuard.current = null;
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [capture, exitGuard, locale, phase]);

  if (phase === "completed")
    return <Panel title={t("Интервью завершено", "Сұхбат аяқталды")}><p className="panel-body">{t("Запись сохранена.", "Жазба сақталды.")}</p></Panel>;

  const canStart = assignment.active && loaded && !failed && (phase === "assigned" || phase === "interrupted" || phase === "paused");
  const ownCapture = phase === "recording" && !!capture.current;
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
            {phase === "connecting" && loaded && <p role="status">{t("Подключаем камеру и микрофон…", "Камера мен микрофон қосылуда…")}</p>}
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
            {(locked || (!ownCapture && phase === "recording") || (!loaded && phase === "connecting")) && (
              <p role="status">{t("Интервью уже открыто. Продолжите в той же вкладке или дождитесь закрытия записи.", "Сұхбат ашық. Сол қойындыда жалғастырыңыз немесе жазба жабылғанша күтіңіз.")}</p>
            )}
            {phase === "processing" && <p role="status">{t("Сохраняем запись и проверяем её длительность…", "Жазба сақталып, ұзақтығы тексерілуде…")}</p>}
            {phase === "interrupted" && !error && (
              <p role="status">{t("Интервью не завершено. Для зачёта начните новую запись и запишите не менее 30 минут.", "Сұхбат аяқталмады. Жаңа жазба бастап, кемінде 30 минут жазыңыз.")}</p>
            )}
            {offline && phase !== "paused" && (
              <p className="notice error" role="status">
                {t("Нет связи. Подключите интернет и не закрывайте вкладку.", "Байланыс жоқ. Интернетке қосылыңыз және қойындыны жаппаңыз.")}
                {ownCapture && " " + t("Видео и звук сохраняются в браузере.", "Бейне мен дыбыс браузерде сақталып жатыр.")}
              </p>
            )}
            {phase === "paused" && (
              <p role="status">
                {offline
                  ? t("Запись и таймер на паузе. Подключите интернет, чтобы продолжить.", "Жазба мен таймер кідіртілген. Жалғастыру үшін интернетке қосылыңыз.")
                  : t("Запись на паузе. Нажмите «Продолжить интервью», когда будете готовы.", "Жазба кідіртілген. Дайын болғанда «Сұхбатты жалғастыру» түймесін басыңыз.")}
                {" "}<strong>{time}</strong>
              </p>
            )}
            {failed && hasDraft && (
              <Button variant="secondary" busy={busy} disabled={offline} onClick={() => void discard()}>
                {t("Начать запись заново", "Жазбаны қайта бастау")}
              </Button>
            )}
            {!assignment.active && <p>{t("Кампания завершена.", "Науқан аяқталды.")}</p>}
            {error && <p className="notice error" role="alert">{error}</p>}
            {canStart && (
              <>
                <div className="interview-mic-check">
                  <div className="row">
                    <Button
                      variant="secondary"
                      busy={microphoneCheck.state.status === "opening"}
                      onClick={() => {
                        if (microphoneCheck.state.status === "listening") microphoneCheck.stop();
                        else void microphoneCheck.start();
                      }}
                    >
                      <Mic size={16} />
                      {microphoneCheck.state.status === "listening"
                        ? t("Остановить проверку", "Тексеруді тоқтату")
                        : t("Проверить микрофон", "Микрофонды тексеру")}
                    </Button>
                  </div>
                  {microphoneCheck.state.status === "listening" && (
                    <>
                      <meter
                        min={0}
                        max={100}
                        value={microphoneCheck.state.level}
                        aria-label={t("Уровень сигнала микрофона", "Микрофон сигналының деңгейі")}
                      />
                      <p role="status">{microphoneCheck.state.heard
                        ? t("Микрофон улавливает звук.", "Микрофон дыбысты қабылдап тұр.")
                        : t("Скажите несколько слов. Индикатор должен двигаться.", "Бірнеше сөз айтыңыз. Индикатор қозғалуы керек.")}</p>
                    </>
                  )}
                  {microphoneCheck.state.status === "denied" && (
                    <p role="status">{t("Разрешите доступ к микрофону в настройках браузера.", "Браузер баптауларында микрофонға рұқсат беріңіз.")}</p>
                  )}
                  {microphoneCheck.state.status === "unavailable" && (
                    <p role="status">{t("Не удалось проверить микрофон. Проверьте подключение устройства.", "Микрофонды тексеру мүмкін болмады. Құрылғының қосылуын тексеріңіз.")}</p>
                  )}
                </div>
                <label className="row align-start">
                  <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
                  <span>{interviewConsentText[locale]}</span>
                </label>
                <Button disabled={!consent || offline} onClick={() => {
                  microphoneCheck.stop();
                  void start();
                }}>
                  {phase === "paused"
                    ? t("Продолжить интервью", "Сұхбатты жалғастыру")
                    : phase === "interrupted"
                      ? t("Начать запись заново", "Жазбаны қайта бастау")
                      : t("Начать запись", "Жазбаны бастау")}
                </Button>
                {phase === "paused" && seconds === 0 && (
                  <Button variant="secondary" busy={busy} onClick={() => void finish()}>
                    {t("Завершить интервью", "Сұхбатты аяқтау")}
                  </Button>
                )}
              </>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
