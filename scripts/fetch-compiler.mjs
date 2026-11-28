// Prepare a same-origin YoWASP compiler. The npm tarball and all outputs are pinned.
// Run before Astro build. Generated files are build artifacts, not source files.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const target = new URL('../public/cpp-compiler/toolchain/', import.meta.url);
const archive = 'https://registry.npmjs.org/@yowasp/clang/-/clang-21.1.4-3.tgz';
const integrity = 'xeAA7iFvDZ/C32d/h/BDSpmxEZePnorpi+EfaORDWwJN3c9rFXHvUVoHb+alo8U8jNaxJMWBLLGecT55D/YQKA==';
const files = {
  'bundle.js': 'fa207d915b251642aef2cb6e07b762e1d9d55af12d6b8fd52bffe30dc824bcd0',
  'llvm-resources.tar': '87a8be5f079692dee3e01c419361f766e2664c4fc60e01278858a8470f3c87d4',
  'llvm.core.wasm': '4677de03b671ffc7a7c9fb9eae1b9318ed94fb98e47c4f28935ea41cd9410f5d',
  'llvm.core2.wasm': '960c326eb9b5db7aedbc169540421587a2d3f3ff987e93d6ad5b4da43430ffd4',
  'llvm.core3.wasm': '63680c043192abac4700bbda6a78e4c19b139fa086b1e872d1c6915d37a428a8',
  'llvm.core4.wasm': 'f544dc9cc46f88a0f22d1b839a4fb0853dce2d6e231d880bd19754c59a5a234d',
};
const licenses = [
  ['LICENSE-YoWASP-clang.txt', 'https://raw.githubusercontent.com/YoWASP/clang/develop/LICENSE.txt', '65c6633c2c9effa87f95bfe794d5da07bd3faab2814e4a0a15883e28ec4e543f'],
  ['LICENSE-YoWASP-runtime.txt', 'https://raw.githubusercontent.com/YoWASP/runtime-js/develop/LICENSE.txt', 'dfc801f3db426280b60a2808c56b944e48f66025a2fcdd60826ae43084351800'],
  ['LICENSE-LLVM.txt', 'https://raw.githubusercontent.com/llvm/llvm-project/llvmorg-21.1.4/LICENSE.TXT', '8d85c1057d742e597985c7d4e6320b015a9139385cff4cbae06ffc0ebe89afee'],
  ['LICENSE-wasi-libc.txt', 'https://raw.githubusercontent.com/WebAssembly/wasi-libc/main/LICENSE', '2711a8b5a5cdfef0e639f96c1aca12ae23d7d64a02d0507f1bdf14d2b27bbc3a'],
];
const hash = (bytes, algorithm, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const manifest = JSON.stringify({ package: '@yowasp/clang', version: '21.1.4-3', integrity: `sha512-${integrity}`, files }, null, 2) + '\n';
async function ensureManifest() {
  const path = new URL('manifest.json', target);
  let current;
  try { current = await readFile(path, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (current !== manifest) await writeFile(path, manifest);
}
// Never trust the generated manifest as an authority for the cached files.
async function validOutputs() {
  try {
    for (const [name, digest] of [...Object.entries(files), ...licenses.map(([name, , digest]) => [name, digest])]) {
      if (hash(await readFile(new URL(name, target)), 'sha256') !== digest) return false;
    }
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
if (await validOutputs()) {
  await ensureManifest();
  console.log('Using verified compiler assets in public/cpp-compiler/toolchain');
  process.exit(0);
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
const compressed = await download(archive);
if (hash(compressed, 'sha512', 'base64') !== integrity) throw new Error('Compiler tarball integrity mismatch');
const tar = gunzipSync(compressed);
const found = new Map();
// npm package contains standard ustar entries; select only fixed paths, never extract arbitrary names.
for (let pos = 0; pos + 512 <= tar.length;) {
  const header = tar.subarray(pos, pos + 512);
  const name = header.subarray(0, 100).toString().split('\0')[0];
  if (!name) break;
  const size = Number.parseInt(header.subarray(124, 136).toString().split('\0')[0].trim() || '0', 8);
  if (!Number.isSafeInteger(size) || size < 0 || pos + 512 + size > tar.length) throw new Error('Invalid tar member');
  const data = tar.subarray(pos + 512, pos + 512 + size);
  for (const [file, digest] of Object.entries(files)) {
    if (name !== `package/gen/${file}`) continue;
    if (header[156] !== 0 && header[156] !== 48) throw new Error(`Unexpected tar type for ${file}`);
    if (found.has(file) || size >= 100_000_000 || hash(data, 'sha256') !== digest) throw new Error(`Invalid compiler asset ${file}`);
    found.set(file, data);
  }
  pos += 512 + Math.ceil(size / 512) * 512;
}
if (found.size !== Object.keys(files).length) throw new Error('Incomplete compiler archive');
const licenseBytes = await Promise.all(licenses.map(async ([name, url, digest]) => {
  const bytes = await download(url);
  if (hash(bytes, 'sha256') !== digest) throw new Error(`License mismatch: ${name}`);
  return [name, bytes];
}));
await mkdir(target, { recursive: true });
await Promise.all([...found, ...licenseBytes].map(([name, bytes]) => writeFile(new URL(name, target), bytes)));
await ensureManifest();
console.log(`Prepared ${found.size} pinned compiler assets and ${licenseBytes.length} licenses`);
