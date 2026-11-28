# clangd runtime assets

Run `node scripts/fetch-clangd.mjs` before the Astro build. It downloads a pinned
WasmBolt clangd build and extracts the matching headers package metadata, checking
SHA-256 of every input. The site serves all resulting files locally under
`<base>/lsp/`; no user code is sent to the build-time source host.

Source: https://github.com/anutosh491/WasmBolt and its deployed build at
https://anutosh21.github.io/WasmBolt2/. The clangd JavaScript and WebAssembly
hashes are pinned in the script. The packaged headers come from that same
build's Compiler.js and Compiler.data; the worker uses its Emscripten libc++
headers. Two missing libc++ headers are retrieved from LLVM's pinned 22.1.8
source tag. LLVM's Apache 2.0 with LLVM exceptions license is in LICENSE-Clang;
the worker is adapted from WasmBolt (LICENSE-WasmBolt). The separate
coi-serviceworker license is LICENSE-coi-serviceworker.

WasmBolt does not provide immutable release URLs for these exact assets. If
upstream replaces them, the build deliberately fails on hash mismatch rather
than silently shipping an incompatible or unverified runtime. Host the pinned
files in an immutable artifact repository to avoid depending on the deployed
site's retention. These generated binaries are ignored in git. GitHub Actions
fetches and validates them before the Astro build.

Clangd requires cross-origin isolation and a browser with WebAssembly threads.
The standard-library headers here match clangd's WasmBolt/Emscripten target;
they do not necessarily match the separate compiler runtime used by the page.
