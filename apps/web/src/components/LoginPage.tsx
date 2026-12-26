import { useEffect, useState } from "react";
import { motion, AnimatePresence, useAnimate } from "framer-motion";
import {
  User,
  Lock,
  ArrowRight,
  Loader2,
  Check,
  AlertCircle,
  Clock,
} from "lucide-react";
import { useAuth } from "@/lib/auth-store";
import { friendlyError, SESSION_EXPIRED_TEXT } from "@/lib/friendly-error";
import { BrandLockup } from "@/components/brand/Logo";
import { AssemblingLogo } from "@/components/brand/BrandLoader";
import { PasswordToggle } from "@/components/ui/password-input";

type FieldState = "idle" | "error" | "success";

const easeOutExpo = [0.16, 1, 0.3, 1] as const;

/** Right after the index.html splash the logo has just assembled, so here it only fades in. */
const afterSplash = () => typeof window !== "undefined" && !!window.__sbSplashShown;

/** `expired`: the app sent them here because their session ran out, so say why. */
export default function LoginPage({ expired = false }: { expired?: boolean } = {}) {
  const { login } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [usernameState, setUsernameState] = useState<FieldState>("idle");
  const [passwordState, setPasswordState] = useState<FieldState>("idle");
  const [usernameShake, setUsernameShake] = useState(0);
  const [passwordShake, setPasswordShake] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(expired ? SESSION_EXPIRED_TEXT : null);
  const [success, setSuccess] = useState(false);
  // The words wait for the cube to click shut, unless the splash already showed the logo.
  const [heroDelay] = useState(() => (afterSplash() ? 0.1 : 0.85));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    let ok = true;
    if (username.trim().length < 3) {
      setUsernameState("error");
      setUsernameShake((n) => n + 1);
      ok = false;
    } else {
      setUsernameState("success");
    }
    if (password.length < 4) {
      setPasswordState("error");
      setPasswordShake((n) => n + 1);
      ok = false;
    } else {
      setPasswordState("success");
    }
    if (!ok) return;

    try {
      setSubmitting(true);
      // The /login route moves on as soon as it sees the signed-in user.
      await login(username, password);
      setSuccess(true);
    } catch (err) {
      setSubmitting(false);
      setNotice(null);
      setFormError(friendlyError(err, "Couldn't sign you in. Please try again."));
      setUsernameState("error");
      setPasswordState("error");
      setPasswordShake((n) => n + 1);
    }
  };

  return (
    <main className="relative min-h-screen w-full overflow-hidden bg-white text-slate-900 antialiased dark:bg-transparent dark:text-slate-100">
      {/* Background */}
      <div className="pointer-events-none absolute inset-0 -z-10">
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(1000px 700px at 15% 20%, rgba(10,123,232,0.08), transparent 60%), radial-gradient(900px 600px at 85% 10%, rgba(245,163,0,0.07), transparent 60%), radial-gradient(1200px 800px at 50% 120%, rgba(0,87,194,0.08), transparent 60%)",
          }}
        />
        {/* Dark mode only: soft colour behind the sign-in fields. */}
        <div
          className="absolute inset-0 hidden dark:block"
          style={{
            background:
              "radial-gradient(760px 620px at 74% 42%, rgba(10,123,232,0.2), transparent 70%), radial-gradient(620px 480px at 92% 84%, rgba(245,163,0,0.1), transparent 70%)",
          }}
        />
        <svg
          className="login-drift-a absolute -left-40 -bottom-40 h-[700px] w-[700px] dark:hidden"
          viewBox="0 0 600 600"
          aria-hidden
        >
          <defs>
            <linearGradient id="blueWave" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#0057C2" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#0A7BE8" stopOpacity="0.15" />
            </linearGradient>
          </defs>
          <path
            fill="url(#blueWave)"
            d="M0,600 C120,520 220,520 320,470 C440,410 520,300 600,260 L600,600 Z"
          />
        </svg>
        <svg
          className="login-drift-b absolute -top-40 -right-40 h-[600px] w-[600px] dark:hidden"
          viewBox="0 0 600 600"
          aria-hidden
        >
          <defs>
            <linearGradient id="orangeArc" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F5A300" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#FDBA2D" stopOpacity="0.05" />
            </linearGradient>
          </defs>
          <path
            fill="url(#orangeArc)"
            d="M300,0 C420,60 500,160 540,300 C560,380 520,460 460,500 C480,380 440,240 360,160 C320,120 260,80 300,0 Z"
          />
        </svg>
      </div>

      {/* The sign-in half has its own tint, so the white card stands off it. The logo half stays
          white, because the light logo artwork has a white background. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 hidden w-1/2 border-l border-[#0A7BE8]/10 bg-[linear-gradient(160deg,#E3F0FE_0%,#CFE4FC_60%,#DCEBFC_100%)] lg:block dark:border-white/10 dark:bg-none dark:bg-white/[0.03]"
      />

      <div className="relative z-10 flex min-h-screen flex-col">
        {/* Header */}
        <motion.header
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: easeOutExpo }}
          className="flex shrink-0 items-center px-4 py-4 sm:px-8 lg:px-12"
        >
          {/* The same lockup as inside the app: the name and the tagline start and end together. */}
          <BrandLockup logoSize={44} />
        </motion.header>

        <section className="mx-auto grid w-full max-w-[1400px] flex-1 grid-cols-1 items-center gap-8 px-4 pb-8 sm:px-8 lg:grid-cols-2 lg:px-12">
          {/* Hero: the logo puts itself together, then the words follow it in. */}
          <div className="flex flex-col items-center justify-center text-center">
            <motion.div
              initial={afterSplash() ? { opacity: 0, scale: 0.96 } : false}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.5, ease: easeOutExpo }}
              className="drop-shadow-[0_20px_40px_rgba(10,123,232,0.18)] dark:drop-shadow-[0_24px_50px_rgba(10,123,232,0.35)]"
            >
              <AssemblingLogo play={!afterSplash()} className="h-36 w-36 sm:h-44 sm:w-44 lg:h-56 lg:w-56" />
            </motion.div>
            <motion.h1
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: heroDelay, ease: easeOutExpo }}
              className="mt-6 text-3xl font-bold tracking-tight text-[#0F172A] sm:text-4xl dark:text-white"
            >
              Welcome Back
            </motion.h1>
            <motion.p
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: heroDelay + 0.08, ease: easeOutExpo }}
              className="mt-2 max-w-sm text-sm text-slate-500 sm:text-base dark:text-slate-400"
            >
              Sign in to SBD CRM
            </motion.p>
            <motion.div
              initial={{ opacity: 0, scaleX: 0 }}
              animate={{ opacity: 1, scaleX: 1 }}
              transition={{ duration: 0.6, delay: heroDelay + 0.16, ease: easeOutExpo }}
              className="mt-5 flex items-center gap-1.5"
            >
              <span className="h-1 w-10 rounded-full bg-[#0A7BE8]" />
              <span className="h-1 w-10 rounded-full bg-[#F5A300]" />
            </motion.div>

          </div>

          {/* Sign in: a solid card that is clearly separate from the page (owner, 2026-12-26). */}
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.1, ease: easeOutExpo }}
            className="flex w-full items-center justify-center"
          >
            <div
              className="relative mx-auto w-full max-w-[460px] overflow-hidden rounded-3xl border border-[#0A7BE8]/20 bg-white px-6 pb-8 pt-9 shadow-[0_2px_4px_rgba(0,64,143,0.06),0_12px_24px_-8px_rgba(0,64,143,0.16),0_36px_72px_-20px_rgba(0,64,143,0.32)] sm:px-9 sm:pb-10 sm:pt-11 dark:border-white/15 dark:bg-[#13213A] dark:shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08),0_36px_80px_-16px_rgba(0,0,0,0.8)]"
            >
              {/* The logo's two colours along the top edge. */}
              <div aria-hidden className="absolute inset-x-0 top-0 flex h-1.5">
                <span className="flex-1 bg-logo-blue" />
                <span className="flex-1 bg-logo-orange" />
              </div>
              <div className="text-center">
                <h2 className="text-xl font-bold tracking-tight text-[#0F172A] sm:text-2xl dark:text-white">
                  Sign in to your account
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Enter your credentials to continue
                </p>
              </div>

              <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
                <FormField
                  label="Username"
                  delay={0.2}
                  shakeKey={usernameShake}
                  state={usernameState}
                  error={usernameState === "error" && !formError ? "Please enter your username" : ""}
                >
                  <InputWithIcon
                    icon={<User className="h-4 w-4" />}
                    type="text"
                    placeholder="Enter your username"
                    value={username}
                    autoComplete="username"
                    aria-label="Username"
                    state={usernameState}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      if (usernameState !== "idle") setUsernameState("idle");
                      if (formError) setFormError(null);
                    }}
                  />
                </FormField>

                <FormField
                  label="Password"
                  delay={0.28}
                  shakeKey={passwordShake}
                  state={passwordState}
                  error={passwordState === "error" && !formError ? "Enter your password" : ""}
                  rightSlot={
                    <div className="mt-1.5 flex justify-end">
                      <button
                        type="button"
                        className="text-xs font-medium text-[#0A7BE8] transition-colors hover:text-[#0057C2] hover:underline dark:text-sky-400 dark:hover:text-sky-300"
                      >
                        Forgot Password?
                      </button>
                    </div>
                  }
                >
                  <InputWithIcon
                    icon={<Lock className="h-4 w-4" />}
                    type={showPassword ? "text" : "password"}
                    placeholder="Enter your password"
                    value={password}
                    autoComplete="current-password"
                    aria-label="Password"
                    state={passwordState}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (passwordState !== "idle") setPasswordState("idle");
                      if (formError) setFormError(null);
                    }}
                    rightIcon={
                      <PasswordToggle
                        shown={showPassword}
                        onToggle={() => setShowPassword((v) => !v)}
                        className="rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-100"
                      />
                    }
                  />
                </FormField>

                <AnimatePresence>
                  {notice && !formError && (
                    <motion.div
                      role="status"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-300"
                    >
                      <Clock className="h-4 w-4" /> {notice}
                    </motion.div>
                  )}
                  {formError && (
                    <motion.div
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-600 dark:border-red-400/30 dark:bg-red-500/10 dark:text-red-300"
                    >
                      <AlertCircle className="h-4 w-4" /> {formError}
                    </motion.div>
                  )}
                </AnimatePresence>

                <motion.button
                  type="submit"
                  disabled={submitting || success}
                  whileHover={submitting || success ? {} : { scale: 1.01, y: -1 }}
                  whileTap={submitting || success ? {} : { scale: 0.985 }}
                  className="group relative mt-2 flex h-12 w-full items-center justify-center gap-2 overflow-hidden rounded-xl text-sm font-semibold text-white shadow-[0_10px_30px_rgba(10,123,232,0.35)] transition-shadow duration-300 hover:shadow-[0_18px_40px_rgba(10,123,232,0.45)] disabled:opacity-90"
                  style={{
                    backgroundImage:
                      "linear-gradient(120deg, #0A7BE8 0%, #0057C2 50%, #003d99 100%)",
                  }}
                >
                  {success ? (
                    <>
                      <Check className="h-4 w-4" /> Signed in
                    </>
                  ) : submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" /> Signing in...
                    </>
                  ) : (
                    <>
                      Sign in
                      <ArrowRight className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" />
                    </>
                  )}
                </motion.button>
              </form>
            </div>
          </motion.div>
        </section>
      </div>
    </main>
  );
}

