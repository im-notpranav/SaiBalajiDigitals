import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Mic, Pause, Play, SendHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { fetchChatVoice } from "@/api/chat";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/** Voice messages in staff chat (owner, 2026-12-27): up to 3 minutes, deleted with their message. */
const MAX_SECONDS = 180;

export interface VoiceClip {
  blob: Blob;
  seconds: number;
}

const length = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export const canRecord = () =>
  typeof window !== "undefined" &&
  typeof MediaRecorder !== "undefined" &&
  !!navigator.mediaDevices?.getUserMedia;

/** MP4 first: every phone plays it, while older iPhones cannot play what Chrome records by itself. */
const recordingType = () =>
  ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/mp4"].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );

function micProblem(e: unknown) {
  const name = (e as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "The microphone is blocked. Allow it for this site in the phone's or browser's settings, then try again.";
  if (name === "NotFoundError") return "No microphone was found on this device.";
  return "The microphone could not be started. Close other apps that use it and try again.";
}

/** The microphone button and, while it records, the bar that takes the place of the message box. */
export function useVoiceRecorder(onSend: (clip: VoiceClip) => void) {
  const [state, setState] = useState<"idle" | "asking" | "recording" | "ready">("idle");
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const took = useRef(0);
  const sending = useRef(false);
  /** Goes up when a recording is dropped, so what the microphone still delivers is ignored. */
  const run = useRef(0);

  const release = useCallback(() => {
    run.current++;
    const r = recorder.current;
    recorder.current = null;
    chunks.current = [];
    sending.current = false;
    if (r && r.state !== "inactive") r.stop();
    r?.stream.getTracks().forEach((t) => t.stop());
  }, []);
  const drop = useCallback(() => {
    release();
    setState("idle");
    setSeconds(0);
  }, [release]);
  // Leaving the chat drops the recording and switches the microphone off.
  useEffect(() => release, [release]);

  const deliver = () => {
    const clip = {
      blob: new Blob(chunks.current, { type: recorder.current?.mimeType || "audio/webm" }),
      seconds: Math.min(MAX_SECONDS, Math.round(took.current)),
    };
    drop();
    if (clip.seconds < 1 || !clip.blob.size) toast.error("That was too short. Record again.");
    else onSend(clip);
  };

  const start = async () => {
    const mine = ++run.current;
    setState("asking");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (mine !== run.current) return stream.getTracks().forEach((t) => t.stop());
      const r = new MediaRecorder(stream, {
        mimeType: recordingType(),
        audioBitsPerSecond: 32_000,
      });
      recorder.current = r;
      chunks.current = [];
      took.current = 0;
      r.ondataavailable = (e) => {
        if (mine === run.current && e.data.size) chunks.current.push(e.data);
      };
      // Also when the phone stops it by itself, as for a call: what was said can still be sent.
      r.onstop = () => {
        if (mine !== run.current) return;
        stream.getTracks().forEach((t) => t.stop());
        took.current = (performance.now() - started.current) / 1000;
        if (sending.current) deliver();
        else setState("ready");
      };
      r.start();
      started.current = performance.now();
      setSeconds(0);
      setState("recording");
    } catch (e) {
      if (mine !== run.current) return;
      drop();
      toast.error("Cannot record", { description: micProblem(e) });
    }
  };

  useEffect(() => {
    if (state !== "recording") return;
    const timer = setInterval(() => {
      const s = (performance.now() - started.current) / 1000;
      setSeconds(Math.min(s, MAX_SECONDS));
      if (s >= MAX_SECONDS && recorder.current?.state === "recording") recorder.current.stop();
    }, 200);
    return () => clearInterval(timer);
  }, [state]);

  const send = () => {
    if (state === "ready") return deliver();
    if (recorder.current?.state !== "recording") return;
    sending.current = true;
    recorder.current.stop();
  };

  return { state, seconds, start, send, drop };
}

export function MicButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <Button
      type="button"
      size="icon"
      className="h-11 w-11 shrink-0 rounded-full"
      aria-label="Record a voice message"
      title="Record a voice message"
      disabled={busy}
      onClick={onClick}
    >
      {busy ? (
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
      ) : (
        <Mic className="h-5 w-5" aria-hidden />
      )}
    </Button>
  );
}

