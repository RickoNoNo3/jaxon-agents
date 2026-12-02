import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class ResolvePlanTest(unittest.TestCase):
    def test_only_rejects_references_remaining_after_resolution(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory)
            tools = archive / 'tools'
            tools.mkdir()
            for name in ('resolve_plan.py', 'plan_blocks.py'):
                shutil.copyfile(Path(__file__).with_name(name), tools / name)

            previous = archive / 'PLAN-v0.5.0.md'
            plan = archive / 'PLAN.md'
            plan.write_text('# v0.5.1\n## 章节清单\n前一版本：v0.5.0\n- §1 ＝ v0.5.0 §1\n',
                            encoding='utf-8')
            command = [sys.executable, str(tools / 'resolve_plan.py'), str(plan)]
            previous.write_text('# v0.5.0\n## 1\n§2\n', encoding='utf-8')
            clean = subprocess.run(command, capture_output=True, encoding='utf-8')
            self.assertEqual(clean.returncode, 0, clean.stderr)
            self.assertEqual(clean.stdout, '## 1\n§2\n')

            for ref in ('v0.4.0 §2.1', 'v0.5.0 §2'):
                with self.subTest(ref=ref):
                    previous.write_text(f'# v0.5.0\n## 1\n{ref}\n', encoding='utf-8')
                    rejected = subprocess.run(command, capture_output=True, encoding='utf-8')
                    self.assertNotEqual(rejected.returncode, 0)
                    self.assertEqual(rejected.stdout, '')
                    self.assertIn(f'{plan}:2: UNRESOLVED_SECTION_REFERENCE: {ref}', rejected.stderr)


if __name__ == '__main__':
    unittest.main()
