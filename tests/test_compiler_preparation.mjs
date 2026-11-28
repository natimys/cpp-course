import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const files = ['bundle.js', 'llvm-resources.tar', 'llvm.core.wasm', 'llvm.core2.wasm', 'llvm.core3.wasm', 'llvm.core4.wasm'];
const licenses = ['LICENSE-YoWASP-clang.txt', 'LICENSE-YoWASP-runtime.txt', 'LICENSE-LLVM.txt', 'LICENSE-wasi-libc.txt'];
let prepared;
before(async () => {
  prepared = await mkdtemp(join(tmpdir(), 'compiler-download-'));
  await mkdir(join(prepared, 'scripts'));
  await cp(join(project, 'scripts/fetch-compiler.mjs'), join(prepared, 'scripts/fetch-compiler.mjs'));
  try { await cp(join(project, 'public/cpp-compiler/toolchain'), join(prepared, 'public/cpp-compiler/toolchain'), { recursive: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const result = run(prepared);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
after(async () => { if (prepared) await rm(prepared, { recursive: true, force: true }); });

test('fresh online preparation produces all assets and manifest', async t => {
  const root = await fixture(t);
  const result = run(root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Prepared 6 pinned compiler assets and 4 licenses/);
  const target = join(root, 'public/cpp-compiler/toolchain');
  for (const name of [...files, ...licenses, 'manifest.json']) assert.ok((await stat(join(target, name))).size > 0, name);
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'compiler-preparation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'scripts'));
  await cp(join(project, 'scripts/fetch-compiler.mjs'), join(root, 'scripts/fetch-compiler.mjs'));
  return root;
}
function run(root, offline = false) {
  return spawnSync(process.execPath, [...(offline ? ['--import', join(root, 'offline.mjs')] : []), 'scripts/fetch-compiler.mjs'], {
    cwd: root, encoding: 'utf8', timeout: 240000,
  });
}
async function blockNetwork(root) {
  await writeFile(join(root, 'offline.mjs'), "globalThis.fetch = async () => { throw new Error('network blocked for test'); };\n");
}

test('missing or corrupt assets are repaired by online preparation', async t => {
  const root = await fixture(t);
  const target = join(root, 'public/cpp-compiler/toolchain');
  await cp(join(prepared, 'public/cpp-compiler/toolchain'), target, { recursive: true });
  for (const [name, action] of [['bundle.js', 'missing'], ['LICENSE-LLVM.txt', 'corrupt']]) {
    const path = join(target, name);
    const expected = await readFile(path);
    if (action === 'missing') await rm(path);
    else await writeFile(path, 'corrupt');
    const result = run(root);
    assert.equal(result.status, 0, `${name}: ${result.stdout} ${result.stderr}`);
    assert.deepEqual(await readFile(path), expected);
  }
});

test('valid pinned compiler assets and licenses are reused offline without rewriting', async t => {
  const root = await fixture(t);
  const target = join(root, 'public/cpp-compiler/toolchain');
  await cp(join(prepared, 'public/cpp-compiler/toolchain'), target, { recursive: true });
  await blockNetwork(root);
  const before = await Promise.all([...files, ...licenses, 'manifest.json'].map(name => stat(join(target, name))));
  const result = run(root, true);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = await Promise.all([...files, ...licenses, 'manifest.json'].map(name => stat(join(target, name))));
  assert.deepEqual(after.map(s => s.mtimeMs), before.map(s => s.mtimeMs));
});

test('missing manifest is regenerated from pinned values while offline', async t => {
  const root = await fixture(t);
  const target = join(root, 'public/cpp-compiler/toolchain');
  await cp(join(prepared, 'public/cpp-compiler/toolchain'), target, { recursive: true });
  const expected = await readFile(join(target, 'manifest.json'));
  await rm(join(target, 'manifest.json'));
  await blockNetwork(root);
  const result = run(root, true);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(await readFile(join(target, 'manifest.json')), expected);
});

test('missing and corrupt assets or licenses cannot be reused offline even with a forged manifest', async t => {
  const root = await fixture(t);
  const target = join(root, 'public/cpp-compiler/toolchain');
  await cp(join(prepared, 'public/cpp-compiler/toolchain'), target, { recursive: true });
  await blockNetwork(root);
  const manifestPath = join(target, 'manifest.json');
  const manifest = await readFile(manifestPath);
  for (const name of [...files, ...licenses]) {
    const path = join(target, name);
    const backup = await readFile(path);
    await writeFile(path, 'corrupt');
    const forged = JSON.parse(manifest);
    forged.files[name] = createHash('sha256').update('corrupt').digest('hex');
    await writeFile(manifestPath, JSON.stringify(forged));
    let result = run(root, true);
    assert.notEqual(result.status, 0, `${name} corrupt: ${result.stdout} ${result.stderr}`);
    assert.match(result.stderr, /network blocked for test/);
    await rm(path);
    result = run(root, true);
    assert.notEqual(result.status, 0, `${name} missing: ${result.stdout} ${result.stderr}`);
    assert.match(result.stderr, /network blocked for test/);
    await writeFile(path, backup);
    await writeFile(manifestPath, manifest);
  }
});
