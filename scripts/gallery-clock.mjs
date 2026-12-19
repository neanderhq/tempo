import { mock } from 'node:test';

export const galleryDate = '2026-12-09T12:00:00.000Z';

if (process.env.TEMPO_GALLERY_CLOCK === '1') {
  // Only the disposable app, seed and identity emulator use the fixed time.
  mock.timers.enable({ apis: ['Date'], now: new Date(galleryDate) });
}
