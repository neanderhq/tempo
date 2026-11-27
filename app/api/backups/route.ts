import { BackupRejected, RestoreMismatch, createBackup, restoreBackup } from '../../lib/backup';
import { jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

// Admin only. GET downloads a backup of the current company; POST { backup } restores it into a new company.
export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const backup = await createBackup(db, actor);
    return new Response(JSON.stringify(backup), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="tempo-backup-${backup.createdAt.slice(0, 10)}.json"` } });
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    // Refuse non-admins before reading a possibly large upload.
    requireRole(actor, ['admin']);
    const body = await readJson<{ backup?: unknown }>(request, 50_000_000);
    try {
      return jsonOk(await restoreBackup(db, actor, body?.backup), 201);
    } catch (error) {
      if (error instanceof BackupRejected) return Response.json({ error: error.message, sha256: error.checks }, { status: 400 });
      if (error instanceof RestoreMismatch) return Response.json({ error: error.message, report: error.report }, { status: 409 });
      throw error;
    }
  });
}
