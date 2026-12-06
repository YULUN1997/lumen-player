import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** 单文件版本：把 config.js、manifest、图标都内联进 index.html */
function inlineHeadAssets(): Plugin {
  const dataUri = (file: string, mime: string) => `data:${mime};base64,${readFileSync(file).toString('base64')}`;
  return {
    name: 'lumen-inline-head',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const config = readFileSync('public/config.js', 'utf8');
        const touchIcon = dataUri('public/icons/apple-touch-icon.png', 'image/png');
        const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
        manifest.start_url = '.';
        manifest.scope = '.';
        manifest.icons = [
          { src: dataUri('public/icons/icon-192.png', 'image/png'), sizes: '192x192', type: 'image/png' },
          { src: touchIcon, sizes: '180x180', type: 'image/png' },
        ];
        const manifestUri = `data:application/manifest+json;base64,${Buffer.from(JSON.stringify(manifest)).toString('base64')}`;
        return html
          .replace(/<script src="\.\/config\.js"><\/script>/, `<script>\n${config}</script>`)
          .replace('href="./manifest.webmanifest"', `href="${manifestUri}"`)
          .replace('href="./icons/icon.svg"', `href="${dataUri('public/icons/icon.svg', 'image/svg+xml')}"`)
          .replace('href="./icons/apple-touch-icon.png"', `href="${touchIcon}"`);
      },
    },
  };
}

// base: './' 让构建产物可以部署在任意子路径下（例如 https://example.com/player/）
// npm run build:single → dist-single/lumen.html（所有代码、样式、图标都在这一个文件里）
export default defineConfig(({ mode }) => {
  const single = mode === 'single';
  return {
    base: './',
    plugins: [react(), ...(single ? [viteSingleFile({ removeViteModuleLoader: true }), inlineHeadAssets()] : [])],
    publicDir: single ? false : 'public',
    build: {
      target: ['safari14', 'chrome90', 'firefox90', 'edge90'],
      chunkSizeWarningLimit: single ? 2000 : 800,
      outDir: single ? 'dist-single' : 'dist',
    },
    server: { host: true, port: 5173 },
  };
});
