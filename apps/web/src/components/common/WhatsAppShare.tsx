import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { drawSheet, sendPicture, type SheetPicture } from "@/lib/share-picture";

const SAYS = {
  shared: "Picture handed to WhatsApp",
  copied: "Picture copied. In the WhatsApp group press Ctrl+V, then Enter",
  downloaded: "Picture downloaded. Attach it in the WhatsApp group",
} as const;

/** One button from a table on the page to a WhatsApp group; see lib/share-picture.ts. */
export function WhatsAppShare({
  picture,
  fileName,
  text,
  groupLink,
  groupName,
  onShared,
  disabled,
  label = "Share To WhatsApp",
}: {
  /** Made only on the press, from what is on the page. */
  picture: () => SheetPicture;
  fileName: string;
  text: string;
  groupLink?: string | null;
  groupName?: string | null;
  onShared?: () => void;
  disabled?: boolean;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const share = async () => {
    setBusy(true);
    try {
      const how = await sendPicture(await drawSheet(picture()), fileName, text, groupLink);
      if (how === "cancelled") return;
      toast.success(SAYS[how]);
      onShared?.();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      type="button"
      onClick={share}
      disabled={disabled || busy}
      title={groupName ? `Opens the group ${groupName}` : undefined}
      className="bg-[#16a34a] text-white hover:bg-[#15803d]"
    >
      <MessageCircle className="h-4 w-4" aria-hidden />
      {busy ? "Making the picture…" : label}
    </Button>
  );
}
