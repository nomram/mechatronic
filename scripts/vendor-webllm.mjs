// Copies the WebLLM runtime (@mlc-ai/web-llm, one self-contained ES module) into vendor/web-llm/ so the site serves it from its own
// origin (no CDN script, nothing for the Content-Security-Policy to trust beyond 'self'). Re-run after changing the version:
//   npm install --save-dev @mlc-ai/web-llm@<version> && node scripts/vendor-webllm.mjs
// The prebuilt model library URL pattern (the .wasm) depends on this version: see ml/build.sh (WEBLLM_LIB_VERSION) and js/config.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'node_modules', '@mlc-ai', 'web-llm');
const dst = path.join(root, 'vendor', 'web-llm');
const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
const bundle = fs.readFileSync(path.join(src, 'lib', 'index.js'), 'utf8');
const ver = /modelVersion = "([^"]+)"/.exec(bundle);
const prefix = /modelLibURLPrefix = "([^"]+)"/.exec(bundle);
fs.mkdirSync(dst, { recursive: true });
fs.copyFileSync(path.join(src, 'lib', 'index.js'), path.join(dst, 'index.js'));
fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dst, 'LICENSE'));
fs.writeFileSync(path.join(dst, 'VERSION'), `@mlc-ai/web-llm ${pkg.version}\nmodel library version: ${ver ? ver[1] : '?'}\nmodel library prefix: ${prefix ? prefix[1] : '?'}\n`);
console.log(`vendor/web-llm/index.js  ${(fs.statSync(path.join(dst, 'index.js')).size / 1048576).toFixed(1)} MB`);
console.log(`WebLLM ${pkg.version}; prebuilt model libraries live under ${prefix && prefix[1]}${ver && ver[1]}/`);
