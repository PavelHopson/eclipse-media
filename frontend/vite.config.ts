import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { cpSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { buildWebScenes } from './web-scenes.mjs';
import type { Plugin } from 'vite';

function stripLocalRenderRuntime(): Plugin {
  let outputDirectory = '';
  let publicDirectory = '';
  let productionBuild = false;
  return {
    name: 'eclipse-strip-local-render-runtime',
    config(_config, environment) {
      productionBuild = environment.command === 'build';
      return productionBuild ? { publicDir: false } : undefined;
    },
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
      publicDirectory = resolve(config.root, 'public');
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0];
        const host = path === '/studio/eclipse-release/index.html';
        if (!host && path !== '/studio/eclipse-release/web-scenes.js') return next();
        const preview = buildWebScenes(join(publicDirectory, 'studio/eclipse-release'));
        response.setHeader('Content-Type', host ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
        response.end(host ? preview.html : preview.script);
      });
    },
    closeBundle() {
      if (!productionBuild) return;
      const excluded = [
        ['studio', 'eclipse-release', 'node_modules'].join(sep),
        ['studio', 'eclipse-release', 'queue'].join(sep),
      ];
      cpSync(publicDirectory, outputDirectory, {
        recursive: true,
        filter(source) {
          const localPath = relative(publicDirectory, source);
          return !excluded.some((entry) => localPath === entry || localPath.startsWith(`${entry}${sep}`));
        },
      });
      // The CLI uses the original host. Replace only its browser copy.
      const studio = join(outputDirectory, 'studio/eclipse-release');
      const preview = buildWebScenes(studio);
      writeFileSync(join(studio, 'index.html'), preview.html);
      writeFileSync(join(studio, 'web-scenes.js'), preview.script);
    },
  };
}

export default defineConfig({
  clearScreen: false,
  plugins: [react(), tailwindcss(), stripLocalRenderRuntime()],
  envPrefix: ['VITE_', 'TAURI_'],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