export function RecordingBar({
  recording,
  seconds,
  onSend,
  onDrop,
}: {
  recording: boolean;
  seconds: number;
  onSend: () => void;
  onDrop: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-t bg-card p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:p-3">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-11 w-11 shrink-0 rounded-full text-destructive"
        aria-label="Delete the recording"
        onClick={onDrop}
      >
        <Trash2 className="h-5 w-5" aria-hidden />
      </Button>
      <div className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-3xl border bg-background px-4 text-sm">
        <span
          className={cn(
            "h-2.5 w-2.5 shrink-0 rounded-full bg-destructive",
            recording && "animate-pulse",
          )}
          aria-hidden
        />
        <span className="font-semibold tabular-nums">{length(seconds)}</span>
        <span role="status" className="truncate text-muted-foreground">
          {recording ? "Recording…" : "Recording stopped. Send or delete it."}
        </span>
      </div>
      <Button
        type="button"
        size="icon"
        className="h-11 w-11 shrink-0 rounded-full"
        aria-label="Send the voice message"
        onClick={onSend}
      >
        <SendHorizontal className="h-5 w-5" aria-hidden />
      </Button>
    </div>
  );
}

/** One voice message plays at a time. */
let playing: HTMLAudioElement | null = null;

/** Plays a voice message. The recording is brought only when it is first played. */
export function VoicePlayer({
  room,
  message,
  clip,
  seconds,
  mine,
}: {
  room?: number;
  message?: number;
  /** The recording itself, for one that is still on its way. */
  clip?: Blob;
  seconds: number;
  mine: boolean;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  const gone = useRef(false);
  const [state, setState] = useState<"off" | "loading" | "on">("off");
  const [at, setAt] = useState(0);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      audio.current?.pause();
      if (playing === audio.current) playing = null;
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
      audio.current = null;
    };
  }, []);

  const toggle = async () => {
    if (state === "loading") return;
    if (state === "on") return audio.current?.pause();
    try {
      // Made within the tap: an iPhone plays nothing that was not started by one.
      const a = (audio.current ??= new Audio());
      if (!url.current) {
        setState("loading");
        const blob = clip ?? (await fetchChatVoice(room!, message!));
        if (gone.current) return;
        url.current = URL.createObjectURL(blob);
        a.src = url.current;
        a.ontimeupdate = () => setAt(a.currentTime);
        a.onplay = () => setState("on");
        a.onpause = () => setState("off");
        a.onended = () => {
          setState("off");
          setAt(0);
        };
      }
      if (playing !== a) playing?.pause();
      playing = a;
      await a.play();
    } catch (e) {
      if (gone.current) return;
      setState("off");
      const name = (e as { name?: string } | null)?.name;
      // Paused before it began, or the phone wants one more tap now that it is loaded.
      if (name === "AbortError" || name === "NotAllowedError") return;
      toast.error("Cannot play this voice message", {
        description:
          name === "NotSupportedError"
            ? "This phone cannot play the recording. Update the phone or its browser."
            : friendlyError(e),
      });
    }
  };

  return (
    <span className="flex w-52 max-w-full items-center gap-2.5 py-0.5">
      <button
        type="button"
        onClick={() => void toggle()}
        aria-label={`${state === "on" ? "Pause" : "Play"} voice message, ${length(seconds)}`}
        className={cn(
          "flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
          mine ? "bg-white/20 text-white" : "bg-primary/10 text-primary",
        )}
      >
        {state === "loading" ? (
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        ) : state === "on" ? (
          <Pause className="h-5 w-5" aria-hidden />
        ) : (
          <Play className="h-5 w-5" aria-hidden />
        )}
      </button>
      <span
        className={cn(
          "h-1.5 min-w-0 flex-1 overflow-hidden rounded-full",
          mine ? "bg-white/30" : "bg-muted",
        )}
        aria-hidden
      >
        <span
          className={cn("block h-full rounded-full", mine ? "bg-white" : "bg-primary")}
          style={{ width: `${Math.min(100, (at / seconds) * 100)}%` }}
        />
      </span>
      <span className="shrink-0 text-xs tabular-nums">{length(at || seconds)}</span>
    </span>
  );
}
