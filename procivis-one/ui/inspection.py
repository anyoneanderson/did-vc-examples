"""Inspect the flat ES256 SD-JWT VC profile used by this local teaching demo.

This is a decoder and a few explicit checks, not a general VC verifier or a
trust decision. See RFC 9901 sections 4 and 7 for the complete processing rules.
"""
import base64
import hashlib
import json
import re

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils


class InspectionError(ValueError):
    pass


def unb64(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', value):
        raise InspectionError('Base64urlの形式を読み取れません。')
    try:
        return base64.b64decode(value + '=' * (-len(value) % 4), altchars=b'-_', validate=True)
    except ValueError:
        raise InspectionError('Base64urlの形式を読み取れません。') from None


def b64(value):
    return base64.urlsafe_b64encode(value).decode().rstrip('=')


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise InspectionError('JSONに重複した項目があります。')
        result[key] = value
    return result


def json_segment(value):
    try:
        return json.loads(unb64(value), object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError):
        raise InspectionError('JSONとして読み取れないデータがあります。') from None


def public_key_info(key):
    if key['keyType'] != 'ECDSA':
        raise InspectionError('この教材ではECDSAの公開鍵を表示します。')
    public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(key['publicKey']))
    numbers = public.public_numbers()
    return {'keyId': key['id'], 'algorithm': 'ES256', 'publicKeyBase64url': key['publicKey'],
            'publicJwk': {'kty': 'EC', 'crv': 'P-256',
                          'x': b64(numbers.x.to_bytes(32, 'big')),
                          'y': b64(numbers.y.to_bytes(32, 'big'))}}


def inspect_sdjwt(raw, issuer, holder):
    if not isinstance(raw, str) or len(raw) > 131072 or not raw.endswith('~'):
        raise InspectionError('この教材が受領するSD-JWT VCの形式ではありません。')
    parts = raw.split('~')
    jwt = parts[0].split('.')
    if len(jwt) != 3:
        raise InspectionError('JWTの3つの部分を読み取れません。')
    header, payload = json_segment(jwt[0]), json_segment(jwt[1])
    if not isinstance(header, dict) or not isinstance(payload, dict):
        raise InspectionError('JWTのヘッダーと本体はJSONオブジェクトである必要があります。')
    if header.get('alg') != 'ES256' or payload.get('_sd_alg', 'sha-256') != 'sha-256':
        raise InspectionError('この教材の表示はES256とSHA-256の組み合わせに対応しています。')
    digests = payload.get('_sd', [])
    if not isinstance(digests, list) or not all(isinstance(d, str) for d in digests) or len(set(digests)) != len(digests):
        raise InspectionError('属性のハッシュ一覧を読み取れません。')
    # This demo has four flat string claims. Do not pretend to process nested
    # SD-JWT or array disclosures as a general-purpose standards implementation.
    disclosures, names, used = [], set(), set()
    for encoded in parts[1:-1]:
        decoded = json_segment(encoded)
        if (not isinstance(decoded, list) or len(decoded) != 3
                or not all(isinstance(x, str) for x in decoded)):
            raise InspectionError('この教材の表示は平坦な文字列属性に対応しています。')
        salt, name, value = decoded
        if name in names or name in payload or name in {'_sd', '_sd_alg', '...'}:
            raise InspectionError('属性名が重複しているか、予約された名前です。')
        names.add(name)
        digest = b64(hashlib.sha256(encoded.encode('ascii')).digest())
        matched = digest in digests and digest not in used
        used.add(digest)
        disclosures.append({'encoded': encoded, 'decoded': decoded, 'name': name, 'value': value,
                            'digest': digest, 'digestMatches': matched})
    disclosures_match = all(d['digestMatches'] for d in disclosures)
    signature = unb64(jwt[2])
    signature_valid = False
    if len(signature) == 64:
        key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(issuer['publicKeyBase64url']))
        der = utils.encode_dss_signature(int.from_bytes(signature[:32], 'big'), int.from_bytes(signature[32:], 'big'))
        try:
            key.verify(der, (jwt[0] + '.' + jwt[1]).encode('ascii'), ec.ECDSA(hashes.SHA256()))
            signature_valid = True
        except InvalidSignature:
            pass
    binding = payload.get('cnf', {}).get('jwk', {}) if isinstance(payload.get('cnf'), dict) else {}
    reconstructed = {d['name']: d['value'] for d in disclosures} if disclosures_match else None
    if reconstructed is not None:
        reconstructed.update({k: v for k, v in payload.items() if k not in {'_sd', '_sd_alg'}})
    return {'raw': raw, 'byteLength': len(raw.encode('utf-8')), 'header': header, 'payload': payload,
            'signatureBase64url': jwt[2], 'disclosures': disclosures, 'reconstructed': reconstructed,
            'undisclosedDigestCount': len(set(digests) - used),
            'checks': {'issuerSignature': signature_valid, 'disclosureDigests': disclosures_match,
                       'issuerDidMatches': payload.get('iss') == issuer['did'],
                       'holderKeyMatches': isinstance(binding, dict) and
                       all(binding.get(k) == v for k, v in holder['publicJwk'].items())}}
