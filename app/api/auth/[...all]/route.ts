import { assertSameOrigin, jsonError, jsonOk, readJson, routeDatabaseError, runRoute } from '../../../lib/api';
import { auth, changePassword, hasResetToken, requestPasswordReset, signOut, signUpWithInvitation } from '../../../lib/auth';
import { mailConfigured } from '../../../lib/email';
import { appOrigin } from '../../../lib/jobs';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return runRoute(async () => {
    const path = new URL(request.url).pathname;
    if (path === '/api/auth/get-session') return jsonOk(await auth.api.getSession({ headers: request.headers }));
    const token = path.match(/^\/api\/auth\/reset-password\/([A-Za-z0-9_-]{1,128})$/)?.[1];
    if (!token) return jsonError('Not found.', 404);
    const destination = new URL('/reset-password', appOrigin());
    if (await hasResetToken(token)) destination.searchParams.set('token', token);
    else destination.searchParams.set('error', 'INVALID_TOKEN');
    return new Response(null, { status: 302, headers: { location: destination.href, 'referrer-policy': 'no-referrer' } });
  });
}

export function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const path = new URL(request.url).pathname;
    if (path === '/api/auth/sign-out') return Response.json({ success: true }, { headers: await signOut(request.headers) });
    const body = await readJson<{ name?: unknown; email?: unknown; password?: unknown; token?: unknown; proof?: unknown; newPassword?: unknown }>(request, 4096);
    switch (path) {
      case '/api/auth/sign-up/email': {
        try {
          const result = await signUpWithInvitation(body, request.headers);
          return Response.json(result.response, { headers: result.headers });
        } catch (error) {
          if (routeDatabaseError(error)?.sqlState !== '55P03') throw error;
          return new Response('Invitation enrollment is in progress. Try again shortly.', {
            status: 503, headers: { 'Retry-After': '1' },
          });
        }
      }
      case '/api/auth/sign-in/email': {
        const result = await auth.api.signInEmail({ body, headers: request.headers });
        return Response.json(result.response, { headers: result.headers });
      }
      case '/api/auth/change-password': {
        const result = await changePassword({ password: body.password, newPassword: body.newPassword }, request.headers);
        return Response.json({ status: true }, { headers: result.headers });
      }
      case '/api/auth/request-password-reset':
        await requestPasswordReset(body.email);
        return jsonOk({ message: 'If the address exists, a reset link is on its way.', emailReady: mailConfigured() });
      case '/api/auth/reset-password':
        return jsonOk(await auth.api.resetPassword({ body }));
      default:
        return jsonError('Not found.', 404);
    }
  });
}

function methodNotAllowed() {
  return new Response(null, { status: 405, headers: { allow: 'GET, POST' } });
}

export const PATCH = methodNotAllowed;
export const PUT = methodNotAllowed;
export const DELETE = methodNotAllowed;
