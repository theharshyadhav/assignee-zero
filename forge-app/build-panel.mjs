// Bundles the issue panel UI (panel-src/) into static/panel/ for Forge to serve.
import { copyFileSync } from 'node:fs';
import { build } from 'esbuild';

await build({
  entryPoints: ['panel-src/main.js'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['chrome110', 'firefox110', 'safari16'],
  outfile: 'static/panel/panel.js',
  logLevel: 'info',
});
copyFileSync('panel-src/panel.css', 'static/panel/panel.css');
