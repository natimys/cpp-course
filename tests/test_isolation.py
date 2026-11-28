import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

class IsolationTest(unittest.TestCase):
    def test_isolation_is_available_for_components_on_any_course_page(self):
        head = (ROOT / 'src/components/Head.astro').read_text()
        self.assertNotIn('isCompilerRoute', head)
        self.assertIn('data-cpp-compiler', head)
        self.assertIn('shouldRegister', head)
        self.assertIn('defer', head)
        self.assertNotIn('/cpp-course/compiler/', head)

if __name__ == '__main__':
    unittest.main()