function FormField({
  label,
  children,
  delay,
  state,
  error,
  shakeKey,
  rightSlot,
}: {
  label: string;
  children: React.ReactNode;
  delay: number;
  state: FieldState;
  error?: string;
  shakeKey: number;
  rightSlot?: React.ReactNode;
}) {
  const [scope, animate] = useAnimate<HTMLDivElement>();
  useEffect(() => {
    if (shakeKey > 0) animate(scope.current, { x: [0, -7, 6, -4, 3, 0] }, { duration: 0.4, ease: "easeOut" });
  }, [shakeKey, animate, scope]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay, ease: easeOutExpo }}
    >
      <label className="mb-1.5 block text-xs font-semibold text-[#0F172A] dark:text-slate-200">{label}</label>
      {/* Shaken in place: re-mounting it (a changing key) would drop focus from the input. */}
      <div ref={scope}>{children}</div>
      <AnimatePresence>
        {state === "error" && error && (
          <motion.p
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className="mt-1 text-[11px] font-medium text-red-500 dark:text-red-300"
          >
            {error}
          </motion.p>
        )}
      </AnimatePresence>
      {rightSlot}
    </motion.div>
  );
}

function InputWithIcon({
  icon,
  rightIcon,
  state = "idle",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & {
  icon: React.ReactNode;
  rightIcon?: React.ReactNode;
  state?: FieldState;
}) {
  const borderClass =
    state === "error"
      ? "border-red-400 focus-within:border-red-500 focus-within:ring-red-100 dark:focus-within:ring-red-500/20"
      : state === "success"
        ? "border-emerald-400 focus-within:border-emerald-500 focus-within:ring-emerald-100 dark:focus-within:ring-emerald-500/20"
        : "border-slate-300 hover:border-slate-400 focus-within:border-[#0A7BE8] focus-within:ring-[#0A7BE8]/15 dark:border-white/15 dark:hover:border-white/25 dark:focus-within:border-sky-400 dark:focus-within:ring-sky-400/20";

  return (
    <div
      className={`group flex h-12 items-center gap-2.5 rounded-xl border bg-slate-50 px-3.5 transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-200 focus-within:bg-white focus-within:ring-4 dark:bg-black/20 dark:focus-within:bg-black/30 ${borderClass}`}
    >
      <span className="text-slate-400 transition-colors group-focus-within:text-[#0A7BE8] dark:group-focus-within:text-sky-400">
        {icon}
      </span>
      <input
        {...props}
        className="flex-1 bg-transparent text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white dark:placeholder:text-slate-500"
      />
      {state === "success" && (
        <motion.span
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white"
        >
          <Check className="h-3 w-3" />
        </motion.span>
      )}
      {rightIcon}
    </div>
  );
}
