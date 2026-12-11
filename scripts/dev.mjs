// Dev runner: Vite dev server for the renderer + esbuild for main/preload + Electron.
// Extra args are passed to Electron, e.g. `npm run dev -- --profile=b` for a second test instance.
import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import { build } from 'esbuild';
import electronPath from 'electron';

const server = await createServer({ server: { port: 5173, strictPort: false } });
await server.listen();
const url = server.resolvedUrls.local[0];

await build({
  entryPoints: { main: 'electron/main.ts', preload: 'electron/preload.ts' },
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: true,
  external: ['electron', 'sql.js', 'bonjour-service', 'ws', 'bufferutil', 'utf-8-validate'],
  outdir: 'dist-electron', outExtension: { '.js': '.cjs' },
});

const child = spawn(electronPath, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, SVW_DEV_URL: url.replace(/\/$/, '') } });
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
