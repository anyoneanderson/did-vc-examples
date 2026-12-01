"""The teaching inspector must not mistake decoding for signature validation."""
import hashlib
import json
from pathlib import Path
import sys
import unittest

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'procivis-one/ui'))
sys.path.insert(0, str(ROOT / 'scripts'))
from inspection import InspectionError, inspect_sdjwt, public_key_info
from lab import b64, compact, new_key, sign_jwt, unb64


class InspectionTests(unittest.TestCase):
    def setUp(self):
        self.issuer_private, self.holder_private = new_key(), new_key()
        self.issuer = self.info(self.issuer_private)
        self.issuer['did'] = 'did:key:teaching-test'
        self.holder = self.info(self.holder_private)
        self.disclosure = b64(compact(['test-salt', 'name', '山田花子']).encode())
        self.payload = {'iss': self.issuer['did'], 'cnf': {'jwk': self.holder['publicJwk']},
                        '_sd_alg': 'sha-256',
                        '_sd': [b64(hashlib.sha256(self.disclosure.encode()).digest())]}
        self.raw = sign_jwt(self.payload, self.issuer_private, 'dc+sd-jwt') + '~' + self.disclosure + '~'

    def info(self, jwk):
        key = ec.derive_private_key(int.from_bytes(unb64(jwk['d']), 'big'), ec.SECP256R1())
        public = key.public_key().public_bytes(Encoding.X962, PublicFormat.CompressedPoint)
        return public_key_info({'id':'test-key', 'keyType':'ECDSA', 'publicKey':b64(public), 'privateKey':'must-not-be-returned'})

    def test_decodes_stored_original_and_checks_signature(self):
        result = inspect_sdjwt(self.raw, self.issuer, self.holder)
        self.assertEqual(result['raw'], self.raw)
        self.assertEqual(result['payload'], self.payload)
        self.assertEqual(result['reconstructed']['name'], '山田花子')
        self.assertEqual(result['disclosures'][0]['decoded'], ['test-salt', 'name', '山田花子'])
        self.assertTrue(all(result['checks'].values()))
        self.assertNotIn('d', self.issuer['publicJwk'])
        self.assertNotIn('privateKey', self.issuer)

    def test_readable_payload_with_tampered_signature_is_not_validated(self):
        parts = self.raw.split('~')
        jwt = parts[0].split('.')
        signature = bytearray(unb64(jwt[2])); signature[0] ^= 1
        jwt[2] = b64(signature); parts[0] = '.'.join(jwt)
        result = inspect_sdjwt('~'.join(parts), self.issuer, self.holder)
        self.assertFalse(result['checks']['issuerSignature'])
        self.assertTrue(result['checks']['disclosureDigests'])

    def test_changed_disclosure_does_not_change_issuer_signature(self):
        altered = b64(compact(['test-salt','name','別人']).encode())
        result = inspect_sdjwt(self.raw.replace(self.disclosure,altered), self.issuer, self.holder)
        self.assertTrue(result['checks']['issuerSignature'])
        self.assertFalse(result['checks']['disclosureDigests'])
        self.assertIsNone(result['reconstructed'])

    def test_wrong_holder_key_and_issuer_identity_are_separate_checks(self):
        issuer = {**self.issuer, 'did':'did:key:someone-else'}
        result = inspect_sdjwt(self.raw, issuer, self.info(new_key()))
        self.assertTrue(result['checks']['issuerSignature'])
        self.assertFalse(result['checks']['issuerDidMatches'])
        self.assertFalse(result['checks']['holderKeyMatches'])

    def test_duplicate_claim_and_unreferenced_disclosure(self):
        duplicate = self.raw + self.disclosure + '~'
        with self.assertRaises(InspectionError):
            inspect_sdjwt(duplicate, self.issuer, self.holder)
        extra = b64(compact(['salt','email','hanako@example.com']).encode())
        result = inspect_sdjwt(self.raw + extra + '~', self.issuer, self.holder)
        self.assertFalse(result['checks']['disclosureDigests'])
        self.assertIsNone(result['reconstructed'])

    def test_missing_disclosure_is_not_filled_with_fixture_data(self):
        result = inspect_sdjwt(self.raw.split('~')[0]+'~', self.issuer, self.holder)
        self.assertNotIn('name',result['reconstructed'])
        self.assertEqual(result['undisclosedDigestCount'],1)

    def test_unsupported_and_malformed_input_is_rejected(self):
        for raw in ['invalid', self.raw[:-1], '!!.'+self.raw.split('.',1)[1], self.raw+'key-binding-jwt']:
            with self.subTest(raw_length=len(raw)), self.assertRaises(InspectionError):
                inspect_sdjwt(raw, self.issuer, self.holder)
        wrong = sign_jwt(self.payload, self.issuer_private, extra_header={'alg':'none'})+'~'
        with self.assertRaises(InspectionError):
            inspect_sdjwt(wrong, self.issuer, self.holder)


if __name__ == '__main__':
    unittest.main()
