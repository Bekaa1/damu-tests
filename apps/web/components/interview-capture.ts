"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { LocalTrack, Room } from "livekit-client";
import {
  interviewChunkBytes, interviewMaxSegments, interviewOfflinePauseMs,
} from "../../../packages/core/interview";
import { api, useApp } from "./ui";
import {
  readInterviewChunk, readInterviewDraft, removeInterviewDraft, saveInterviewDraft, type InterviewDraft,
} from "./interview-buffer";

export const interviewAudio = { echoCancellation: true, noiseSuppression: true };
// Allow each fragment to reach the archive before the next one is produced under peak load.
const interviewFragmentIntervalMs = 6_000;
const interviewStatusIntervalMs = 5_000;
export type InterviewPhase = "assigned" | "connecting" | "recording" | "paused" |
  "processing" | "completed" | "interrupted";
type Assignment = {
  id: string;
  status: Exclude<InterviewPhase, "paused">;
  consentVersion: string;
  minimumSeconds: number;
};
type Access = { id: string; url: string; token: string };
type Status = { state: string; verifiedMs: number | null };
type Segment = {
  tracks: LocalTrack[];
  recorder: MediaRecorder;
  room?: Room;
  broadcasting: boolean;
  number: number;
  startedAt: number;
  baseMs: number;
  stoppedAt?: number;
  stop?: Promise<void>;
  writes: Promise<void>;
};

const release = (tracks: LocalTrack[]) => {
  for (const track of tracks) {
    track.detach();
    track.stop();
  }
};

function request<T>(path: string, data: unknown) {
  return api<T>(path, {
    method: "POST", body: JSON.stringify(data), signal: AbortSignal.timeout(8_000),
  });
}

