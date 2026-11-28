// Retrieve the exact matching WasmBolt clangd build and its C++ headers.
// All digests are pinned; runtime downloads are same-origin after deployment.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';

const root = new URL('../public/lsp/', import.meta.url);
const base = 'https://anutosh21.github.io/WasmBolt2/';
const sources = [
  ['language-services/clangd/runtime/clangd.js', 'd3e2440fe3c5500a17391ad710cdc4ed767c1165e91793fc82bf18bb92fd6409'],
  ['language-services/clangd/runtime/clangd.wasm', 'd8533d6e0760492d03c5d21a0ae3902e88f244efa1c12ae71406bb15009c58a6'],
  ['runtime/Compiler.js', 'c53140cb3927d77f969274ab88b9e65953128872b3ae0faf3a5e491544f2c01e'],
  ['runtime/Compiler.data', '8af39aefe2849ca727e72166ede2b6bb3398a57b8deecc5272d8827fc033883d'],
];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
await mkdir(root, { recursive: true });

// Pin generated outputs as well as sources, so offline reuse detects corruption
// in the header archive and its metadata. Update these if generation changes.
const outputs = [
  ['clangd.js', sources[0][1]],
  ['clangd.000.wasm.part', sources[1][1]],
  ['clangd.wasm.parts.json', 'a071d658cdcc23fc7cedb1aefd0b0b5fa57c24fdb24d5e6af89837806e12eed3'],
  ['headers.json', 'b21d173c099b4212c3d7a3e0ce4c3e8f18a73b3b9a58b9584593bf000b55dee3'],
  ['headers.data', 'bb90d615f855935a946628ed2dc5ee8420b25518797ff7e077f776a4a69a7a61'],
];
async function validOutputs() {
  try {
    for (const [name, hash] of outputs) {
      if (digest(await readFile(new URL(name, root))) !== hash) return false;
    }
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
if (await validOutputs()) {
  console.log('Using verified clangd assets in public/lsp');
  process.exit(0);
}

async function obtain(path, hash, sourceBase = base) {
  const cached = new URL(`.download-${hash}`, root);
  let bytes;
  try { bytes = await readFile(cached); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!bytes || digest(bytes) !== hash) {
    console.log(`Fetching ${path}`);
    const response = await fetch(new URL(path, sourceBase));
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes) !== hash) throw new Error(`${path}: SHA-256 mismatch`);
    const temp = new URL(`.download-${hash}.tmp`, root);
    await writeFile(temp, bytes);
    await rename(temp, cached);
  }
  return bytes;
}
const [js, wasm, compiler, rawData] = await Promise.all(sources.map(([p, h]) => obtain(p, h)));
// The published package accidentally omits these two libc++ 22.1.8 headers.
const missingHeaders = [
  ['system_error.h', 'c2de33844e7e922ea1d6e412e8a4e927bb22c3c1136216e1b032ba2f74782291'],
  ['throw_system_error.h', '356d8643b1be953252c2c0eabb2161e6ecce7f831fcef58adeaaa1e01e6d7c80'],
];
const fixes = await Promise.all(missingHeaders.map(([name, hash]) => obtain(name, hash,
  'https://raw.githubusercontent.com/llvm/llvm-project/llvmorg-22.1.8/libcxx/include/__system_error/')));
const data = Buffer.concat([rawData, ...fixes]);
const metadata = [...compiler.toString('utf8').matchAll(/\{filename:"([^"\n]+)",start:(\d+),end:(\d+)\}/g)]
  .map(([, path, start, end]) => ({ path, start: Number(start), end: Number(end) }))
  .filter(file => file.path.startsWith('/include/') || file.path.startsWith('/lib/clang/23/include/'));
if (!metadata.length || metadata.some(f => !/^\/(include|lib\/clang\/23\/include)\/[\w.+/-]+$/.test(f.path) || f.path.split('/').includes('..') || f.start < 0 || f.end > data.length || f.end < f.start))
  throw new Error('Invalid compiler header package metadata');
let offset = rawData.length;
for (let i = 0; i < missingHeaders.length; i++) {
  const path = `/include/c++/v1/__system_error/${missingHeaders[i][0]}`;
  if (metadata.some(file => file.path === path)) throw new Error(`Header unexpectedly already present: ${path}`);
  metadata.push({ path, start: offset, end: offset + fixes[i].length });
  offset += fixes[i].length;
}
for (const expected of ['/include/c++/v1/iostream', '/include/stdio.h', '/lib/clang/23/include/stddef.h'])
  if (!metadata.some(f => f.path === expected)) throw new Error(`Missing header ${expected}`);
await Promise.all([
  writeFile(new URL('clangd.js', root), js),
  writeFile(new URL('clangd.000.wasm.part', root), wasm),
  writeFile(new URL('clangd.wasm.parts.json', root), JSON.stringify(['clangd.000.wasm.part']) + '\n'),
  writeFile(new URL('headers.data', root), data),
  writeFile(new URL('headers.json', root), JSON.stringify(metadata)),
]);
await Promise.all([...sources, ...missingHeaders].map(([, hash]) => rm(new URL(`.download-${hash}`, root), { force: true })));
if (!await validOutputs()) throw new Error('Generated clangd assets do not match pinned output hashes');
console.log(`Prepared clangd and ${metadata.length} headers in public/lsp`);
