import fs from 'node:fs';
import path from 'node:path';
import { build, transform, type BuildOptions } from 'esbuild';
import type { StaticAsset } from '../worker/types.ts';
const projectDirectory = process.cwd();
const hostingManifest = JSON.parse(readFile('.openai/hosting.json'));
const browserBuildOptions: BuildOptions = {
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  legalComments: 'eof',
};
function readFile(relativePath: string) {
  return fs.readFileSync(path.join(projectDirectory, relativePath), 'utf8');
}
async function buildBrowserScript(entryFile: string, { minify = false } = {}) {
  const result = await build({
    ...browserBuildOptions,
    entryPoints: [entryFile],
    minify,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  return {
    type: 'text/javascript; charset=utf-8',
    content: result.outputFiles![0].text,
  };
}
function collectThirdPartyLicenses() {
  const installedPackages = (
    JSON.parse(readFile('package-lock.json')) as { packages: Record<string, { dev?: boolean }> }
  ).packages;
  const notices: string[] = [];
  for (const [packageDirectory, packageDetails] of Object.entries(installedPackages)) {
    if (!packageDirectory.startsWith('node_modules/') || packageDetails.dev) continue;
    const licenseFile = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT']
      .map((filename) => path.join(packageDirectory, filename))
      .find((filename) => fs.existsSync(filename));
    if (licenseFile) notices.push(`${packageDirectory}\n${readFile(licenseFile)}`);
  }
  return {
    type: 'text/plain; charset=utf-8',
    content: notices.join('\n\n'),
  };
}
async function collectBrowserAssets() {
  const assets: Record<string, StaticAsset> = {};
  const textFiles = {
    'index.html': 'text/html; charset=utf-8',
    'style.css': 'text/css; charset=utf-8',
    'robots.txt': 'text/plain; charset=utf-8',
  };
  for (const [filename, contentType] of Object.entries(textFiles)) {
    const route = filename === 'index.html' ? '/' : `/${filename}`;
    assets[route] = {
      type: contentType,
      content: readFile(`client/${filename}`),
    };
  }

  assets['/theme-init.js'] = await buildBrowserScript('client/theme-init.ts');

  // Keep modules available for focused browser checks and the SVG fallback.
  for (const filename of fs.readdirSync('client').sort()) {
    if (
      !filename.endsWith('.ts') ||
      filename.endsWith('.d.ts') ||
      filename === 'canvas-controller.ts'
    )
      continue;
    assets[`/${filename}`] = {
      type: 'text/javascript; charset=utf-8',
      content: (
        await transform(readFile(`client/${filename}`), {
          loader: 'ts',
          format: 'esm',
          target: 'es2022',
        })
      ).code,
    };
  }
  for (const filename of fs.readdirSync('client/fonts').sort()) {
    const relativePath = `client/fonts/${filename}`;
    if (filename.endsWith('.woff2')) {
      assets[`/fonts/${filename}`] = {
        type: 'font/woff2',
        base64: fs.readFileSync(relativePath).toString('base64'),
      };
    } else if (filename.endsWith('.txt')) {
      assets[`/fonts/${filename}`] = {
        type: 'text/plain; charset=utf-8',
        content: readFile(relativePath),
      };
    }
  }
  assets['/app.js'] = await buildBrowserScript('client/main.tsx', { minify: true });
  for (const filename of fs.readdirSync('shared').sort()) {
    if (!filename.endsWith('.ts')) continue;
    assets[`/shared/${filename}`] = {
      type: 'text/javascript; charset=utf-8',
      content: (
        await transform(readFile(`shared/${filename}`), {
          loader: 'ts',
          format: 'esm',
          target: 'es2022',
        })
      ).code,
    };
  }
  assets['/pixi.js'] = await buildBrowserScript('client/pixi-vendor.ts', {
    minify: true,
  });
  assets['/licenses/third-party.txt'] = collectThirdPartyLicenses();
  return assets;
}
async function writeWorkerBundle(browserAssets: Record<string, StaticAsset>) {
  // Bundle real ES modules rather than removing import/export statements with
  // regular expressions. Each source file keeps its own scope and imports.
  const workerEntry = `
    import { handleRequest } from './worker/index.ts';
    const browserAssets = ${JSON.stringify(browserAssets)};
    export { handleRequest };
    export default {
      fetch(request, environment, executionContext) {
        return handleRequest(request, environment, fetch, browserAssets, executionContext);
      }
    };
  `;
  const result = await build({
    stdin: {
      contents: workerEntry,
      resolveDir: projectDirectory,
      sourcefile: 'site-entry.ts',
    },
    bundle: true,
    write: false,
    platform: 'neutral',
    format: 'esm',
    target: 'es2022',
    legalComments: 'eof',
  });
  fs.rmSync('dist', {
    recursive: true,
    force: true,
  });
  fs.mkdirSync('dist/server', {
    recursive: true,
  });
  fs.mkdirSync('dist/.openai', {
    recursive: true,
  });
  fs.writeFileSync('dist/server/index.js', result.outputFiles![0].text);
  fs.writeFileSync('dist/.openai/hosting.json', JSON.stringify(hostingManifest));
}
const browserAssets = await collectBrowserAssets();
await writeWorkerBundle(browserAssets);
console.log('Built browser scripts and Worker with embedded assets.');
