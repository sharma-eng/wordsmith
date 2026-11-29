import fs from 'node:fs';
import { build as bundle } from 'esbuild';
const manifest = JSON.parse(fs.readFileSync('.openai/hosting.json', 'utf8'));
const files = {};
const pixi = await bundle({ entryPoints: ['client/pixi-vendor.mjs'], bundle: true, minify: true, write: false, platform: 'browser', format: 'iife', target: 'es2022', legalComments: 'eof' });
files['/pixi.js'] = { type: 'text/javascript; charset=utf-8', content: pixi.outputFiles[0].text };
const packages = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')).packages;
const notices = [];
for (const [path, info] of Object.entries(packages)) if (path.startsWith('node_modules/') && !info.dev) {
  const license = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT'].map(name => path + '/' + name).find(file => fs.existsSync(file));
  if (license) notices.push(path + '\n' + fs.readFileSync(license, 'utf8'));
}
files['/licenses/third-party.txt'] = { type: 'text/plain; charset=utf-8', content: notices.join('\n\n') };
for (const [name, type] of Object.entries({ 'robots.txt': 'text/plain; charset=utf-8', 'theme-init.js': 'text/javascript; charset=utf-8', 'index.html': 'text/html; charset=utf-8', 'style.css': 'text/css; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'scene.mjs': 'text/javascript; charset=utf-8', 'live-engine.mjs': 'text/javascript; charset=utf-8', 'understanding.mjs': 'text/javascript; charset=utf-8', 'canvas.mjs': 'text/javascript; charset=utf-8', 'rich-scene.mjs': 'text/javascript; charset=utf-8', 'visual-components.mjs': 'text/javascript; charset=utf-8', 'camera.mjs': 'text/javascript; charset=utf-8', 'behaviors.mjs': 'text/javascript; charset=utf-8', 'pixi-stage.mjs': 'text/javascript; charset=utf-8', 'behavior-demo.mjs': 'text/javascript; charset=utf-8' })) {
  let content = fs.readFileSync('client/' + name, 'utf8');
  if (name === 'app.js') {
    const sharedClient = fs.readFileSync('client/scene.mjs', 'utf8').replace(/^export /gm, '');
    const engine = fs.readFileSync('client/live-engine.mjs', 'utf8').replace(/^export /gm, '');
    const understanding = fs.readFileSync('client/understanding.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
    const canvas = fs.readFileSync('client/canvas.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
    const richer = ['recording-store.mjs', 'session-recorder.mjs', 'recording-panel.mjs', 'traffic-panel.mjs', 'session-panel.mjs', 'theme.mjs', 'freeform.mjs', 'quality-capture.mjs', 'visual-quality.mjs', 'refinement-engine.mjs', 'cursor-patches.mjs', 'cursor-overlay.mjs', 'rich-scene.mjs', 'behaviors.mjs', 'explanations.mjs', 'visual-components.mjs', 'explanation-components.mjs', 'camera.mjs', 'pixi-stage.mjs', 'behavior-demo.mjs', 'explanation-examples.mjs'].map(name => fs.readFileSync('client/' + name, 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '')).join('\n');
    const app = content.replace(/^import .*?;\n/gm, '');
    content = '(function () { \"use strict\";\n' + sharedClient + '\n' + richer + '\n' + understanding + '\n' + canvas + '\n' + engine + '\n' + app + '\n})();';
  }
  files[name === 'index.html' ? '/' : '/' + name] = { type, content };
}
for (const name of ['recording-store.mjs', 'session-recorder.mjs', 'recording-panel.mjs', 'traffic-panel.mjs', 'session-panel.mjs', 'theme.mjs', 'freeform.mjs', 'quality-capture.mjs', 'visual-quality.mjs', 'refinement-engine.mjs', 'cursor-patches.mjs', 'cursor-overlay.mjs', 'explanations.mjs', 'explanation-components.mjs', 'explanation-examples.mjs']) files['/' + name] = { type: 'text/javascript; charset=utf-8', content: fs.readFileSync('client/' + name, 'utf8') };
for (const name of fs.readdirSync('client/fonts')) {
  if (name.endsWith('.woff2')) files['/fonts/' + name] = { type: 'font/woff2', base64: fs.readFileSync('client/fonts/' + name).toString('base64') };
  else if (name.endsWith('.txt')) files['/fonts/' + name] = { type: 'text/plain; charset=utf-8', content: fs.readFileSync('client/fonts/' + name, 'utf8') };
}
let shared = fs.readFileSync('client/scene.mjs', 'utf8').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/freeform.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/visual-quality.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/rich-scene.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/behaviors.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/explanations.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/understanding.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('worker/freeform-prompts.mjs', 'utf8').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('worker/quality-prompts.mjs', 'utf8').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('worker/model-routing.mjs', 'utf8').replace(/^export /gm, '');
const credentialStore = fs.readFileSync('worker/connection-store.mjs', 'utf8').replace(/^export /gm, '');
const trafficStore = fs.readFileSync('worker/traffic.mjs', 'utf8').replace(/^export /gm, '');
let worker = fs.readFileSync('worker/index.mjs', 'utf8').replace(/^import .*?;\n/gm, '');
fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist/server', { recursive: true });
fs.mkdirSync('dist/.openai', { recursive: true });
fs.writeFileSync('dist/server/index.js', shared + '\n' + credentialStore + '\n' + trafficStore + '\nconst ASSETS = ' + JSON.stringify(files) + ';\n' + worker);
fs.writeFileSync('dist/.openai/hosting.json', JSON.stringify(manifest));
console.log('Built Worker with embedded client assets.');
