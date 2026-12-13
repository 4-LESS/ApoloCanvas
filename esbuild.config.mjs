import esbuild from 'esbuild';
import process from 'node:process';
import { builtinModules } from 'node:module';

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

function assembleStylesCss() {
  if (!existsSync('src/styles')) return readFileSync('styles.css', 'utf8').replaceAll('\r\n', '\n');
  const files = readdirSync('src/styles').filter(f => f.endsWith('.css')).sort();
  const combined = files.map(f => readFileSync(`src/styles/${f}`, 'utf8').replaceAll('\r\n', '\n')).join('');
  writeFileSync('styles.css', combined);
  return combined;
}

const assembledCss = assembleStylesCss();

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
if (![pkg, lock, lock.packages['']].every(p => p.version === manifest.version && p.name === manifest.id)
    || !manifest.milestone) throw Error('Revisar versiones e hito del manifiesto');

const production = process.argv[2] === 'production';
const context = await esbuild.context({
  entryPoints: ['src/main.ts'],
  bundle: true,
  write: !production,
  define: {
    __APOLO_VERSION__: JSON.stringify(manifest.version),
    __APOLO_MILESTONE__: JSON.stringify(manifest.milestone),
    __APOLO_BUILD__: JSON.stringify(production ? '__APOLO_DIGEST__' : 'dev'),
  },
  external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*', ...builtinModules],
  format: 'cjs',
  target: 'es2022',
  sourcemap: !production,
  minify: production,
  treeShaking: true,
  outfile: 'main.js',
  logLevel: 'info',
});

if (production) {
  try {
    const result = await context.rebuild();
    const code = result.outputFiles[0].text;
    if (!code.includes('__APOLO_DIGEST__')) throw Error('Falta la marca de build');
    const digest = createHash('sha256').update(code).update(assembledCss)
      .digest('hex').slice(0, 12);
    writeFileSync('main.js', code.replaceAll('__APOLO_DIGEST__', digest));
    if (manifest.build !== digest) {
      manifest.build = digest;
      writeFileSync('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
    }
    console.log('Apolo Canvas', manifest.version, '· Hito', manifest.milestone, '· Build', digest);
  } finally {
    await context.dispose();
  }
} else {
  await context.watch();
}
