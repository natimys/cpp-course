import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

class DynamicDiagnosticsTest(unittest.TestCase):
    def test_diagnostic_buttons_use_global_astro_css_selector(self):
        styles = (ROOT / 'src/components/Compiler.astro').read_text()
        self.assertIn(':global(.problem)', styles)
        self.assertIn(':global(.problem[data-severity=', styles)

if __name__ == '__main__':
    unittest.main()
