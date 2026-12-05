import type { PrismaClient } from '@prisma/client';
import {
  ATTACHMENT_PURGE_SELECT,
  attachmentPurgeWhere,
  removeAttachmentFiles,
} from './support-attachments.storage';
import { ATTACHMENT_RETENTION_DAYS } from './support.constants';

/**
 * Advisory-lock key for the scheduled support-attachment purge. A distinct
 * constant from the auth sweep, so the two can run on the same tick without
 * blocking each other.
 */
export const SUPPORT_RETENTION_LOCK_KEY = '7420150018';

/** Bound for the select+delete transaction; file removal happens after commit. */
export const SUPPORT_RETENTION_TX_TIMEOUT_MS = 30_000;

export interface SupportRetentionResult {
  /** Distinct closed tickets that still had attachment rows. */
  tickets: number;
  /** Attachment rows deleted (or selected, for a dry run). */
  attachments: number;
  /** Files actually removed after the commit. */
  files: number;
  durationMs: number;
}

/**
 * Retention purge for the hourly sweep.
 *
 * The transaction takes a transaction-scoped advisory lock and deletes the
 * rows; files are removed after the commit, so a rollback can leave a row but
 * never a row pointing at a file that was already deleted. Returns `null` when
 * another instance holds the lock.
 *
 * The result carries counts only. Ticket numbers are never returned or logged
 * by the scheduled path; the operator script keeps them for its dry run.
 */
export async function purgeSupportAttachments(
  prisma: PrismaClient,
  directory: string,
  now: Date = new Date(),
): Promise<SupportRetentionResult | null> {
  const startedAt = Date.now();
  const cutoff = new Date(
    now.getTime() - ATTACHMENT_RETENTION_DAYS * 86_400_000,
  );

  const pending = await prisma.$transaction(
    async (tx) => {
      const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
        SELECT acquired
        FROM (SELECT pg_try_advisory_xact_lock(${SUPPORT_RETENTION_LOCK_KEY}::bigint) AS acquired) AS lock
      `;
      if (!lock?.acquired) return null;

      const rows = await tx.supportAttachment.findMany({
        where: attachmentPurgeWhere(cutoff),
        select: ATTACHMENT_PURGE_SELECT,
      });
      if (rows.length === 0) {
        return { tickets: 0, attachments: 0, storedNames: [] as string[] };
      }

      await tx.supportAttachment.deleteMany({
        where: { id: { in: rows.map((row) => row.id) } },
      });

      return {
        tickets: new Set(rows.map((row) => row.message.ticket.id)).size,
        attachments: rows.length,
        storedNames: rows.map((row) => row.storedName),
      };
    },
    { timeout: SUPPORT_RETENTION_TX_TIMEOUT_MS },
  );

  if (!pending) return null;

  const files = pending.storedNames.length
    ? await removeAttachmentFiles(directory, pending.storedNames)
    : 0;

  return {
    tickets: pending.tickets,
    attachments: pending.attachments,
    files,
    durationMs: Date.now() - startedAt,
  };
}
