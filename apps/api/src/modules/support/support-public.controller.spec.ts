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

    expect(Object.keys(result).sort()).toEqual(['draftBanner', 'supportEmail']);
  });
});
