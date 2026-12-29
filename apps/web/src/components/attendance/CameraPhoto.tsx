import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Loader2, SwitchCamera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Facing = "user" | "environment";

function cameraProblem(e: unknown) {
  const name = (e as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "The camera is blocked. Allow it for this site in the phone's or browser's settings and try again, or take the photo with the button below.";
  if (name === "NotFoundError") return "No camera was found on this device.";
  return "The camera could not be opened here. Take the photo with the button below.";
}

/**
 * The live camera of the login, logout and overtime photo (owner, 2026-12-29): the front one first,
 * with a button for the back one. The front picture is shown as in a mirror; the photo saved is not.
 * Where the camera can't open, the phone's own camera or a file is used as before. The camera is
 * turned off after the photo, on switching and when this leaves the screen.
 */
export function CameraPhoto({ preview, onPhoto }: { preview: string | null; onPhoto: (photo: File | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  /** Goes up whenever the camera is let go, so one that opens too late is turned off at once. */
  const run = useRef(0);
  const [facing, setFacing] = useState<Facing>("user");
  const [live, setLive] = useState(false);
  const [several, setSeveral] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const taken = preview !== null;

  const release = useCallback(() => {
    run.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setLive(false);
  }, []);

  useEffect(() => {
    if (taken) return;
    const mine = ++run.current;
    setProblem(null);
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("No camera access in this browser");
        const opened = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (mine !== run.current) return opened.getTracks().forEach((t) => t.stop());
        stream.current = opened;
        // The phone took the camera back, as for a call.
        opened.getVideoTracks()[0]?.addEventListener("ended", () => {
          if (mine !== run.current) return;
          release();
          setProblem("The camera stopped. Try again, or take the photo with the button below.");
        });
        if (video.current) {
          video.current.srcObject = opened;
          await video.current.play().catch(() => {});
        }
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        if (mine === run.current) setSeveral(devices.filter((d) => d.kind === "videoinput").length > 1);
      } catch (e) {
        if (mine !== run.current) return;
        release();
        setProblem(cameraProblem(e));
      }
    })();
    return release;
  }, [facing, attempt, taken, release]);

  const take = () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")!.drawImage(v, 0, 0);
    const mine = run.current;
    canvas.toBlob(
      (blob) => {
        if (mine !== run.current) return;
        if (!blob) return setProblem("The photo could not be taken. Take it with the button below.");
        release();
        onPhoto(new File([blob], "photo.jpg", { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.92,
    );
  };

  return (
    <div className="grid gap-2">
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="user"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onPhoto(f);
        }}
      />
      {preview ? (
        <>
          <img src={preview} alt="Your photo" className="h-64 w-full rounded-xl border bg-muted/40 object-contain" />
          <Button type="button" variant="outline" className="h-11" onClick={() => onPhoto(null)}>
            <Camera className="mr-2 h-4 w-4" aria-hidden /> Take again
          </Button>
        </>
      ) : problem ? (
        <>
          <p role="alert" className="rounded-xl border border-brand-orange/40 bg-brand-orange/5 p-3 text-sm">{problem}</p>
          <Button type="button" variant="outline" className="h-32 w-full flex-col gap-2 rounded-xl border-dashed text-base" onClick={() => input.current?.click()}>
            <Camera className="h-8 w-8 text-primary" aria-hidden /> Take photo
          </Button>
          <Button type="button" variant="ghost" onClick={() => setAttempt((n) => n + 1)}>Try the camera again</Button>
        </>
      ) : (
        <>
          <div className="relative h-64 overflow-hidden rounded-xl border bg-black">
            <video ref={video} autoPlay muted playsInline aria-label="Camera" onLoadedData={() => setLive(true)} className={cn("h-full w-full object-contain", facing === "user" && "-scale-x-100")} />
            {!live && (
              <span role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white">
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> Opening the camera…
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" className="h-11 flex-1" disabled={!live} onClick={take}>
              <Camera className="mr-2 h-4 w-4" aria-hidden /> Take photo
            </Button>
            {several && (
              <Button type="button" variant="outline" className="h-11" disabled={!live} onClick={() => setFacing((f) => (f === "user" ? "environment" : "user"))}>
                <SwitchCamera className="mr-2 h-4 w-4" aria-hidden /> Switch camera
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
