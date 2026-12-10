import json
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class WorkflowTests(unittest.TestCase):
    def test_forgejo_preparation_is_branch_bound_no_secret_and_nonpublishing(self):
        path = ROOT / '.forgejo/workflows/forgejo-build.yml'
        self.assertTrue(path.is_file(), 'Forgejo no-secret prepare workflow is missing')
        workflow = json.loads(path.read_text())
        self.assertEqual(workflow['on'], {'push': {'branches': ['freehold/openwhispr-prepare']}})
        self.assertEqual(set(workflow['jobs']), {'prepare'})
        job = workflow['jobs']['prepare']
        self.assertIn("github.event_name == 'push'", job['if'])
        self.assertIn("github.ref == 'refs/heads/freehold/openwhispr-prepare'", job['if'])
        for step in job['steps']:
            if 'uses' in step:
                self.assertRegex(step['uses'], r'^https://github\.com/[\w/-]+@[0-9a-f]{40}$')
            for forbidden in ['secrets.', 's9pk pack', 'init-key', 'init-workspace', 'release upload']:
                self.assertNotIn(forbidden, json.dumps(step))
        self.assertIn('stable_signer.py prepare', json.dumps(job))

    def test_github_cannot_generate_or_publish_ephemeral_signed_releases(self):
        workflow = (ROOT / '.github/workflows/build.yml').read_text()
        for forbidden in ['init-key', 'init-workspace', 'gh release', 'contents: write', 'secrets.']:
            with self.subTest(forbidden=forbidden):
                self.assertNotIn(forbidden, workflow)


if __name__ == '__main__':
    unittest.main()
