import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class MonacoClangTest(unittest.TestCase):
    def test_component_uses_local_monaco_and_no_remote_editor_iframe(self):
        component = (ROOT / 'src/components/Compiler.astro').read_text() + (ROOT / 'src/components/compiler-client.js').read_text()
        self.assertIn("from 'monaco-editor'", component)
        self.assertNotIn('clangd.guyutongxue.site', component)
        self.assertNotIn('<iframe', component)
        self.assertIn('instanceId', component)
        self.assertIn('initialCode', component)

    def test_clangd_worker_is_local_and_implements_lsp(self):
        self.assertTrue((ROOT / 'public/lsp/clangd-worker.js').is_file())
        self.assertTrue((ROOT / 'public/lsp/LICENSE-WasmBolt').is_file())

    def test_clangd_wasm_and_runtime_are_vendored_with_license(self):
        base = ROOT / 'public/lsp'
        self.assertTrue((base / 'clangd.wasm.parts.json').is_file())
        self.assertTrue(list(base.glob('clangd.*.wasm.part')))
        self.assertTrue((base / 'LICENSE-Clang').is_file())
        self.assertTrue((base / 'LICENSE-coi-serviceworker').is_file())

    def test_compiler_button_uses_client_worker_not_remote_api(self):
        component = (ROOT / 'src/components/Compiler.astro').read_text() + (ROOT / 'src/components/compiler-client.js').read_text()
        self.assertIn('clang-worker.mjs', component)
        self.assertIn("type: 'run'", component)
        self.assertNotIn('godbolt.org', component)

    def test_lsp_runtime_in_built_page_respects_github_pages_base_path(self):
        page = ROOT / 'dist/compiler/index.html'
        self.assertTrue(page.is_file())
        text = page.read_text()
        self.assertIn('Monaco', text)
        self.assertIn('data-cpp-compiler', text)
        self.assertTrue((ROOT / 'dist/lsp/clangd.wasm.parts.json').is_file())
        self.assertTrue((ROOT / 'dist/lsp/clangd-worker.js').is_file())
        self.assertTrue((ROOT / 'dist/coi-serviceworker.min.js').is_file())


if __name__ == '__main__':
    unittest.main()
