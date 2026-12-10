import { BackupRejected, RestoreMismatch, createBackup, restoreBackup } from '../../lib/backup';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

// Keep the admin access check for clients using the former download method.
export async function GET(request: Request) {
  return runRoute(async () => {
    const { actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    return new Response('Use POST to create a backup.', { status: 405, headers: { Allow: 'POST' } });
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    // Refuse non-admins before reading a possibly large upload.
    requireRole(actor, ['admin']);
    const body = await readJson<{ action?: string; backup?: unknown }>(request, 50_000_000);
    if (body?.action === 'create') {
      // requireActor checks the origin when present. Backup creation also requires it.
      if (!request.headers.get('origin')) return jsonError('Invalid request origin', 403);
      const backup = await createBackup(db, actor);
      return new Response(JSON.stringify(backup), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="tempo-backup-${backup.createdAt.slice(0, 10)}.json"` } });
    }
    try {
      return jsonOk(await restoreBackup(db, actor, body?.backup), 201);
    } catch (error) {
      if (error instanceof BackupRejected) return Response.json({ error: error.message, sha256: error.checks }, { status: 400 });
      if (error instanceof RestoreMismatch) return Response.json({ error: error.message, report: error.report }, { status: 409 });
      throw error;
    }
  });
}
