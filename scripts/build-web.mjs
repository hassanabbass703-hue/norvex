import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const js = await build({ entryPoints: ['web/src/main.js'], bundle: true, minify: true, format: 'iife', write: false, target: 'es2022', legalComments: 'inline', loader: { '.svg': 'text' } });
const script = js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const html = readFileSync('web/src/index.html', 'utf8')
  .replace('/*STYLE*/', () => readFileSync('web/src/styles.css', 'utf8'))
  .replace('/*SCRIPT*/', () => script);
mkdirSync('dist/web', { recursive: true });
writeFileSync('dist/web/novex.html', html);
console.log(`dist/web/novex.html: ${(html.length / 1024).toFixed(0)} KB`);
