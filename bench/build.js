import { rollup } from 'rollup';
import { brotliCompressSync } from 'node:zlib';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function build(mode, folder) {
  if (!['split', 'single'].includes(mode)) throw new RangeError('构建方式无效');
  const program = await rollup({ input: resolve(root, 'browser/main.js') });
  try {
    const output = await program.write({ dir: folder, format: 'es', inlineDynamicImports: mode === 'single',
      entryFileNames: 'assets/[name]-[hash].js', chunkFileNames: 'assets/[name]-[hash].js' });
    const chunks = output.output.filter(row => row.type === 'chunk').map(row => ({
      file: '/' + row.fileName,
      entry: row.isEntry,
      size: Buffer.byteLength(row.code),
      brotli: brotliCompressSync(row.code).byteLength,
      modules: Object.keys(row.modules).map(file => relative(root, file)).sort(),
      dynamic: row.dynamicImports,
    }));
    const index = await readFile(resolve(root, 'browser/index.html'), 'utf8');
    await writeFile(resolve(folder, 'index.html'), index.replace('__MAIN__', chunks.find(row => row.entry).file));
    await copyFile(resolve(root, 'browser/site.css'), resolve(folder, 'site.css'));
    const manifest = { mode, chunks };
    await writeFile(resolve(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return manifest;
  } finally {
    await program.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  for (const mode of ['split', 'single']) console.log(JSON.stringify(await build(mode, resolve('dist', mode)), null, 2));
}
