import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { deriveTransientKey, sealString } from '../auth/auth-envelope';
import type { SupportMailPayload } from './support-mail.constants';
import { SupportMailCryptoService } from './support-mail.crypto';

const KEY_A = 'a'.repeat(48);
const KEY_B = 'b'.repeat(48);
const SUPPORT_AAD = Buffer.from('lor-mentor-support-mail:v1', 'utf8');
const AUTH_AAD = Buffer.from('lor-mentor-auth-mail:v1', 'utf8');

function service(key: string | undefined): SupportMailCryptoService {
  return new SupportMailCryptoService({
    get: (name: string) =>
      name === 'AUTH_TRANSIENT_ENCRYPTION_KEY' ? key : undefined,
  } as unknown as ConfigService);
}

const created: SupportMailPayload = {
  kind: 'TICKET_CREATED',
  subject: 'Payment not showing',
  category: 'PAYMENT',
  ticketId: 'ticket-1',
  ticketNumber: 'T-000001',
};

const reply: SupportMailPayload = {
  kind: 'REPLY',
  to: 'student@example.com',
  fullName: 'Student One',
  subject: 'Payment not showing',
  body: 'We found your payment; it is approved now.',
  ticketId: 'ticket-1',
  ticketNumber: 'T-000001',
};

describe('SupportMailCryptoService', () => {
  it('round-trips both payload kinds without exposing plaintext', () => {
    const crypto = service(KEY_A);

    const sealedReply = crypto.encrypt(reply);
    expect(sealedReply).not.toContain(reply.to);
    expect(sealedReply).not.toContain(reply.body);
    expect(crypto.decrypt(sealedReply)).toEqual(reply);

    const sealedCreated = crypto.encrypt(created);
    expect(sealedCreated).not.toContain(created.subject);
    expect(crypto.decrypt(sealedCreated)).toEqual(created);
  });

  it('uses a fresh IV so the same payload encrypts differently', () => {
    const crypto = service(KEY_A);

    expect(crypto.encrypt(reply)).not.toBe(crypto.encrypt(reply));
  });

  it('rejects a payload encrypted with another key', () => {
    const encrypted = service(KEY_A).encrypt(reply);

    expect(() => service(KEY_B).decrypt(encrypted)).toThrow();
  });

  it('rejects a payload sealed for sign-in mail (different AAD)', () => {
    const key = deriveTransientKey(KEY_A) as Buffer;
    const sealedForAuthMail = sealString(key, AUTH_AAD, JSON.stringify(reply));

    expect(() => service(KEY_A).decrypt(sealedForAuthMail)).toThrow(
      /Invalid encrypted support-mail/,
    );
  });

  it('rejects an unknown payload kind', () => {
    const key = deriveTransientKey(KEY_A) as Buffer;
    const sealed = sealString(key, SUPPORT_AAD, JSON.stringify({ kind: 'X' }));

    expect(() => service(KEY_A).decrypt(sealed)).toThrow(
      /Invalid decrypted support-mail/,
    );
  });

  it('rejects a tampered envelope', () => {
    const crypto = service(KEY_A);
    const envelope = JSON.parse(crypto.encrypt(reply)) as { data: string };
    const flipped = envelope.data.startsWith('A') ? 'B' : 'A';

    expect(() =>
      crypto.decrypt(
        JSON.stringify({ ...envelope, data: flipped + envelope.data.slice(1) }),
      ),
    ).toThrow();
  });

  it.each([undefined, '', 'too-short'])(
    'fails closed when the key is missing or short (%s)',
    (key) => {
      const crypto = service(key);

      expect(() => crypto.encrypt(reply)).toThrow(ServiceUnavailableException);
      expect(() => crypto.decrypt('{}')).toThrow(ServiceUnavailableException);
    },
  );
});
