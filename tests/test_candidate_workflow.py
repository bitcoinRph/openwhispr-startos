import json
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
NAMES = ('DEV_KEY', 'PUBLISHER_KEY', 'SIGNING_KEY', 'BUILD_KEY')


class CandidateWorkflowTests(unittest.TestCase):
    def load(self):
        return json.loads((ROOT / '.forgejo/workflows/forgejo-candidate.yml').read_text())

    def test_candidate_workflow_is_branch_bound_single_job_and_keyless(self):
        workflow = self.load()
        text = json.dumps(workflow)
        self.assertEqual(workflow['on'], {'push': {'branches': ['freehold/openwhispr-candidate']}})
        self.assertEqual(workflow['permissions'], {'contents': 'read'})
        self.assertEqual(set(workflow['jobs']), {'candidate'})
        job = workflow['jobs']['candidate']
        self.assertIn("github.ref == 'refs/heads/freehold/openwhispr-candidate'", job['if'])
        for forbidden in ('secrets.', 'init-workspace', 'init-key', 's9pk publish', 'package install',
                          'registry', 'resign', 'key-file', 'gh release', 'release create', 'release upload',
                          '/releases\\"', 'workflow_call', 'contents: write', *NAMES):
            with self.subTest(forbidden=forbidden):
                self.assertNotIn(forbidden, text)

    def test_every_external_input_is_pinned(self):
        workflow = self.load()
        policy = json.loads((ROOT / 'ci/release-policy.json').read_text())
        steps = workflow['jobs']['candidate']['steps']
        for step in steps:
            if 'uses' in step:
                self.assertRegex(step['uses'], r'^https://(github\.com|code\.forgejo\.org)/[\w./-]+@[0-9a-f]{40}$')
        text = json.dumps(workflow)
        self.assertIn(policy['startCli']['sha256'] + '  ', text)
        self.assertIn(policy['startCli']['source'], text)
        self.assertRegex(text, r'moby/buildkit:v[\d.]+@sha256:[0-9a-f]{64}')

    def test_candidate_is_built_by_the_reviewed_builder_and_uploaded_fail_closed(self):
        steps = self.load()['jobs']['candidate']['steps']
        build = next(step for step in steps if 'build-candidate' in step.get('run', ''))
        self.assertIn('stable_signer.py preflight', build['run'])
        self.assertIn('stable_signer.py verify-build', build['run'])
        self.assertTrue(re.search(r'--arch x86_64 ', build['run']))
        self.assertEqual(build['env'], {'SOURCE_SHA': '${{ github.sha }}'})
        upload = steps[-1]
        self.assertIn('upload-artifact', upload['uses'])
        self.assertEqual(upload['with']['if-no-files-found'], 'error')
        self.assertIn('${{ github.sha }}', upload['with']['name'])


if __name__ == '__main__':
    unittest.main()