export function useInterviewCapture(assignment: Assignment, video: RefObject<HTMLVideoElement | null>) {
  const { locale, t } = useApp();
  const [phase, setPhase] = useState<InterviewPhase>(assignment.status);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [seconds, setSeconds] = useState(assignment.minimumSeconds);
  const [hasDraft, setHasDraft] = useState(false);
  const [failed, setFailed] = useState(false);
  const [locked, setLocked] = useState(false);
  const state = useRef(phase);
  const draft = useRef<InterviewDraft | null>(null);
  const capture = useRef<Segment | null>(null);
  const alive = useRef(false);
  const siteOfflineAt = useRef<number | null>(null);
  const pauseTimeout = useRef<number | undefined>(undefined);
  const opening = useRef(false);
  const statusInFlight = useRef(false);
  const uploadInFlight = useRef(false);
  const lastCheck = useRef(0);
  const storage = useRef<Promise<void>>(Promise.resolve());
  const actions = useRef({ tick: () => {}, lost: () => {}, leave: () => {} });
  const minimumMs = assignment.minimumSeconds * 1000;

  function change(next: InterviewPhase) {
    state.current = next;
    if (alive.current) setPhase(next);
  }

  function updateSeconds() {
    const segment = capture.current;
    const elapsed = segment ? segment.baseMs + (segment.stoppedAt ?? performance.now()) - segment.startedAt
      : draft.current?.elapsedMs ?? 0;
    if (alive.current) setSeconds(Math.max(0, Math.ceil((minimumMs - elapsed) / 1000)));
  }

  function store(task: () => Promise<void>) {
    const result = storage.current.then(task);
    storage.current = result.catch(() => {});
    return result;
  }

  function stop(segment: Segment) {
    if (segment.stop) return segment.stop;
    segment.stoppedAt = performance.now();
    if (segment.room) void segment.room.disconnect().catch(() => {});
    segment.stop = new Promise<void>(resolve => {
      const finalize = () => {
        release(segment.tracks);
        void segment.writes.finally(resolve).catch(() => {});
      };
      if (segment.recorder.state === "inactive") finalize();
      else {
        segment.recorder.addEventListener("stop", finalize, { once: true });
        segment.recorder.stop();
      }
    }).then(() => {
      if (capture.current === segment) capture.current = null;
      updateSeconds();
    });
    return segment.stop;
  }

  function pauseIfExpired() {
    const since = siteOfflineAt.current;
    const segment = capture.current;
    if (since !== null && Date.now() - since >= interviewOfflinePauseMs &&
        segment && state.current === "recording") {
      change("paused");
      void stop(segment);
    }
  }

  function lost() {
    if (siteOfflineAt.current !== null) return;
    siteOfflineAt.current = Date.now();
    setOffline(true);
    pauseTimeout.current = window.setTimeout(pauseIfExpired, interviewOfflinePauseMs);
  }

  function backOnline() {
    if (siteOfflineAt.current === null) return;
    pauseIfExpired();
    siteOfflineAt.current = null;
    window.clearTimeout(pauseTimeout.current);
    setOffline(false);
  }

  function register(id: string) {
    return request<Access>("/interviews/" + assignment.id + "/camera", {
      accepted: true, locale, version: assignment.consentVersion, browserDraft: id,
    });
  }

  async function broadcast(segment: Segment, access?: Access) {
    if (segment.broadcasting || segment.stoppedAt || segment.room?.state === "connected" ||
        segment.room?.state === "reconnecting" || !navigator.onLine) return;
    segment.broadcasting = true;
    try {
      const { Room, RoomEvent, Track } = await import("livekit-client");
      const session = access ?? await register(draft.current!.id);
      if (segment.stoppedAt) return;
      const room = new Room({ disconnectOnPageLeave: false });
      segment.room = room;
      await room.connect(session.url, session.token);
      if (segment.stoppedAt) {
        await room.disconnect();
        return;
      }
      // The live room may stop its tracks during a network failure. Keep the
      // recorder and camera preview on the original tracks until capture stops.
      const camera = segment.tracks.find(track => track.kind === "video")!.mediaStreamTrack.clone();
      const mic = segment.tracks.find(track => track.kind === "audio")!.mediaStreamTrack.clone();
      const stopLiveTracks = () => { camera.stop(); mic.stop(); };
      room.once(RoomEvent.Disconnected, stopLiveTracks);
      try {
        await Promise.all([
          room.localParticipant.publishTrack(camera, {
            source: Track.Source.Camera, videoCodec: "vp8", simulcast: false,
            videoEncoding: { maxBitrate: 400000, maxFramerate: 15 },
          }),
          room.localParticipant.publishTrack(mic, { source: Track.Source.Microphone }),
        ]);
      } catch (error) {
        stopLiveTracks();
        throw error;
      }
    } catch {
      if (segment.room) await segment.room.disconnect().catch(() => {});
    } finally {
      segment.broadcasting = false;
    }
  }

  function buffer(segment: Segment, blob: Blob) {
    if (!blob.size) return;
    const elapsedMs = Math.floor(segment.baseMs + (segment.stoppedAt ?? performance.now()) - segment.startedAt);
    const queued = store(async () => {
      const current = draft.current;
      if (!current) return;
      for (let offset = 0; offset < blob.size; offset += interviewChunkBytes) {
        const index = current.counts[segment.number] ?? 0;
        const next = { ...current, counts: [...current.counts] };
        next.counts[segment.number] = index + 1;
        if (offset + interviewChunkBytes >= blob.size) next.elapsedMs = elapsedMs;
        await saveInterviewDraft(next, { segment: segment.number, index, blob: blob.slice(offset, offset + interviewChunkBytes) });
        Object.assign(current, next);
      }
    });
    segment.writes = queued;
    void queued.catch(() => {
      if (!alive.current) return;
      setError(t("Браузер не смог сохранить часть записи. Проверьте свободное место и продолжите интервью.",
        "Браузер жазбаның бір бөлігін сақтай алмады. Бос орынды тексеріп, сұхбатты жалғастырыңыз."));
      change("paused");
      void stop(segment);
    });
  }

  async function syncStatus() {
    const current = draft.current;
    if (!current?.registered || statusInFlight.current || !navigator.onLine) return;
    const submitted = current.submitted;
    statusInFlight.current = true;
    try {
      const live = capture.current?.room?.state === "connected" && !capture.current.broadcasting &&
        state.current === "recording";
      const result = await request<Status>("/video/" + current.id + "/interview-buffer/status", { live });
      if (!alive.current || draft.current !== current) return;
      backOnline();
      if (result.state === "ready") {
        draft.current = null;
        await store(() => removeInterviewDraft(current));
        setHasDraft(false);
        change("completed");
      } else if (result.state === "processing") {
        change("processing");
      } else if (result.state === "conversion_failed" || result.state === "failed" || result.state === "deleted") {
        setFailed(true);
        setError(t("Не удалось обработать запись. Обратитесь к администратору.", "Жазбаны өңдеу мүмкін болмады. Әкімшіге хабарласыңыз."));
        change("interrupted");
      } else if (result.state === "recording" && submitted && current.submitted && result.verifiedMs !== null) {
        await store(async () => {
          const next = { ...current, finish: false, submitted: false, elapsedMs: result.verifiedMs! };
          await saveInterviewDraft(next);
          Object.assign(current, next);
        });
        setError(t("Сервер подтвердил меньше 30 минут. Продолжите запись.", "Сервер 30 минуттан аз жазбаны растады. Жазбаны жалғастырыңыз."));
        change("paused");
        updateSeconds();
      } else if (result.state === "recording" && capture.current && state.current === "recording") {
        void broadcast(capture.current);
      }
    } catch {
      if (alive.current) lost();
    } finally {
      statusInFlight.current = false;
    }
  }

  async function flush() {
    const current = draft.current;
    if (!current?.registered || uploadInFlight.current || current.submitted ||
        siteOfflineAt.current !== null || !navigator.onLine) return;
    uploadInFlight.current = true;
    try {
      const counts = [...current.counts];
      for (const [segment, count] of counts.entries()) {
        for (let index = current.uploaded[segment] ?? 0; index < count; index++) {
          if (!alive.current || draft.current !== current || siteOfflineAt.current !== null) return;
          const chunk = await readInterviewChunk(current.id, segment, index);
          if (!chunk) throw new Error("Missing saved interview fragment");
          await api("/video/" + current.id + "/interview-buffer/chunks?segment=" + segment + "&index=" + index, {
            method: "POST", body: chunk, signal: AbortSignal.timeout(15_000),
            headers: { "Content-Type": "application/octet-stream" },
          });
          await store(async () => {
            if (draft.current !== current) return;
            const next = { ...current, uploaded: [...current.uploaded] };
            next.uploaded[segment] = index + 1;
            await saveInterviewDraft(next, { segment, index });
            Object.assign(current, next);
          });
        }
      }
      if (current.finish && current.counts.every((count, segment) => count === current.uploaded[segment])) {
        await request("/video/" + current.id + "/interview-buffer/finish", { segments: current.counts });
        await store(async () => {
          if (draft.current !== current) return;
          const next = { ...current, submitted: true };
          await saveInterviewDraft(next);
          Object.assign(current, next);
        });
      }
    } catch (error) {
      if (!alive.current) return;
      if (error instanceof TypeError || (error instanceof Error && /TimeoutError|AbortError/.test(error.name))) lost();
      else setError(t("Не удалось отправить фрагменты. Сохраняем их в браузере и повторим отправку.",
        "Бөліктер жіберілмеді. Олар браузерде сақталып, қайта жіберіледі."));
    } finally {
      uploadInFlight.current = false;
    }
  }

  async function start() {
    if (!loaded || opening.current || capture.current || offline || !navigator.onLine) return;
    opening.current = true;
    setError("");
    const previous = state.current;
    change("connecting");
    let tracks: LocalTrack[] = [];
    try {
      if (typeof MediaRecorder === "undefined") throw new DOMException("", "NotSupportedError");
      const current = draft.current ?? {
        assignmentId: assignment.id, id: crypto.randomUUID(), elapsedMs: 0, counts: [],
        uploaded: [], registered: false, finish: false, submitted: false,
      };
      if (current.counts.length >= interviewMaxSegments) throw new Error("Too many recording segments");
      await store(() => saveInterviewDraft(current));
      draft.current = current;
      setHasDraft(true);
      const { createLocalTracks } = await import("livekit-client");
      tracks = await createLocalTracks({
        audio: interviewAudio, video: { facingMode: "user", resolution: { width: 640, height: 360, frameRate: 15 } },
      });
      if (!alive.current) { release(tracks); return; }
      const camera = tracks.find(track => track.kind === "video");
      if (!camera || !tracks.some(track => track.kind === "audio")) throw new DOMException("", "NotFoundError");
      const access = await register(current.id);
      if (!alive.current) { release(tracks); return; }
      current.registered = true;
      await store(() => saveInterviewDraft(current));
      if (!alive.current) { release(tracks); return; }
      const mimeType = ["video/webm;codecs=vp8,opus", "video/mp4"].find(value => MediaRecorder.isTypeSupported(value));
      const recorder = new MediaRecorder(new MediaStream(tracks.map(track => track.mediaStreamTrack)), {
        ...(mimeType && { mimeType }), videoBitsPerSecond: 400_000, audioBitsPerSecond: 64_000,
      });
      const segment: Segment = {
        tracks, recorder, broadcasting: false, number: current.counts.length,
        baseMs: current.elapsedMs, startedAt: performance.now(), writes: Promise.resolve(),
      };
      capture.current = segment;
      recorder.addEventListener("dataavailable", event => buffer(segment, event.data));
      const deviceStopped = () => {
        if (segment.stoppedAt) return;
        if (alive.current) {
          setError(t("Запись прервана. Проверьте камеру и микрофон.", "Жазба үзілді. Камера мен микрофонды тексеріңіз."));
          change("paused");
        }
        void stop(segment);
      };
      recorder.addEventListener("error", deviceStopped);
      for (const track of tracks) track.mediaStreamTrack.addEventListener("ended", deviceStopped, { once: true });
      recorder.start(interviewFragmentIntervalMs);
      if (video.current) camera.attach(video.current);
      change("recording");
      updateSeconds();
      void broadcast(segment, access);
    } catch (error) {
      release(tracks);
      capture.current = null;
      const name = error instanceof Error ? error.name : "";
      change(previous === "paused" ? "paused" : assignment.status === "interrupted" ? "interrupted" : "assigned");
      const message = name === "NotAllowedError"
        ? t("Разрешите доступ к камере и микрофону.", "Камера мен микрофонға рұқсат беріңіз.")
        : name === "NotFoundError" || name === "NotReadableError"
          ? t("Проверьте подключение камеры и микрофона.", "Камера мен микрофонның қосылуын тексеріңіз.")
          : t("Не удалось начать запись. Проверьте связь и доступ к камере и микрофону.",
            "Жазбаны бастау мүмкін болмады. Байланысты, камераны және микрофонды тексеріңіз.");
      if (alive.current) setError(message);
    } finally {
      opening.current = false;
    }
  }

  async function finish() {
    const segment = capture.current;
    const current = draft.current;
    if (!current?.registered || busy || seconds > 0) return;
    setBusy(true);
    setError("");
    try {
      if (segment) await stop(segment);
      await store(async () => {
        const next = { ...current, finish: true };
        await saveInterviewDraft(next);
        Object.assign(current, next);
      });
      change("processing");
      void flush();
    } catch {
      change("paused");
      setError(t("Не удалось сохранить запись. Попробуйте ещё раз.", "Жазбаны сақтау мүмкін болмады. Қайталап көріңіз."));
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    const current = draft.current;
    if (!current || busy || !failed || !window.confirm(t(
      "Удалить эту незавершённую запись и начать заново?",
      "Аяқталмаған жазбаны өшіріп, қайта бастайсыз ба?",
    ))) return;
    setBusy(true);
    try {
      await request("/video/" + current.id + "/abandon-interview", {});
      await store(() => removeInterviewDraft(current));
      if (draft.current === current) draft.current = null;
      setHasDraft(false);
      setFailed(false);
      setError("");
      setSeconds(assignment.minimumSeconds);
      change("interrupted");
    } catch {
      setError(t("Не удалось закрыть черновик. Проверьте связь и повторите попытку.",
        "Жазба нобайын жабу мүмкін болмады. Байланысты тексеріп, қайталап көріңіз."));
    } finally {
      setBusy(false);
    }
  }

  actions.current = {
    lost,
    leave: () => {
      if (capture.current) {
        if (state.current === "recording") change("paused");
        void stop(capture.current);
      }
    },
    tick: () => {
      if (!navigator.onLine) lost();
      pauseIfExpired();
      updateSeconds();
      if (Date.now() - lastCheck.current >= interviewStatusIntervalMs) {
        lastCheck.current = Date.now();
        if (draft.current?.registered) void syncStatus();
        else if (navigator.onLine) backOnline();
      }
      void flush();
    },
  };

  useEffect(() => {
    let mounted = true;
    alive.current = true;
    let unlock: (() => void) | undefined;
    const hold = new Promise<void>(resolve => { unlock = resolve; });
    const setup = window.setTimeout(() => {
      void (async () => {
        if (!navigator.locks) throw new Error("Browser tab locking is unavailable");
        await navigator.locks.request("assessflow-interview-" + assignment.id, { ifAvailable: true }, async lock => {
          if (!mounted) return;
          if (!lock) { setLocked(true); return; }
          const current = await readInterviewDraft(assignment.id);
          if (!mounted) return;
          if (current && assignment.status === "completed") {
            await removeInterviewDraft(current);
          } else if (current) {
            draft.current = current;
            setHasDraft(true);
            if (current.registered) change(current.finish ? "processing" : "paused");
            updateSeconds();
          }
          setLoaded(true);
          await hold;
        });
      })().catch(() => {
        if (mounted) setError(t("Браузер не открыл хранилище записи. Проверьте настройки браузера.",
          "Браузер жазба қоймасын аша алмады. Браузер баптауларын тексеріңіз."));
      });
    }, 0);
    const timer = window.setInterval(() => actions.current.tick(), 500);
    const lostConnection = () => actions.current.lost();
    const leave = () => actions.current.leave();
    window.addEventListener("offline", lostConnection);
    window.addEventListener("pagehide", leave);
    return () => {
      mounted = false;
      alive.current = false;
      window.clearTimeout(setup);
      window.clearInterval(timer);
      window.clearTimeout(pauseTimeout.current);
      window.removeEventListener("offline", lostConnection);
      window.removeEventListener("pagehide", leave);
      leave();
      // Keep the tab lock until the last recorded bytes finish writing.
      void (capture.current?.stop ?? storage.current).finally(() => unlock?.()).catch(() => {});
    };
  }, [assignment.id]);

  return { phase, error, loaded, busy, offline, seconds, hasDraft, failed, locked, start, finish, discard, capture, leave: actions.current.leave };
}
