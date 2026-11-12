import fs from 'node:fs';
const manifest = JSON.parse(fs.readFileSync('.openai/hosting.json', 'utf8'));
const files = {};
for (const [name, type] of Object.entries({ 'index.html': 'text/html; charset=utf-8', 'style.css': 'text/css; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'scene.mjs': 'text/javascript; charset=utf-8', 'live-engine.mjs': 'text/javascript; charset=utf-8' })) {
  files[name === 'index.html' ? '/' : '/' + name] = { type, content: fs.readFileSync('client/' + name, 'utf8') };
}
let shared = fs.readFileSync('client/scene.mjs', 'utf8').replace(/^export /gm, '');
let worker = fs.readFileSync('worker/index.mjs', 'utf8').replace(/^import .*?;\n/, '');
fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist/server', { recursive: true });
fs.mkdirSync('dist/.openai', { recursive: true });
fs.writeFileSync('dist/server/index.js', shared + '\nconst ASSETS = ' + JSON.stringify(files) + ';\n' + worker);
fs.writeFileSync('dist/.openai/hosting.json', JSON.stringify(manifest));
console.log('Built Worker with embedded client assets.');
