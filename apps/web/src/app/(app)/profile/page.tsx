"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Loader2, User, Mail, Phone, ShieldCheck, ShieldAlert, CalendarDays,
  Building2, GraduationCap, CreditCard, BookOpen, ArrowRight, Layers,
  Download, ExternalLink, CircleHelp,
  KeyRound,
  Link2,
  Unlink,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import api from "@/lib/api";
import { authErrorMessage, GOOGLE_LINK_MARKER, getAuthMethods, startGoogleLink, unlinkGoogle } from "@/lib/auth-passwordless";
import { formatDisplayDate } from "@/lib/dates";
import { chapaReceiptUrl } from "@/lib/chapa-receipt";
import { newPaymentTicketHref, shouldOfferPaymentSupport } from "@/lib/support";
import { ConfirmationEndStateMessage } from "@/components/payment/confirmation-end-state";
import type { FullProfile } from "@/types";

import { toast } from "sonner";

/** Browser-facing state of one online payment (GET /payments/chapa/verify). */
interface VerifyState {
  paymentId?: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "REVERSED" | "EXPIRED" | "CANCELLED";
  receiptNumber?: string | null;
  /** The money is confirmed but the payment is not approved yet. */
  confirmationPending?: boolean;
  message?: string | null;
}

const CONFIRMATION_PENDING_FALLBACK =
  "We have your payment, but the confirmation is still being processed. Please wait and do not pay again — your access activates automatically.";

// The verify endpoint is capped at 10 requests/minute per client (it re-checks
// every call with Chapa), so keep the poll slow and short: 15s apart for about
// five minutes is under the limit even with two unresolved checkouts.
const POLL_INTERVAL_MS = 15_000;
const POLL_LIMIT = 20;

// Subscription and payment dates are UTC instants; students see them in Addis
// Ababa time (see lib/dates).
const formatDate = formatDisplayDate;

// Status chip colors driven by semantic state tokens
function statusStyle(status: string): React.CSSProperties {
  const s = status.toUpperCase();
  if (s === "ACTIVE" || s === "APPROVED")
    return { background: "rgba(16,185,129,0.14)", color: "var(--state-success)" };
  if (s === "PENDING")
    return { background: "rgba(245,158,11,0.14)", color: "var(--state-warning)" };
  if (s === "EXPIRED" || s === "CANCELLED")
    return { background: "rgba(148,163,184,0.14)", color: "var(--state-muted, #94a3b8)" };
  return { background: "rgba(239,68,68,0.14)", color: "var(--state-error)" };
}

function Row({ icon: Icon, label, value }: {
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 py-2.5">
      <div
        className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
        style={{ background: "var(--teal-dim)" }}
      >
        <Icon className="h-4 w-4" style={{ color: "var(--teal)" }} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] uppercase tracking-wider text-muted">{label}</p>
        <div className="text-sm font-medium text-primary truncate">{value}</div>
      </div>
    </div>
  );
}

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="glass-panel p-5">
      <h2 className="text-sm font-semibold text-primary mb-2">{title}</h2>
      <div className="divide-y" style={{ borderColor: "var(--border-default)" }}>
        {children}
      </div>
    </div>
  );
}

