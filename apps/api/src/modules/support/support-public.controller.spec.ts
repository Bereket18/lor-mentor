import type { ConfigService } from '@nestjs/config';
import { SupportPublicController } from './support-public.controller';

function controller(env: Record<string, string | undefined>) {
  return new SupportPublicController({
    get: (name: string) => env[name],
  } as unknown as ConfigService);
}

describe('SupportPublicController', () => {
  it('returns the configured support mailbox and the draft banner on by default', () => {
    const result = controller({
      SUPPORT_EMAIL: 'support@lormentor.com',
    }).info();

    expect(result).toEqual({
      supportEmail: 'support@lormentor.com',
      supportPhone: null,
      supportHours: null,
      draftBanner: true,
    });
  });

  it('reports a null mailbox so the page can show its fallback message', () => {
    expect(controller({}).info().supportEmail).toBeNull();
    expect(controller({ SUPPORT_EMAIL: '   ' }).info().supportEmail).toBeNull();
  });

  it('trims a mailbox that is present', () => {
    expect(
      controller({ SUPPORT_EMAIL: '  help@example.com  ' }).info().supportEmail,
    ).toBe('help@example.com');
  });

  it('returns the optional phone and office hours, or null when unset', () => {
    const withContact = controller({
      SUPPORT_PHONE: ' +251913398780 ',
      SUPPORT_HOURS: ' Mon-Fri 08:00-17:00 EAT ',
    }).info();
    expect(withContact.supportPhone).toBe('+251913398780');
    expect(withContact.supportHours).toBe('Mon-Fri 08:00-17:00 EAT');
    expect(controller({}).info().supportPhone).toBeNull();
    expect(controller({ SUPPORT_PHONE: '  ' }).info().supportPhone).toBeNull();
  });

  it('hides the draft banner only when it is explicitly "false"', () => {
    expect(
      controller({ SUPPORT_FAQ_DRAFT_BANNER: 'false' }).info().draftBanner,
    ).toBe(false);
    expect(
      controller({ SUPPORT_FAQ_DRAFT_BANNER: 'true' }).info().draftBanner,
    ).toBe(true);
    expect(controller({}).info().draftBanner).toBe(true);
  });

  it('never exposes anything beyond the two public fields', () => {
    const result = controller({
      SUPPORT_EMAIL: 'support@lormentor.com',
      SUPPORT_FAQ_DRAFT_BANNER: 'true',
    }).info();

    expect(Object.keys(result).sort()).toEqual([
      'draftBanner',
      'supportEmail',
      'supportHours',
      'supportPhone',
    ]);
  });
});
