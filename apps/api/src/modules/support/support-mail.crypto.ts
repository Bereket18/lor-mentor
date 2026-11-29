import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SupportMailPayload } from './support-mail.constants';
import {
  deriveTransientKey,
  openString,
  sealString,
} from '../auth/auth-envelope';

/**
 * AAD label for support mail. It separates mail ciphertext from sign-in mail
 * and every other envelope sealed under the same key, so a payload sealed for
 * one purpose can never decrypt as another.
 */
const AAD = Buffer.from('lor-mentor-support-mail:v1', 'utf8');

/**
 * Authenticated encryption for queued support mail payloads.
 *
 * The queue is allowed to hold ciphertext only: an operator with Redis access
 * must not be able to read a student's address or the reply body. The key is
 * derived from the shared transient-encryption secret; it is never logged, and
 * a missing or short secret fails closed.
 */
@Injectable()
export class SupportMailCryptoService {
  private readonly key: Buffer | null;

  constructor(config: ConfigService) {
    this.key = deriveTransientKey(
      config.get<string>('AUTH_TRANSIENT_ENCRYPTION_KEY'),
    );
  }

  encrypt(payload: SupportMailPayload): string {
    if (!this.key) {
      throw new ServiceUnavailableException(
        'Support mail is not available right now',
      );
    }
    return sealString(this.key, AAD, JSON.stringify(payload));
  }

  decrypt(value: string): SupportMailPayload {
    if (!this.key) {
      throw new ServiceUnavailableException(
        'Support mail is not available right now',
      );
    }

    let plaintext: string;
    try {
      plaintext = openString(this.key, AAD, value);
    } catch {
      throw new Error('Invalid encrypted support-mail payload');
    }

    let parsed: Partial<Record<string, unknown>>;
    try {
      parsed = JSON.parse(plaintext) as Partial<Record<string, unknown>>;
    } catch {
      throw new Error('Invalid encrypted support-mail payload');
    }

    if (parsed.kind === 'TICKET_CREATED') {
      if (
        typeof parsed.subject !== 'string' ||
        typeof parsed.category !== 'string' ||
        typeof parsed.ticketId !== 'string' ||
        typeof parsed.ticketNumber !== 'string'
      ) {
        throw new Error('Invalid decrypted support-mail payload');
      }
      return {
        kind: 'TICKET_CREATED',
        subject: parsed.subject,
        category: parsed.category,
        ticketId: parsed.ticketId,
        ticketNumber: parsed.ticketNumber,
      };
    }

    if (parsed.kind === 'REPLY') {
      if (
        typeof parsed.to !== 'string' ||
        typeof parsed.fullName !== 'string' ||
        typeof parsed.subject !== 'string' ||
        typeof parsed.body !== 'string' ||
        typeof parsed.ticketId !== 'string' ||
        typeof parsed.ticketNumber !== 'string'
      ) {
        throw new Error('Invalid decrypted support-mail payload');
      }
      return {
        kind: 'REPLY',
        to: parsed.to,
        fullName: parsed.fullName,
        subject: parsed.subject,
        body: parsed.body,
        ticketId: parsed.ticketId,
        ticketNumber: parsed.ticketNumber,
      };
    }

    throw new Error('Invalid decrypted support-mail payload');
  }
}
