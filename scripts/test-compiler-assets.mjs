// Check compiler worker uses locally deployed, pinned toolchain assets.
import { strict as assert } from 'node:assert';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('../public/cpp-compiler/', import.meta.url);
const worker = await readFile(new URL('clang-worker.mjs', root), 'utf8');
assert.ok(!worker.includes('cdn.jsdelivr.net'), 'compiler must not import from a third-party CDN');
assert.match(worker, /import\([^\n]*\.\/toolchain\/bundle\.js/);
const names = ['bundle.js', 'llvm.core.wasm', 'llvm.core2.wasm', 'llvm.core3.wasm', 'llvm.core4.wasm', 'llvm-resources.tar'];
const manifest = JSON.parse(await readFile(new URL('toolchain/manifest.json', root), 'utf8'));
assert.deepEqual(Object.keys(manifest.files).sort(), names.sort());
for (const name of names) {
  const path = new URL(`toolchain/${name}`, root);
  assert.ok((await stat(path)).size < 100_000_000, `${name} exceeds static host file limit`);
  const hash = createHash('sha256').update(await readFile(path)).digest('hex');
  assert.equal(hash, manifest.files[name], `${name} has changed`);
}
console.log('Compiler assets present, same-origin, and verified');
