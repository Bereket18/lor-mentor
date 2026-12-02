import type { Metadata } from "next";
import { LegalSection, LegalShell } from "@/components/legal/legal-shell";

/**
 * Public privacy notice (draft).
 *
 * Written for Lorcan Medical College to review and replace. It exists now
 * because the sign-in screen has to link to something once Google sign-in is
 * switched on: collecting a name and email address through Google without a
 * stated purpose and retention rule would be worse than a visible draft.
 *
 * Until the college approves the wording, the page is `noindex` (metadata
 * below plus the X-Robots-Tag header in next.config.ts) and the draft banner
 * in LegalShell is visible. Removing either is part of publishing final text.
 */
export const metadata: Metadata = {
  title: "Privacy notice | Lor Mentor",
  description:
    "How Lor Mentor and Lorcan Medical College handle personal data, including data received from signing in with Google.",
  robots: { index: false, follow: false },
};

export default function PrivacyPage() {
  return (
    <LegalShell
      eyebrow="Privacy"
      title="Privacy notice"
      intro="What personal data the college's Lor Mentor platform collects, why, and the choices you have. This is a draft for the college to review."
      updated="November 2026"
    >
      <LegalSection id="privacy-who" title="Who is responsible">
        <p>
          Lor Mentor is operated for Lorcan Medical College. The college decides
          what data is collected and why; it is the data controller for the
          purposes described here. Questions about this notice can be raised
          with the college&apos;s support team from the help centre once you are
          signed in.
        </p>
      </LegalSection>

      <LegalSection id="privacy-collect" title="What we collect">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong className="text-primary">Account details.</strong> Your
            name, email address, role and, where you sign in with a password,
            a password stored only as a salted hash.
          </li>
          <li>
            <strong className="text-primary">Sign-in with Google.</strong> If
            you choose to continue with Google, Google tells us your verified
            email address, your name and a stable account identifier. We do not
            receive your Google password and we request no access to your Gmail,
            Drive or contacts.
          </li>
          <li>
            <strong className="text-primary">Study activity.</strong> The
            courses you open, quiz and flashcard results, and progress, so the
            platform can show your progress and the college can support
            teaching.
          </li>
          <li>
            <strong className="text-primary">Support and payments.</strong> The
            contents of tickets you raise, and the records a payment provider
            returns for a subscription. Card numbers are handled by the payment
            provider; the college does not store them.
          </li>
          <li>
            <strong className="text-primary">Technical data.</strong> Sign-in
            times and security events (for example, a failed sign-in attempt),
            kept so abusive access can be detected.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="privacy-why" title="Why we use it">
        <p>
          To give you an account and let you sign in, to deliver and mark
          course material, to keep the service secure, to provide support when
          you ask for it, and to meet the college&apos;s own record-keeping
          obligations. Sign-in data is not sold and is not used for advertising.
        </p>
      </LegalSection>

      <LegalSection id="privacy-retention" title="How long we keep it">
        <p>
          Account and study records are kept while you are a student and for the
          period the college&apos;s records policy requires afterwards. Security
          logs are kept for a shorter fixed period. Draft retention periods are
          to be confirmed by the college.
        </p>
      </LegalSection>

      <LegalSection id="privacy-sharing" title="Who we share it with">
        <p>
          Google (for sign-in), the mail and payment providers the college uses,
          and error-monitoring used to keep the service working. Credentials
          and one-time codes are stripped before any diagnostic data leaves the
          service. We share personal data with these providers only as far as
          each service needs it.
        </p>
      </LegalSection>

      <LegalSection id="privacy-rights" title="Your choices and rights">
        <p>
          You can link or unlink Google from your profile, and you can ask the
          college to see, correct or delete your data. Where a request concerns
          records the college must keep by law, the college will explain what it
          can and cannot remove.
        </p>
      </LegalSection>
    </LegalShell>
  );
}
