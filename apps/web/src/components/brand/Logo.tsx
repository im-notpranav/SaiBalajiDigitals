import { cn } from "@/lib/utils";

interface LogoProps {
  size?: number;
  className?: string;
}

/**
 * The logo artwork for both themes. The light one sits on solid white with black lettering, so
 * dark mode swaps to a cut-out with light lettering. `mark` is the small copy for under 64px; in
 * dark it also drops the "Digitals" word, which turns into a smudge at that size.
 */
export function LogoImage({
  mark = false,
  alt = "Sai Balaji Digitals",
  className,
}: {
  mark?: boolean;
  alt?: string;
  className?: string;
}) {
  return (
    <>
      <img
        src={mark ? "/logo-mark.webp" : "/logo.webp"}
        alt={alt}
        className={cn("object-cover dark:hidden", className)}
      />
      <img
        src={mark ? "/logo-dark-mark.webp" : "/logo-dark.webp"}
        alt={alt}
        className={cn("hidden object-contain dark:block", className)}
      />
    </>
  );
}

export function Logo({ size = 40, className }: LogoProps) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-xl shadow-sm dark:rounded-none dark:shadow-none",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <LogoImage mark={size < 64} className="h-full w-full" />
    </div>
  );
}

interface BrandLockupProps {
  compact?: boolean;
  logoSize?: number;
  className?: string;
}

export function BrandLockup({ compact = false, logoSize = 40, className }: BrandLockupProps) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <Logo size={logoSize} />
      {/* The name and the tagline start and end together (owner, 2026-12-26). The name's letters are
          spaced to the tagline's width, less the space after the last one; justifying both lines
          takes up what is left, whatever font is in use. */}
      <div className="w-max whitespace-nowrap leading-tight">
        <div
          className={cn(
            "font-bold text-primary-deep [text-align-last:justify] dark:text-foreground",
            compact ? "text-[13px] tracking-wide sm:text-sm" : "-mr-[0.14em] text-sm tracking-[0.14em]",
          )}
        >
          SAI BALAJI DIGITALS
        </div>
        {!compact && (
          <div className="text-[11px] text-muted-foreground [text-align-last:justify]">
            Where <span className="font-medium text-primary">Excellence</span> meets{" "}
            <span className="font-medium text-brand-orange">precision</span>
          </div>
        )}
      </div>
    </div>
  );
}
