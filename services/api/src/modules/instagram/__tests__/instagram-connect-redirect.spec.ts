/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access */
import { InstagramController } from '../instagram.controller';

/**
 * Regression test: the authenticated "connect Instagram to my salon" callback
 * must redirect to the real settings route (/dashboard/settings), not the
 * non-existent /settings/instagram which rendered a blank page.
 */
function makeController(handleCallback: jest.Mock) {
  const instagramService = { handleCallback } as any;
  const config = { get: () => 'https://app.vibereception.com' } as any;
  return new InstagramController(
    instagramService,
    {} as any, // conversationService (unused here)
    {} as any, // authService (unused on the connect path)
    {} as any, // prisma (unused here)
    config,
  );
}

function makeRes() {
  return { redirect: jest.fn(), cookie: jest.fn() } as any;
}

describe('InstagramController connect-account callback redirect', () => {
  it('redirects to /dashboard/settings?connected=instagram on success', async () => {
    const handleCallback = jest.fn().mockResolvedValue(undefined);
    const controller = makeController(handleCallback);
    const res = makeRes();
    // state = salonId triggers the connect-account branch (not the sign-in branch)
    await controller.handleCallback('the-code', 'salon-123', {} as any, res);
    expect(handleCallback).toHaveBeenCalledWith('the-code', 'salon-123');
    expect(res.redirect).toHaveBeenCalledWith(
      'https://app.vibereception.com/dashboard/settings?connected=instagram',
    );
  });

  it('redirects to /dashboard/settings?error=... on failure', async () => {
    const handleCallback = jest.fn().mockRejectedValue(new Error('boom'));
    const controller = makeController(handleCallback);
    const res = makeRes();
    await controller.handleCallback('the-code', 'salon-123', {} as any, res);
    expect(res.redirect).toHaveBeenCalledWith(
      'https://app.vibereception.com/dashboard/settings?error=instagram_oauth_failed',
    );
  });
});
