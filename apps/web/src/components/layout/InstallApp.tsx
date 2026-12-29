import { useState } from "react";
import { Download, Share, SquarePlus, Smartphone } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { promptInstall, useInstallPlatform } from "@/lib/install";

/** The Android app: a thin wrapper that opens this site full screen (see android/README.md). */
const ANDROID_APK_URL = "/app/sbd-bms.apk";

/**
 * "Install app" in the account menu, with its steps dialog. Hidden once the app is installed.
 * On Android Chrome it shows Chrome's own install dialog; everywhere else it opens the steps for
 * that phone. Returns the menu item and the dialog separately: the dialog must sit outside the
 * menu, which unmounts its content as it closes.
 */
export function useInstallApp() {
  const platform = useInstallPlatform();
  const [open, setOpen] = useState(false);
  const menuItem =
    platform === "installed" ? null : (
      <DropdownMenuItem
        onSelect={async () => {
          if (platform === "prompt" && (await promptInstall())) return;
          setOpen(true);
        }}
      >
        <Smartphone className="mr-2 h-4 w-4" /> Install app
      </DropdownMenuItem>
    );
  const dialog = <InstallAppDialog open={open} onOpenChange={setOpen} />;
  return { menuItem, dialog };
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
        {n}
      </span>
      <span className="pt-0.5 text-sm leading-relaxed">{children}</span>
    </li>
  );
}

export function InstallAppDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const platform = useInstallPlatform();
  const ios = platform === "ios";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Install SBD BMS on your phone</DialogTitle>
          <DialogDescription>
            It opens full screen from your home screen, like any other app, and always has the
            latest version.
          </DialogDescription>
        </DialogHeader>

        {ios ? (
          <section className="space-y-3">
            <h3 className="as-typed text-sm font-semibold">iPhone / iPad</h3>
            <ol className="space-y-3">
              <Step n={1}>
                Open this page in <b>Safari</b>.
              </Step>
              <Step n={2}>
                Tap <b>Share</b>{" "}
                <Share
                  className="inline h-4 w-4 align-text-bottom text-primary"
                  aria-label="Share icon"
                />{" "}
                at the bottom of the screen (top right on <span className="as-typed">iPad</span>).
              </Step>
              <Step n={3}>
                Scroll down and tap <b>Add to Home Screen</b>{" "}
                <SquarePlus
                  className="inline h-4 w-4 align-text-bottom text-primary"
                  aria-label="Add icon"
                />
                , then <b>Add</b>.
              </Step>
            </ol>
          </section>
        ) : (
          <div className="space-y-5">
            <section className="space-y-3">
              <h3 className="text-sm font-semibold">Android</h3>
              <Button asChild className="w-full gap-2">
                <a href={ANDROID_APK_URL} download>
                  <Download className="h-4 w-4" /> Download the Android app
                </a>
              </Button>
              <ol className="space-y-3">
                <Step n={1}>
                  Open the downloaded file <b className="as-typed whitespace-nowrap">sbd-bms.apk</b>.
                </Step>
                <Step n={2}>
                  If the phone asks, allow your browser to <b>install unknown apps</b>, then tap{" "}
                  <b>Install</b>.
                </Step>
              </ol>
              <p className="text-xs text-muted-foreground">
                Or in Chrome: menu <b>⋮</b> then <b>Add to Home screen</b> / <b>Install app</b>.
              </p>
            </section>
            <section className="space-y-2 border-t pt-4">
              <h3 className="as-typed text-sm font-semibold">iPhone</h3>
              <p className="text-sm text-muted-foreground">
                Open this site in Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>.
              </p>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
