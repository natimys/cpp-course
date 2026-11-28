import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Run after fetch-clangd.mjs. Assert the actual deployable graph, not just source strings.
const root = new URL('../public/lsp/', import.meta.url);
const read = name => readFile(new URL(name, root));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const parts = JSON.parse(await read('clangd.wasm.parts.json'));
assert.deepEqual(parts, ['clangd.000.wasm.part']);
const wasm = await read(parts[0]);
assert.equal(sha256(wasm), 'd8533d6e0760492d03c5d21a0ae3902e88f244efa1c12ae71406bb15009c58a6');
assert.equal(WebAssembly.validate(wasm), true);
assert.equal(sha256(await read('clangd.js')), 'd3e2440fe3c5500a17391ad710cdc4ed767c1165e91793fc82bf18bb92fd6409');
const files = JSON.parse(await read('headers.json'));
const data = await read('headers.data');
for (const path of ['/include/c++/v1/iostream', '/include/c++/v1/__system_error/system_error.h', '/include/c++/v1/__system_error/throw_system_error.h', '/include/stdio.h', '/lib/clang/23/include/stddef.h']) {
  const file = files.find(file => file.path === path);
  assert.ok(file, `${path} missing`);
  assert.ok(file.end > file.start && file.end <= data.length, `${path} is invalid`);
}
console.log(`clangd assets valid: ${wasm.length} wasm bytes, ${files.length} headers`);
