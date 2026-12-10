"""Guards that must hold before any holder submission reaches Core."""
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'procivis-one/ui'))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from presentation import PresentationDemo


class DemoError(Exception):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status


class Wallet:
    def __init__(self):
        self.db = sqlite3.connect(':memory:')
        self.calls = []
        self.core_state = 'PENDING'

    def api(self, path, data=None):
        self.calls.append((path, data))
        if path.startswith('/api/proof-request/v1/'):
            return {'state': self.core_state}
        raise AssertionError('Unexpected submission: ' + path)


class PresentationGuards(unittest.TestCase):
    def setUp(self):
        self.wallet = Wallet()
        self.demo = PresentationDemo(self.wallet, DemoError)
        self.item = {'id': 'local-request', 'proofId': 'core-proof', 'status': 'REQUESTED',
                     'interactionId': 'interaction', 'request': {'exp': 2000, 'dcql_query': {'credentials': [{'claims': [{'path': ['name']}]}]}}}
        self.demo.save(self.item)
        self.clock = patch('presentation.time.time', return_value=1000)
        self.clock.start()
        self.addCleanup(self.clock.stop)
        self.addCleanup(self.wallet.db.close)

    def test_expired_request_is_rejected_before_submission(self):
        self.item['request']['exp'] = 999
        with self.assertRaises(DemoError):
            self.demo.submit(self.item, {'offerId': 'offer', 'consent': True, 'claims': ['name']})
        self.assertEqual(self.demo.get(self.item['id'])['status'], 'EXPIRED')
        self.assertTrue(all(data is None for _, data in self.wallet.calls))

    def test_lost_response_uses_verifier_completion_not_local_pending_state(self):
        self.wallet.core_state = 'ACCEPTED'
        with self.assertRaises(DemoError):
            self.demo.submit(self.item, {'offerId': 'offer', 'consent': True, 'claims': ['name']})
        self.assertEqual(self.demo.get(self.item['id'])['status'], 'ACCEPTED')
        self.assertTrue(all(data is None for _, data in self.wallet.calls))

    def test_local_cancellation_does_not_claim_verifier_rejected(self):
        self.item['status'] = 'CANCELLED'
        self.assertEqual(self.demo.refresh(self.item)['state'], 'PENDING')
        with self.assertRaises(DemoError):
            self.demo.submit(self.item, {'offerId': 'offer', 'consent': True, 'claims': ['name']})

    def test_consent_must_be_boolean_true_and_have_only_expected_fields(self):
        for body in ({}, {'offerId': 'offer', 'consent': False},
                     {'offerId': 'offer', 'consent': 'true'},
                     {'offerId': 'offer', 'consent': True, 'url': 'https://example.com'}):
            with self.subTest(body=body), self.assertRaises(DemoError):
                self.demo.submit(self.item, body)
        self.assertTrue(all(data is None for _, data in self.wallet.calls))

    def test_incomplete_or_extra_selection_does_not_reach_core(self):
        for claims in ([], ['email'], ['name', 'email'], ['name', 'name'], 'name', [None]):
            with self.subTest(claims=claims), self.assertRaises(DemoError):
                self.demo.submit(self.item, {'offerId': 'offer', 'consent': True, 'claims': claims})
        self.assertTrue(all(data is None for _, data in self.wallet.calls))

    def test_empty_unknown_and_duplicate_requests_do_not_create_proof(self):
        for claims in ([], ['unknown'], ['name', 'name'], 'name', [None]):
            with self.subTest(claims=claims), self.assertRaises(DemoError):
                self.demo.create({'claims': claims})
        self.assertEqual(self.wallet.calls, [])

    def test_credential_not_in_current_candidates_is_not_submitted(self):
        with patch.object(self.demo, 'consent', return_value={'candidates': []}):
            with self.assertRaises(DemoError):
                self.demo.submit(self.item, {'offerId': 'expired-or-foreign', 'consent': True, 'claims': ['name']})
        self.assertTrue(all(data is None for _, data in self.wallet.calls))


if __name__ == '__main__':
    unittest.main()
