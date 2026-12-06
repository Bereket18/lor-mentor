import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';

/**
 * Escape a value before interpolating it into an HTML email.
 *
 * Support bodies are student-authored, so without this a message containing
 * markup would be rendered by the recipient's mail client.
 */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/**
 * Collapse CR/LF out of a value used in a subject line. Header injection needs
 * a newline, and a stray one in a student's subject would otherwise split the
 * header block.
 */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly config: ConfigService) {}

  /**
   * The sign-up verification email.
   *
   * Carries a six-digit code rather than a link. A code typed into the app
   * never travels as a URL query parameter, which is where the old link put the
   * secret — into browser history, referrer headers and every access log that
   * records full request URLs.
   *
   * The code is the largest thing on the page and is set in a monospace face
   * with wide letter spacing so it reads easily off a phone and copies cleanly.
   * The copy says "code" throughout; the internal name for this value never
   * reaches the user.
   */
  async sendEmailVerification(
    to: string,
    code: string,
    expiresInMinutes: number,
  ): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';

    await this.sendMail({
      to,
      subject: `Your ${appName} verification code`,
      text:
        `Welcome to ${appName}.\n\n` +
        `Your email verification code is:\n\n    ${code}\n\n` +
        `Enter it in the app to verify your email address and finish creating your account.\n\n` +
        `The code expires in ${expiresInMinutes} minutes. Never share it with anyone — ${appName} staff will never ask you for it. If you did not create this account, you can ignore this email.\n\n` +
        `${college}`,
      html: `
        <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
          <h2 style="margin:0 0 12px">Verify your ${appName} account</h2>
          <p style="margin:0 0 20px">Welcome. Enter this code in the app to verify your email address and finish creating your account.</p>
          <div style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:bold;letter-spacing:8px;color:#0f172a;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:10px;padding:18px 24px;text-align:center;margin:0 0 20px">${code}</div>
          <p style="margin:0 0 8px">The code expires in ${expiresInMinutes} minutes.</p>
          <p style="margin:0 0 20px;font-size:13px;color:#64748b">Never share this code with anyone — ${appName} staff will never ask you for it. If you did not create this account, you can ignore this email.</p>
          <p style="margin:0;font-size:13px;color:#64748b">${college}</p>
        </div>
      `,
    });
  }

  /**
   * The passwordless sign-in email: one six-digit code and one link, both for
   * the same challenge.
   *
   * The link carries its secret in a URL fragment, so it never reaches the
   * server's access log or a referrer header. The copy is deliberately plain
   * about what opening the link does, because a mail scanner or a forwarded
   * message must not be able to turn "opened" into "signed in".
   *
   * Sent for both existing accounts (purpose LOGIN) and new addresses (purpose
   * SIGNUP) with identical content, so the message itself cannot be used to
   * discover whether an account exists.
   */
  async sendAuthSignIn(input: {
    to: string;
    code: string;
    confirmationLink: string;
    expiresInMinutes: number;
  }): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';
    const code = input.code;
    const link = escapeHtml(input.confirmationLink);

    await this.sendMail({
      to: input.to,
      subject: `Your ${appName} sign-in link and code`,
      text:
        `Sign in to ${appName}\n\n` +
        `Your six-digit code is:\n\n    ${code}\n\n` +
        `Enter this code on the device where you started, or open this link:\n${input.confirmationLink}\n\n` +
        `The link opens a confirmation page. Choose "Continue here" to sign in on that device, or enter this code on your original device. Opening the link alone does not sign you in.\n\n` +
        `Both expire in ${input.expiresInMinutes} minutes and can be used once. A newer email replaces them.\n` +
        `Never share this email, link or code. ${appName} staff will never ask for them.\n` +
        `If you did not request this, ignore this email; no sign-in has occurred.\n\n` +
        `${college}`,
      html: `
        <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
          <h2 style="margin:0 0 12px">Sign in to ${escapeHtml(appName)}</h2>
          <p style="margin:0 0 12px">Your six-digit code is:</p>
          <div style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:bold;letter-spacing:8px;color:#0f172a;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:10px;padding:18px 24px;text-align:center;margin:0 0 20px">${code}</div>
          <p style="margin:0 0 12px">Enter this code on the device where you started, or open the confirmation page.</p>
          <p style="margin:0 0 16px">
            <a href="${link}" style="display:inline-block;background:#0b5f58;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px">Open sign-in confirmation</a>
          </p>
          <p style="margin:0 0 12px">Choose &ldquo;Continue here&rdquo; to sign in on this device, or enter this code on your original device. Opening the link alone does not sign you in.</p>
          <p style="margin:0 0 12px">Both expire in ${input.expiresInMinutes} minutes and can be used once. A newer email replaces them.</p>
          <p style="margin:0;font-size:13px;color:#64748b">Never share this email, link or code. ${escapeHtml(appName)} staff will never ask for them. If you did not request this, ignore this email; no sign-in has occurred.</p>
          <p style="margin:8px 0 0;font-size:13px;color:#64748b">${escapeHtml(college)}</p>
        </div>
      `,
    });
  }

  async sendLegacyPasswordRecoveryNotice(to: string): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';

    await this.sendMail({
      to,
      subject: `Secure your ${appName} account`,
      text:
        `We signed you in to ${appName}.\n\n` +
        `Your old password was disabled because it had not been verified. Set a new one in Profile before using password sign-in again.\n\n` +
        `If you did not request this sign-in, contact the college support team.\n\n` +
        `${college}`,
      html: `
        <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
          <h2 style="margin:0 0 12px">Secure your ${escapeHtml(appName)} account</h2>
          <p>We signed you in. Your old password was disabled because it had not been verified.</p>
          <p>Set a new password in Profile before using password sign-in again.</p>
          <p style="font-size:13px;color:#64748b">If you did not request this sign-in, contact the college support team.</p>
          <p style="font-size:13px;color:#64748b">${escapeHtml(college)}</p>
        </div>
      `,
    });
  }

  async sendPasswordReset(to: string, resetUrl: string): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';

    await this.sendMail({
      to,
      subject: `${appName} password reset`,
      text:
        `A password reset was requested for your ${appName} account.\n\n` +
        `Open this link to choose a new password:\n${resetUrl}\n\n` +
        `This link expires in 1 hour. If you did not request this, you can ignore this email.\n\n` +
        `${college}`,
      html: `
        <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a">
          <h2 style="margin:0 0 12px">${appName} password reset</h2>
          <p>A password reset was requested for your account.</p>
          <p>
            <a href="${resetUrl}" style="display:inline-block;background:#147878;color:white;text-decoration:none;padding:10px 16px;border-radius:8px">
              Reset password
            </a>
          </p>
          <p style="font-size:13px;color:#64748b">This link expires in 1 hour. If you did not request this, you can ignore this email.</p>
          <p style="font-size:13px;color:#64748b">${college}</p>
        </div>
      `,
    });
  }

  /**
   * Invitation for a staff account created by an administrator.
   *
   * The account is created without a usable password; this link is the only
   * way in, it expires in 48 hours, and it is invalidated the first time it is
   * used (the reset-token claim nulls it). The message never contains a
   * password because no password exists yet.
   */
  async sendStaffInvitation(
    to: string,
    fullName: string,
    setupUrl: string,
    role: string,
  ): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';
    const roleLabel = role.toLowerCase();

    await this.sendMail({
      to,
      subject: `Your ${appName} account is ready — set your password`,
      text:
        `Hello ${fullName},\n\n` +
        `An administrator created a ${roleLabel} account for you at ${appName}.\n\n` +
        `Open this link to choose your password:\n${setupUrl}\n\n` +
        `This link expires in 48 hours and can be used once. If you were not expecting this, contact the college administrator.\n\n` +
        `${college}`,
      html: `
        <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a">
          <h2 style="margin:0 0 12px">Your ${appName} account is ready</h2>
          <p>Hello ${fullName},</p>
          <p>An administrator created a ${roleLabel} account for you. Choose a password to activate it.</p>
          <p>
            <a href="${setupUrl}" style="display:inline-block;background:#147878;color:white;text-decoration:none;padding:10px 16px;border-radius:8px">
              Set your password
            </a>
          </p>
          <p style="font-size:13px;color:#64748b">This link expires in 48 hours and can be used once. If you were not expecting this, contact the college administrator.</p>
          <p style="font-size:13px;color:#64748b">${college}</p>
        </div>
      `,
    });
  }

  /**
   * A subscription is about to end. Sent by the daily reminder job, once for
   * each of the 7-day and 1-day moments; the job's reminder log is the dedupe
   * mechanism, so this method itself does not guard against repeats.
   */
  async sendSubscriptionExpiring(input: {
    to: string;
    fullName: string;
    planName: string;
    endDate: Date;
    daysLeft: number;
  }): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';
    const name = oneLine(input.fullName);
    const plan = oneLine(input.planName);
    const end = input.endDate.toLocaleDateString('en-GB', {
      timeZone: 'Africa/Addis_Ababa',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    const when =
      input.daysLeft === 1 ? 'tomorrow' : `in ${input.daysLeft} days`;
    const subject = `Your ${appName} subscription ends ${when}`;

    await this.sendMail({
      to: input.to,
      subject,
      text:
        `Hello ${input.fullName},\n\n` +
        `Your ${plan} subscription at ${appName} ends ${when} (${end}).\n\n` +
        `You can renew from the pricing page while your current plan is still active; the new period continues from the existing end date, so you do not lose any days.\n\n` +
        `${college}`,
      html: `
        <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
          <h2 style="margin:0 0 12px">Your subscription ends ${escapeHtml(when)}</h2>
          <p>Hello ${escapeHtml(name)},</p>
          <p>Your <strong>${escapeHtml(plan)}</strong> subscription at ${escapeHtml(appName)} ends ${escapeHtml(when)} (${escapeHtml(end)}).</p>
          <p>You can renew from the pricing page while the current plan is still active. The new period continues from the existing end date, so you do not lose any days.</p>
          <p style="font-size:13px;color:#64748b">${escapeHtml(college)}</p>
        </div>
      `,
    });
  }

  /** A subscription has just lapsed and the expiry sweep moved it to EXPIRED. */
  async sendSubscriptionExpired(input: {
    to: string;
    fullName: string;
    planName: string;
    endDate: Date;
  }): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';
    const name = oneLine(input.fullName);
    const plan = oneLine(input.planName);
    const end = input.endDate.toLocaleDateString('en-GB', {
      timeZone: 'Africa/Addis_Ababa',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    await this.sendMail({
      to: input.to,
      subject: `Your ${appName} subscription has ended`,
      text:
        `Hello ${input.fullName},\n\n` +
        `Your ${plan} subscription at ${appName} ended on ${end}.\n\n` +
        `Course materials are locked until you renew. Renewing from the pricing page starts a new period from today.\n\n` +
        `${college}`,
      html: `
        <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
          <h2 style="margin:0 0 12px">Your subscription has ended</h2>
          <p>Hello ${escapeHtml(name)},</p>
          <p>Your <strong>${escapeHtml(plan)}</strong> subscription at ${escapeHtml(appName)} ended on ${escapeHtml(end)}.</p>
          <p>Course materials are locked until you renew. Renewing from the pricing page starts a new period from today.</p>
          <p style="font-size:13px;color:#64748b">${escapeHtml(college)}</p>
        </div>
      `,
    });
  }

  /**
   * Notification to the college's support mailbox that a student opened a
   * ticket, or wrote back on one the college had already answered.
   *
   * Deliberately minimal: the email carries ONLY the ticket number, category
   * and subject - never the message body, the student's name or their email
   * address. A support mailbox is often a shared inbox and is the easiest copy
   * of student data to leak; the agent opens the app (authenticated and
   * audited) to read the conversation.
   *
   * The mailbox is SUPPORT_EMAIL when set and SMTP_FROM's address otherwise,
   * so a deployment that never configured a dedicated inbox still works.
   */
  async sendSupportTicketCreated(input: {
    subject: string;
    category: string;
    ticketId: string;
    ticketNumber?: string;
  }): Promise<void> {
    const to = this.supportAddress();
    if (!to) {
      this.logger.warn(
        'No SUPPORT_EMAIL or SMTP_FROM configured; skipping support ticket email',
      );
      return;
    }

    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';
    const subject = oneLine(`[Support] ${input.subject}`);
    const category = oneLine(input.category);
    const ticketLabel = oneLine(input.ticketNumber ?? input.ticketId);
    const inboxUrl = this.webUrl(`/admin/support/${input.ticketId}`);

    const lines = [
      `New support ticket at ${appName}`,
      '',
      `Ticket: ${ticketLabel}`,
      `Category: ${category}`,
      `Subject: ${oneLine(input.subject)}`,
      '',
      ...(inboxUrl ? [`Open the ticket: ${inboxUrl}`, ''] : []),
      `${college}`,
    ];

    await this.sendMail({
      to,
      subject,
      text: lines.join('\n'),
      html: `
        <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a;max-width:600px">
          <h2 style="margin:0 0 12px">New support ticket</h2>
          <p style="margin:0 0 12px">
            <strong>${escapeHtml(ticketLabel)}</strong><br>
            Category: ${escapeHtml(category)}<br>
            Subject: ${escapeHtml(oneLine(input.subject))}
          </p>
          ${
            inboxUrl
              ? `<p style="margin:0 0 16px"><a href="${escapeHtml(
                  inboxUrl,
                )}" style="display:inline-block;background:#147878;color:white;text-decoration:none;padding:10px 16px;border-radius:8px">Open the ticket</a></p>`
              : ''
          }
          <p style="margin:0;font-size:12px;color:#64748b">The conversation and any images are in the admin inbox. · ${escapeHtml(
            college,
          )}</p>
        </div>
      `,
    });
  }

  /**
   * Email to the student when a staff member answers their ticket.
   *
   * Only the new reply is included, never the rest of the thread: the message
   * may be forwarded, and earlier messages can contain payment details.
   * Attachments are never emailed - they stay behind the authorised endpoint.
   */
  async sendSupportReply(input: {
    to: string;
    fullName: string;
    subject: string;
    body: string;
    ticketId: string;
    ticketNumber?: string;
  }): Promise<void> {
    const appName = this.config.get<string>('APP_NAME') ?? 'Lor Mentor';
    const college =
      this.config.get<string>('COLLEGE_NAME') ?? 'Lorcan Medical College';
    const name = oneLine(input.fullName);
    const ticketSubject = oneLine(input.subject);
    const threadUrl = this.webUrl(`/support/tickets/${input.ticketId}`);

    const lines = [
      `Hello ${name},`,
      '',
      `The college replied to your support ticket "${ticketSubject}".`,
      '',
      input.body,
      '',
      ...(threadUrl ? [`Answer in the app: ${threadUrl}`, ''] : []),
      `If this is solved, you can mark the ticket as resolved from the Support page.`,
      '',
      `${college}`,
    ];

    await this.sendMail({
      to: input.to,
      subject: oneLine(`${appName} support reply: ${ticketSubject}`),
      text: lines.join('\n'),
      html: `
        <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a;max-width:560px">
          <h2 style="margin:0 0 12px">Support replied to your ticket</h2>
          <p style="margin:0 0 12px">Hello ${escapeHtml(name)},</p>
          <p style="margin:0 0 12px">The college replied to <strong>${escapeHtml(
            ticketSubject,
          )}</strong>.</p>
          <div style="white-space:pre-wrap;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;margin:0 0 16px">${escapeHtml(
            input.body,
          )}</div>
          ${
            threadUrl
              ? `<p style="margin:0 0 16px"><a href="${escapeHtml(
                  threadUrl,
                )}" style="display:inline-block;background:#147878;color:white;text-decoration:none;padding:10px 16px;border-radius:8px">Open the ticket</a></p>`
              : ''
          }
          <p style="margin:0 0 12px;font-size:13px;color:#64748b">If this is solved, you can mark the ticket as resolved from the Support page.</p>
          <p style="margin:0;font-size:13px;color:#64748b">${escapeHtml(
            college,
          )}</p>
        </div>
      `,
    });
  }

  /**
   * The mailbox new tickets are sent to. SUPPORT_EMAIL wins; SMTP_FROM is the
   * fallback so a single-mailbox deployment needs no extra setting.
   */
  private supportAddress(): string | undefined {
    const configured = this.config.get<string>('SUPPORT_EMAIL')?.trim();
    if (configured) return configured;

    const from = this.config.get<string>('SMTP_FROM')?.trim();
    if (!from) return undefined;
    return from.match(/<([^>]+)>/)?.[1]?.trim() ?? from;
  }

  /** Absolute web link for an email, or null when no public URL is set. */
  private webUrl(path: string): string | null {
    const base = this.config.get<string>('WEB_PUBLIC_URL')?.trim();
    if (!base) return null;
    try {
      return new URL(path, base).toString();
    } catch {
      return null;
    }
  }

  private async sendMail(message: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<void> {
    const host = this.config.get<string>('SMTP_HOST');
    const port = Number(this.config.get<string>('SMTP_PORT') ?? 587);
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASS');
    const from =
      this.config.get<string>('SMTP_FROM') ??
      (user ? `Lor Mentor <${user}>` : undefined);

    if (!host || !user || !pass || !from) {
      this.logger.error('SMTP configuration is incomplete');
      throw new ServiceUnavailableException(
        'Email service is not configured right now',
      );
    }

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });

    await transporter.sendMail({
      from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}
