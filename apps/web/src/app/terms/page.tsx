import type { Metadata } from "next";
import { LegalSection, LegalShell } from "@/components/legal/legal-shell";

/**
 * Public terms of use (draft).
 *
 * A starting point for the college to review, edited down to what a student
 * actually needs to know before signing in. It is linked from the sign-in
 * screen's consent sentence.
 *
 * Until the college approves the wording, the page is `noindex` (metadata
 * below plus the X-Robots-Tag header in next.config.ts) and the draft banner
 * in LegalShell is visible. Removing either is part of publishing final text.
 */
export const metadata: Metadata = {
  title: "Terms of use | Lor Mentor",
  description:
    "The terms for using Lor Mentor, the learning platform for Lorcan Medical College students.",
  robots: { index: false, follow: false },
};

export default function TermsPage() {
  return (
    <LegalShell
      eyebrow="Terms"
      title="Terms of use"
      intro="The rules for using Lor Mentor. This is a draft for the college to review and replace."
      updated="November 2026"
    >
      <LegalSection id="terms-account" title="Your account">
        <p>
          Use your own account and keep your sign-in details private. You are
          responsible for activity under your account. Tell the college&apos;s
          support team straight away if you think someone else has access to it.
        </p>
      </LegalSection>

      <LegalSection id="terms-google" title="Signing in with Google">
        <p>
          If you continue with Google, you are also bound by Google&apos;s own terms.
          The college receives your verified email address and name to create or
          match your Lor Mentor account. You can unlink Google from your profile
          at any time; if it is your only sign-in method, you will first set a
          password so you are not locked out.
        </p>
      </LegalSection>

      <LegalSection id="terms-acceptable" title="Acceptable use">
        <ul className="list-disc space-y-1 pl-5">
          <li>Do not share course material outside the platform.</li>
          <li>
            Do not attempt to access another person&apos;s account or the platform&apos;s
            internals.
          </li>
          <li>
            Do not upload unlawful content, or content you do not have the right
            to share.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="terms-content" title="Course content and accuracy">
        <p>
          Course material is provided for study. It is not a substitute for
          clinical judgement or for the college&apos;s official teaching and
          assessment. Study aids and automated assistance can be wrong; check
          anything important against your course material and teaching staff.
        </p>
      </LegalSection>

      <LegalSection id="terms-availability" title="Availability and changes">
        <p>
          The platform may be unavailable during maintenance or an outage. The
          college may change these terms; material changes will be shown in the
          app.
        </p>
      </LegalSection>

      <LegalSection id="terms-contact" title="Getting help">
        <p>
          If something on the platform looks wrong, or you need help with your
          account, open a ticket from the support section of the app.
        </p>
      </LegalSection>
    </LegalShell>
  );
}
