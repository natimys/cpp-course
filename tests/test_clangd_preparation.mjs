import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
let prepared;
before(async () => {
  prepared = await mkdtemp(join(tmpdir(), 'clangd-prepared-'));
  await mkdir(join(prepared, 'scripts'));
  await cp(join(project, 'scripts/fetch-clangd.mjs'), join(prepared, 'scripts/fetch-clangd.mjs'));
  await cp(join(project, 'scripts/fetch-compiler.mjs'), join(prepared, 'scripts/fetch-compiler.mjs'));
  for (const path of ['public/lsp', 'public/cpp-compiler/toolchain']) {
    try { await cp(join(project, path), join(prepared, path), { recursive: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const script of ['fetch-clangd.mjs', 'fetch-compiler.mjs']) {
    const result = spawnSync(process.execPath, [`scripts/${script}`], { cwd: prepared, encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});
after(async () => { if (prepared) await rm(prepared, { recursive: true, force: true }); });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'clangd-preparation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'node_modules/.bin'), { recursive: true });
  await cp(join(project, 'package.json'), join(root, 'package.json'));
  await cp(join(project, 'scripts/fetch-clangd.mjs'), join(root, 'scripts/fetch-clangd.mjs'));
  await cp(join(project, 'scripts/fetch-compiler.mjs'), join(root, 'scripts/fetch-compiler.mjs'));
  await writeFile(join(root, 'node_modules/.bin/astro'), '#!/bin/sh\necho astro-started\n', { mode: 0o755 });
  await writeFile(join(root, 'offline.mjs'), "globalThis.fetch = async () => { throw new Error('network blocked for test'); };\n");
  return root;
}

function run(root, command) {
  return spawnSync('npm', ['run', command], {
    cwd: root, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, NODE_OPTIONS: `--import=${join(root, 'offline.mjs')}` },
  });
}

for (const command of ['dev', 'build']) {
  test(`${command} fails before Astro when missing assets cannot be downloaded`, async t => {
    const root = await fixture(t);
    const result = run(root, command);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /network blocked for test/);
    assert.doesNotMatch(result.stdout, /astro-started/);
  });

  test(`${command} fails before Astro when compiler assets are missing offline`, async t => {
    const root = await fixture(t);
    await cp(join(prepared, 'public/lsp'), join(root, 'public/lsp'), { recursive: true });
    const result = run(root, command);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /network blocked for test/);
    assert.doesNotMatch(result.stdout, /astro-started/);
  });
}

for (const command of ['dev', 'build']) {
  test(`${command} reuses valid generated assets offline without rewriting`, async t => {
    const root = await fixture(t);
    await cp(join(prepared, 'public/lsp'), join(root, 'public/lsp'), { recursive: true });
    await cp(join(prepared, 'public/cpp-compiler/toolchain'), join(root, 'public/cpp-compiler/toolchain'), { recursive: true });
    const paths = ['public/lsp/clangd.000.wasm.part', 'public/cpp-compiler/toolchain/bundle.js'];
    const before = await Promise.all(paths.map(path => stat(join(root, path))));
    const result = run(root, command);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /astro-started/);
    assert.deepEqual((await Promise.all(paths.map(path => stat(join(root, path))))).map(s => s.mtimeMs), before.map(s => s.mtimeMs));
  });
}

test('corrupt or missing generated outputs cannot be silently reused offline', async t => {
  const root = await fixture(t);
  await cp(join(prepared, 'public/lsp'), join(root, 'public/lsp'), { recursive: true });
  await cp(join(prepared, 'public/cpp-compiler/toolchain'), join(root, 'public/cpp-compiler/toolchain'), { recursive: true });
  for (const name of ['clangd.js', 'clangd.000.wasm.part', 'clangd.wasm.parts.json', 'headers.data', 'headers.json']) {
    const file = join(root, 'public/lsp', name);
    await cp(file, `${file}.backup`);
    await writeFile(file, 'corrupt');
    const result = run(root, 'build');
    assert.notEqual(result.status, 0, `${name}: ${result.stdout} ${result.stderr}`);
    assert.doesNotMatch(result.stdout, /astro-started/);
    await cp(`${file}.backup`, file);
  }
  await rm(join(root, 'public/lsp/headers.json'));
  const result = run(root, 'dev');
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /astro-started/);
});
