import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

// Resolve the app's bundler-style imports (extensionless relative paths, next/server) when tests run real source in Node.
// scripts/run-tests.mjs loads this with --import so it is active before any test module is linked.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier.startsWith('.') && context.parentURL?.includes('/app/')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (existsSync(url)) return nextResolve(url.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