export default function ProfilePage() {
  const { user, checkAuth } = useAuth();
  const [profile, setProfile] = useState<FullProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [fullName, setFullName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [unlinkingGoogle, setUnlinkingGoogle] = useState(false);
  // Whether the API has Google sign-in switched on. The row is shown when it is
  // on, and also when an identity is already linked so it can be disconnected
  // after the deployer turns the method off.
  const [googleEnabled, setGoogleEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    api.get<{ user: FullProfile }>("/users/me/full")
      .then((r) => {
        if (!active) return;
        setProfile(r.data.user);
        setFullName(r.data.user.fullName);
      })
      .catch(() => active && setProfile(null))
      .finally(() => active && setLoading(false));
    // A separate, non-blocking read: a failure here only hides the connect
    // action, it never stops the profile from rendering.
    getAuthMethods()
      .then((methods) => active && setGoogleEnabled(methods.googleEnabled))
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  // Chapa checkouts whose confirmation has not landed yet. The verify endpoint
  // answers with an explicit "confirmation pending" state (and a message that
  // tells the student not to pay again), so the page polls for a couple of
  // minutes and refreshes the history as soon as the payment is approved.
  const awaitingConfirmation = (profile?.payments ?? []).filter(
    (p) =>
      p.method === "CHAPA" &&
      !!p.txRef &&
      (p.status === "PENDING" ||
        p.status === "EXPIRED" ||
        p.status === "CANCELLED"),
  );
  const awaitingKey = awaitingConfirmation.map((p) => p.id).join(",");
  const [pendingConfirmations, setPendingConfirmations] = useState<
    Record<string, string | null>
  >({});
  // The key whose poll window has run out. Storing the key (rather than a
  // boolean reset in an effect) means a new payment starts polling cleanly.
  const [exhaustedFor, setExhaustedFor] = useState<string | null>(null);
  const pollingExhausted = !!awaitingKey && exhaustedFor === awaitingKey;

  const reloadProfile = useCallback(() => {
    return api
      .get<{ user: FullProfile }>("/users/me/full")
      .then((r) => setProfile(r.data.user));
  }, []);

  useEffect(() => {
    if (!awaitingKey) return;
    let active = true;
    let polls = 0;
    const timer = setInterval(() => {
      polls += 1;
      void (async () => {
        for (const payment of awaitingConfirmation) {
          try {
            const res = await api.get<VerifyState>(
              `/payments/chapa/verify/${payment.txRef}`,
            );
            if (!active) return;
            setPendingConfirmations((current) => {
              const next = { ...current };
              if (res.data.confirmationPending) {
                next[payment.id] = res.data.message ?? null;
              } else {
                delete next[payment.id];
              }
              return next;
            });
            if (res.data.status === "APPROVED") {
              setPendingConfirmations({});
              await reloadProfile();
              return;
            }
          } catch {
            // transient — the next tick tries again
          }
        }
        if (polls >= POLL_LIMIT) {
          setExhaustedFor(awaitingKey);
          clearInterval(timer);
        }
      })();
    }, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingKey, reloadProfile]);

  async function handleSave() {
    if (!fullName.trim()) return;
    setSaving(true);
    setSaved(false);
    try {
      await api.patch("/users/me/profile", { fullName: fullName.trim() });
      await checkAuth();
      setProfile((p) => (p ? { ...p, fullName: fullName.trim() } : p));
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
        "Failed to update profile";
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function downloadReceipt(paymentId: string) {
    try {
      const res = await api.get(`/payments/${paymentId}/document`, {
        responseType: "blob",
      });
      const url = URL.createObjectURL(res.data);
      window.open(url, "_blank");
    } catch {
      toast.error("Receipt is not available yet.");
    }
  }

  async function cancelPayment(paymentId: string) {
    try {
      await api.post(`/payments/${paymentId}/cancel`);
      toast.success("Pending online payment cancelled.");
      const res = await api.get("/users/me/full");
      setProfile(res.data);
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message ?? "Could not cancel the payment.";
      toast.error(message);
    }
  }

  async function handleChangePassword() {
    if (!currentPassword || !newPassword || !confirmPassword) {
      toast.error("Fill in all password fields");
      return;
    }
    if (newPassword.length < 8) {
      toast.error("New password must be at least 8 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }

    setChangingPassword(true);
    try {
      await api.patch("/users/me/password", {
        currentPassword,
        newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success("Password changed successfully");
    } catch (err: unknown) {
      toast.error(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message ?? "Failed to change password",
      );
    } finally {
      setChangingPassword(false);
    }
  }

  const role = profile?.role ?? user?.role;
  const isStudent = role === "STUDENT";
  const isTeacher = role === "TEACHER";
  const googleLinked = (profile?.authIdentities ?? []).some(
    (identity) => identity.provider === "GOOGLE",
  );
  const canUnlinkGoogle = googleLinked && !!profile?.passwordLoginEnabled;

  async function handleLinkGoogle() {
    setLinkingGoogle(true);
    try {
      // A full navigation, not a fetch: the API sets the transaction's binding
      // cookie before redirecting to Google, and that only survives a real
      // top-level navigation.
      const { authorizationUrl } = await startGoogleLink();
      window.sessionStorage.setItem(GOOGLE_LINK_MARKER, "1");
      window.location.assign(authorizationUrl);
    } catch (err: unknown) {
      setLinkingGoogle(false);
      toast.error(
        authErrorMessage(err, "Could not connect Google. Please try again."),
      );
    }
  }

  async function handleUnlinkGoogle() {
    setUnlinkingGoogle(true);
    try {
      await unlinkGoogle();
      setConfirmUnlink(false);
      toast.success("Google disconnected from this account.");
      await reloadProfile();
    } catch (err: unknown) {
      toast.error(
        authErrorMessage(err, "Could not disconnect Google. Please try again."),
      );
    } finally {
      setUnlinkingGoogle(false);
    }
  }

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto">
        <div className="h-40 rounded-2xl skeleton mb-4" />
        <div className="h-56 rounded-2xl skeleton" />
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-primary mb-1">Profile</h1>
        <p className="text-secondary text-sm">Your account and academic details.</p>
      </div>

      {/* -- Identity header ----------------------------------- */}
      <div className="glass-panel p-6 flex items-center gap-4">
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center flex-shrink-0"
          style={{
            background: "linear-gradient(135deg, #147878 0%, #1A9494 100%)",
            boxShadow: "0 0 20px var(--teal-glow)",
          }}
        >
          <User className="h-7 w-7 text-white" />
        </div>
        <div className="min-w-0">
          <p className="text-lg font-bold text-primary truncate">{profile?.fullName}</p>
          <p className="text-sm text-secondary truncate">{profile?.email}</p>
          <div className="flex items-center gap-2 mt-1.5">
            <span
              className="text-[10px] font-bold px-2 py-0.5 rounded-full"
              style={{ background: "var(--teal-dim)", color: "var(--teal)" }}
            >
              {role}
            </span>
            {profile?.isEmailVerified ? (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                style={statusStyle("ACTIVE")}>
                <ShieldCheck className="h-3 w-3" /> Verified
              </span>
            ) : (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                style={statusStyle("REJECTED")}>
                <ShieldAlert className="h-3 w-3" /> Unverified
              </span>
            )}
          </div>
        </div>
      </div>

      {/* -- Account (all roles) ------------------------------- */}
      <SectionCard title="Account">
        <Row icon={User} label="Full name" value={
          <div className="flex items-center gap-2 pt-1">
            <input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              aria-label="Full name"
              placeholder="Your full name"
              className="flex-1 rounded-lg px-3 py-2 text-sm text-primary outline-none transition-all"
              style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)" }}
              onFocus={(e) => { e.currentTarget.style.border = "1px solid var(--teal)"; }}
              onBlur={(e) => { e.currentTarget.style.border = "1px solid var(--border-default)"; }}
            />
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !fullName.trim() || fullName === profile?.fullName}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold text-white transition-all disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: "linear-gradient(135deg, #0F6B6B, #147878)" }}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {saving ? "Saving" : saved ? "✓ Saved" : "Save"}
            </button>
          </div>
        } />
        <Row icon={Mail} label="Email" value={profile?.email} />
        <Row icon={Phone} label="Phone" value={profile?.phoneNumber || "Not set"} />
        <Row icon={CalendarDays} label="Member since" value={formatDate(profile?.createdAt)} />
      </SectionCard>

      {/* -- Sign-in methods ---------------------------------- */}
      <div className="glass-panel p-5">
        <div className="flex items-center gap-2 mb-4">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center"
            style={{ background: "var(--teal-dim)" }}
          >
            <Link2 className="h-4 w-4" style={{ color: "var(--teal)" }} />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-primary">Sign-in methods</h2>
            <p className="text-xs text-muted">The ways you can get into this account.</p>
          </div>
        </div>

        <div className="space-y-2">
          <div
            className="flex items-center justify-between gap-3 rounded-xl px-3 py-2.5"
            style={{ border: "1px solid var(--border-default)" }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <KeyRound className="h-4 w-4 flex-shrink-0" style={{ color: "var(--teal)" }} />
              <div className="min-w-0">
                <p className="text-sm font-medium text-primary">Password</p>
                <p className="text-[11px] text-muted">
                  {profile?.passwordLoginEnabled
                    ? "Set — you can sign in with your email and password."
                    : "Not set yet — Google is the only way in right now."}
                </p>
              </div>
            </div>
            <span
              className="flex-shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full"
              style={statusStyle(profile?.passwordLoginEnabled ? "ACTIVE" : "PENDING")}
            >
              {profile?.passwordLoginEnabled ? "Ready" : "Not set"}
            </span>
          </div>

          {(googleEnabled || googleLinked) && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3 py-2.5"
            style={{ border: "1px solid var(--border-default)" }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="h-4 w-4 flex-shrink-0 rounded-full text-[10px] font-bold flex items-center justify-center"
                style={{ background: "var(--bg-elevated)", color: "var(--teal)" }}
                aria-hidden="true"
              >
                G
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-primary">Google</p>
                <p className="text-[11px] text-muted">
                  {googleLinked
                    ? "Connected — you can sign in with Google."
                    : "Not connected. Link it to sign in with one tap."}
                </p>
              </div>
            </div>

            {confirmUnlink ? (
              <div className="flex items-center gap-2 flex-shrink-0">
                <span className="text-[11px] text-muted">Disconnect Google?</span>
                <button
                  type="button"
                  onClick={() => setConfirmUnlink(false)}
                  className="inline-flex min-h-11 items-center px-3 rounded-lg text-xs font-semibold text-secondary"
                  style={{ border: "1px solid var(--border-default)" }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleUnlinkGoogle}
                  disabled={unlinkingGoogle}
                  className="inline-flex min-h-11 items-center gap-1.5 px-3 rounded-lg text-xs font-semibold text-white disabled:opacity-50"
                  style={{ background: "var(--state-error, #EF4444)" }}
                >
                  {unlinkingGoogle ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {unlinkingGoogle ? "Disconnecting..." : "Disconnect"}
                </button>
              </div>
            ) : googleLinked ? (
              <button
                type="button"
                onClick={() => setConfirmUnlink(true)}
                disabled={!canUnlinkGoogle}
                title={
                  canUnlinkGoogle
                    ? undefined
                    : "Set a password first so you can still sign in."
                }
                className="inline-flex min-h-11 items-center gap-1.5 px-3 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ color: "var(--state-error, #EF4444)" }}
              >
                <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                Unlink
              </button>
            ) : (
              <button
                type="button"
                onClick={handleLinkGoogle}
                disabled={linkingGoogle}
                className="inline-flex min-h-11 items-center gap-1.5 px-3.5 rounded-lg text-xs font-semibold text-white transition-all disabled:opacity-50"
                style={{ background: "linear-gradient(135deg, #0F6B6B, #147878)" }}
              >
                {linkingGoogle ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {linkingGoogle ? "Opening Google..." : "Connect Google"}
              </button>
            )}
          </div>
        )}
        </div>

        {googleLinked && !profile?.passwordLoginEnabled && (
          <p
            role="status"
            className="mt-3 text-[11px] leading-relaxed"
            style={{ color: "var(--state-warning)" }}
          >
            Set a password before unlinking Google, so you can still sign in. Use
            &ldquo;Forgot password&rdquo; on the sign-in page, then come back here.
          </p>
        )}
      </div>

      <div className="glass-panel p-5">
        <div className="flex items-center gap-2 mb-4">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center"
            style={{ background: "var(--teal-dim)" }}
          >
            <KeyRound className="h-4 w-4" style={{ color: "var(--teal)" }} />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-primary">Change password</h2>
            <p className="text-xs text-muted">Use your current password to protect this account.</p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <input
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            type="password"
            placeholder="Current password"
            aria-label="Current password"
            className="rounded-lg px-3 py-2 text-sm text-primary outline-none transition-all"
            style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)" }}
          />
          <input
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            type="password"
            placeholder="New password"
            aria-label="New password"
            className="rounded-lg px-3 py-2 text-sm text-primary outline-none transition-all"
            style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)" }}
          />
          <input
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            type="password"
            placeholder="Confirm password"
            aria-label="Confirm new password"
            className="rounded-lg px-3 py-2 text-sm text-primary outline-none transition-all"
            style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)" }}
          />
        </div>
        <button
          type="button"
          onClick={handleChangePassword}
          disabled={changingPassword}
          className="mt-3 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-semibold text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          style={{ background: "linear-gradient(135deg, #0F6B6B, #147878)" }}
        >
          {changingPassword ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {changingPassword ? "Changing..." : "Change password"}
        </button>
      </div>

      {/* -- Academic (student) -------------------------------- */}
      {isStudent && (
        <SectionCard title="Academic">
          <Row icon={Building2} label="Department" value={profile?.department?.name || "Not assigned"} />
          <Row icon={GraduationCap} label="Academic year" value={profile?.academicYear?.label || "Not assigned"} />
          <Row icon={Layers} label="Semesters" value={
            profile?.academicYear?.semesters?.length
              ? profile.academicYear.semesters.map((s) => s.name).join(" · ")
              : "—"
          } />
        </SectionCard>
      )}

      {/* -- Subscription & payments (student) ----------------- */}
      {isStudent && (
        <div className="glass-panel p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-primary">Subscription</h2>
            {!profile?.subscription && (
              <Link href="/pricing" className="text-xs font-semibold inline-flex items-center gap-1"
                style={{ color: "var(--teal)" }}>
                Subscribe <ArrowRight className="h-3 w-3" />
              </Link>
            )}
          </div>

          {profile?.subscription ? (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                  style={{ background: "var(--teal-dim)" }}>
                  <CreditCard className="h-4 w-4" style={{ color: "var(--teal)" }} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-primary">{profile.subscription.plan.name}</p>
                  <p className="text-xs text-muted">
                    {formatDate(profile.subscription.startDate)} – {formatDate(profile.subscription.endDate)}
                  </p>
                </div>
                <span className="text-[10px] font-bold px-2 py-1 rounded-full"
                  style={statusStyle(profile.subscription.status)}>
                  {profile.subscription.status}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted">No active subscription. Subscribe to unlock all course materials.</p>
          )}

          {profile?.payments && profile.payments.length > 0 && (
            <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border-default)" }}>
              <p className="text-[11px] uppercase tracking-wider text-muted mb-2">Recent payments</p>
              <div className="space-y-2">
                {profile.payments.map((p) => {
                  const pendingMessage = pendingConfirmations[p.id];
                  const gatewayReceipt = chapaReceiptUrl(p.chapaRef);
                  const hasPendingConfirmation =
                    Object.prototype.hasOwnProperty.call(
                      pendingConfirmations,
                      p.id,
                    );
                  return (
                  <div key={p.id}>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-secondary truncate">
                      {p.plan?.name ?? "Payment"} · {formatDate(p.createdAt)}
                    </span>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      {p.status === "APPROVED" && gatewayReceipt && (
                        <a
                          href={gatewayReceipt}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-semibold transition-colors"
                          style={{ color: "var(--teal)" }}
                        >
                          <ExternalLink className="h-3 w-3" /> Chapa receipt
                        </a>
                      )}
                      {p.status === "APPROVED" && (
                        <button
                          type="button"
                          onClick={() => downloadReceipt(p.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold transition-colors"
                          style={{ color: "var(--teal)" }}
                        >
                          <Download className="h-3 w-3" /> College receipt
                        </button>
                      )}
                      {p.status === "PENDING" && p.method === "CHAPA" && !hasPendingConfirmation && (
                        <button
                          type="button"
                          onClick={() => cancelPayment(p.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold transition-colors"
                          style={{ color: "var(--state-error)" }}
                        >
                          Cancel
                        </button>
                      )}
                      {/* Rejected, expired, reversed, or a pending manual
                          receipt well past the review window: support is the
                          right next step, and the ticket is prefilled with this
                          payment. Never offered for an in-flight payment. */}
                      {shouldOfferPaymentSupport(p) && (
                        <Link
                          href={newPaymentTicketHref(p.id)}
                          className="inline-flex h-11 items-center gap-1 text-[11px] font-semibold transition-colors"
                          style={{ color: "var(--teal)" }}
                        >
                          <CircleHelp className="h-3 w-3" aria-hidden="true" />
                          Get help
                        </Link>
                      )}
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                        style={statusStyle(p.status)}>
                        {p.status}
                      </span>
                    </div>
                  </div>
                  {hasPendingConfirmation && (
                    pendingMessage ? (
                      <p className="mt-1 text-[11px] leading-relaxed"
                        style={{ color: "var(--state-warning)" }}>
                        {pendingMessage}
                      </p>
                    ) : pollingExhausted ? (
                      <ConfirmationEndStateMessage
                        reference={p.txRef ?? p.id}
                        className="mt-1 text-[11px] leading-relaxed"
                      />
                    ) : (
                      <p className="mt-1 text-[11px] leading-relaxed"
                        style={{ color: "var(--state-warning)" }}>
                        {CONFIRMATION_PENDING_FALLBACK}
                      </p>
                    )
                  )}
                  </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* -- Teaching (teacher) -------------------------------- */}
      {isTeacher && (
        <div className="glass-panel p-5">
          <h2 className="text-sm font-semibold text-primary mb-3">Assigned Courses</h2>
          {profile?.teacherCourses && profile.teacherCourses.length > 0 ? (
            <div className="space-y-2">
              {profile.teacherCourses.map((c) => (
                <Link key={c.id} href="/teacher/courses">
                  <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all"
                    style={{ border: "1px solid var(--border-default)" }}>
                    <BookOpen className="h-4 w-4 flex-shrink-0" style={{ color: "var(--teal)" }} />
                    <span className="flex-1 text-sm font-medium text-primary truncate">{c.title}</span>
                    <span className="text-xs text-muted">{c._count.materials} materials</span>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                      style={statusStyle(c.isPublished ? "ACTIVE" : "PENDING")}>
                      {c.isPublished ? "Published" : "Draft"}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">No courses assigned yet.</p>
          )}
        </div>
      )}
    </div>
  );
}
