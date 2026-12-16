import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

import { defineConfig } from './src/libs/next/config/define-config';

const isVercel = !!process.env.VERCEL_ENV;

const vercelConfig = {
  // Vercel serverless optimization: exclude musl binaries from all routes
  // Vercel uses Amazon Linux (glibc), not Alpine Linux (musl)
  // This saves ~16MB (sharp-musl) per serverless function
  outputFileTracingExcludes: {
    '*': [
      'node_modules/.pnpm/@img+sharp-libvips-*musl*',
      // Exclude SPA/desktop/mobile build artifacts from serverless functions
      'public/_spa/**',
      'dist/desktop/**',
      'dist/mobile/**',
      'apps/desktop/**',
      'packages/database/migrations/**',
    ],
  },
};
const nextConfig = defineConfig({
  ...(isVercel ? vercelConfig : {}),
});

// Local NAS policy also covers direct CLI and acceptance dev-next invocations.
export default function config(phase: string) {
  if (
    (phase === 'phase-development-server' || phase === 'phase-production-build') &&
    existsSync(`${homedir()}/.config/lobehub/no-next`)
  ) {
    throw new Error('[NAS] Next.js compilation disabled. Use a separate builder or CI.');
  }
  return nextConfig;
}
