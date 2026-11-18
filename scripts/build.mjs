import fs from 'node:fs';
const manifest = JSON.parse(fs.readFileSync('.openai/hosting.json', 'utf8'));
const files = {};
for (const [name, type] of Object.entries({ 'index.html': 'text/html; charset=utf-8', 'style.css': 'text/css; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'scene.mjs': 'text/javascript; charset=utf-8', 'live-engine.mjs': 'text/javascript; charset=utf-8', 'understanding.mjs': 'text/javascript; charset=utf-8', 'canvas.mjs': 'text/javascript; charset=utf-8', 'rich-scene.mjs': 'text/javascript; charset=utf-8', 'visual-components.mjs': 'text/javascript; charset=utf-8', 'camera.mjs': 'text/javascript; charset=utf-8' })) {
  let content = fs.readFileSync('client/' + name, 'utf8');
  if (name === 'app.js') {
    const sharedClient = fs.readFileSync('client/scene.mjs', 'utf8').replace(/^export /gm, '');
    const engine = fs.readFileSync('client/live-engine.mjs', 'utf8').replace(/^export /gm, '');
    const understanding = fs.readFileSync('client/understanding.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
    const canvas = fs.readFileSync('client/canvas.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
    const richer = ['rich-scene.mjs', 'visual-components.mjs', 'camera.mjs'].map(name => fs.readFileSync('client/' + name, 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '')).join('\n');
    const app = content.replace(/^import .*?;\n/gm, '');
    content = '(function () { \"use strict\";\n' + sharedClient + '\n' + richer + '\n' + understanding + '\n' + canvas + '\n' + engine + '\n' + app + '\n})();';
  }
  files[name === 'index.html' ? '/' : '/' + name] = { type, content };
}
for (const name of fs.readdirSync('client/fonts')) {
  if (name.endsWith('.woff2')) files['/fonts/' + name] = { type: 'font/woff2', base64: fs.readFileSync('client/fonts/' + name).toString('base64') };
  else if (name.endsWith('.txt')) files['/fonts/' + name] = { type: 'text/plain; charset=utf-8', content: fs.readFileSync('client/fonts/' + name, 'utf8') };
}
let shared = fs.readFileSync('client/scene.mjs', 'utf8').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/rich-scene.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
shared += '\n' + fs.readFileSync('client/understanding.mjs', 'utf8').replace(/^import .*?;\n/gm, '').replace(/^export /gm, '');
const credentialStore = fs.readFileSync('worker/connection-store.mjs', 'utf8').replace(/^export /gm, '');
let worker = fs.readFileSync('worker/index.mjs', 'utf8').replace(/^import .*?;\n/gm, '');
fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist/server', { recursive: true });
fs.mkdirSync('dist/.openai', { recursive: true });
fs.writeFileSync('dist/server/index.js', shared + '\n' + credentialStore + '\nconst ASSETS = ' + JSON.stringify(files) + ';\n' + worker);
fs.writeFileSync('dist/.openai/hosting.json', JSON.stringify(manifest));
console.log('Built Worker with embedded client assets.');
