// Bundles the Node side (Electron main, preload, web-mode server) with esbuild.
import { build } from 'esbuild';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: false,
  logLevel: 'info',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  external: ['electron', 'bufferutil', 'utf-8-validate'],
};

await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' }),
  build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' }),
  build({ ...common, entryPoints: ['src/server/standalone.ts'], outfile: 'dist/server.cjs' }),
  build({ ...common, entryPoints: ['test/core-entry.ts'], outfile: 'dist/test-core.cjs' }),
]);
