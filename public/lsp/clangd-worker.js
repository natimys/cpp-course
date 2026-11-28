// Adapted from WasmBolt's persistent clangd worker (MIT; see LICENSE-WasmBolt).
import Clangd from './clangd.js';
import { compileWasm } from './load-wasm.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const input = [];
let inputOffset = 0;
let wakeInput;
let stdoutBuffer = [];
let expectedLength;
let started = false;

const post = (kind, fields = {}) => self.postMessage({ kind, ...fields });
function stdin() {
  if (!input.length) return null;
  const bytes = input[0];
  const byte = bytes[inputOffset++];
  if (inputOffset === bytes.length) { input.shift(); inputOffset = 0; }
  return byte;
}
function stdinReady() { return input.length ? Promise.resolve() : new Promise(resolve => { wakeInput = resolve; }); }
function stdout(byte) {
  stdoutBuffer.push(byte);
  while (true) {
    if (expectedLength === undefined) {
      let boundary = -1;
      for (let i = 0; i <= stdoutBuffer.length - 4; i += 1) {
        if (stdoutBuffer[i] === 13 && stdoutBuffer[i + 1] === 10 && stdoutBuffer[i + 2] === 13 && stdoutBuffer[i + 3] === 10) { boundary = i; break; }
      }
      if (boundary < 0) return;
      const headers = decoder.decode(new Uint8Array(stdoutBuffer.slice(0, boundary)));
      const match = headers.match(/Content-Length:\s*(\d+)/i);
      if (!match) { post('error', { message: 'Invalid LSP Content-Length header' }); stdoutBuffer = []; return; }
      expectedLength = Number(match[1]);
      stdoutBuffer = stdoutBuffer.slice(boundary + 4);
    }
    if (stdoutBuffer.length < expectedLength) return;
    const json = stdoutBuffer.slice(0, expectedLength);
    stdoutBuffer = stdoutBuffer.slice(expectedLength);
    expectedLength = undefined;
    try { post('lsp', { message: JSON.parse(decoder.decode(new Uint8Array(json))) }); }
    catch (error) { post('error', { message: String(error) }); }
  }
}
async function fetchHeaders() {
  const get = async (name, json = false) => {
    const response = await fetch(new URL(name, import.meta.url));
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    return json ? response.json() : response.arrayBuffer();
  };
  return Promise.all([get('headers.json', true), get('headers.data')]);
}
function installHeaders(FS, files, data) {
  const bytes = new Uint8Array(data);
  for (const { path, start, end } of files) {
    FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    FS.writeFile(path, bytes.subarray(start, end));
  }
}
async function start(url) {
  try {
    if (!crossOriginIsolated) throw new Error('clangd requires cross-origin isolation (SharedArrayBuffer)');
    const wasmUrl = url || new URL('./clangd.wasm', import.meta.url).href;
    post('state', { message: 'Downloading clangd and C++ headers…' });
    const [wasm, [headers, headerData]] = await Promise.all([compileWasm(wasmUrl), fetchHeaders()]);
    const module = await new Promise((resolve, reject) => {
      Clangd({
        instantiateWasm(imports, receive) {
          WebAssembly.instantiate(wasm, imports).then(instance => receive(instance, wasm)).catch(reject);
          return {};
        },
        thisProgram: '/usr/bin/clangd',
        locateFile: path => new URL(path, import.meta.url).href,
        stdin, stdinReady, stdout, stderr: () => {},
        onAbort: reason => { const error = new Error(`clangd aborted: ${reason}`); post('error', { message: error.message }); reject(error); },
      }).then(resolve, reject);
    });
    installHeaders(module.FS, headers, headerData);
    module.FS.mkdirTree('/home/web_user');
    module.FS.writeFile('/home/web_user/.clangd', JSON.stringify({ CompileFlags: { Add: [
      '-xc++', '-std=c++20', '--target=wasm32-unknown-emscripten', '-nostdinc',
      '-resource-dir=/lib/clang/23', '-isystem/include/c++/v1',
      '-isystem/lib/clang/23/include', '-isystem/include/compat', '-isystem/include',
    ] }, Index: { StandardLibrary: false } }));
    const execution = module.callMain(['--background-index=false', '--clang-tidy=false', '--log=error', '--offset-encoding=utf-16']);
    if (execution instanceof Promise) execution.catch(error => post('error', { message: String(error) }));
    post('ready');
  } catch (error) { post('error', { message: error instanceof Error ? error.message : String(error) }); }
}
self.onmessage = ({ data }) => {
  if (data?.kind === 'start' && !started) { started = true; void start(data.wasmUrl); }
  if (data?.kind === 'lsp') {
    const body = encoder.encode(JSON.stringify(data.message));
    input.push(encoder.encode(`Content-Length: ${body.byteLength}\r\n\r\n`), body);
    wakeInput?.();
    wakeInput = undefined;
  }
};
