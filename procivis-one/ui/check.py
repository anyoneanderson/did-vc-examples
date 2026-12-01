#!/usr/bin/env python3
"""Exercise the running chapter 4 UI/Core; --restart recreates only its containers."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
from lab import FIXTURE, ApiError, request
DATA = ROOT / 'runtime/chapter04'
BASE = 'http://localhost:18200'


def call(path, post=False, status=200, origin=BASE, host=None, body=None):
    headers = {'Origin': origin, 'X-Demo-Request': '1', 'Content-Type': 'application/json'}
    if host:
        headers['Host'] = host
    req = urllib.request.Request(BASE + path, data=(body or b'{}') if post else None, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=90) as res:
            actual, raw = res.status, res.read()
    except urllib.error.HTTPError as error:
        actual, raw = error.code, error.read()
    assert actual == status, f'{path}: expected {status}, got {actual}'
    return json.loads(raw)


def roundtrip():
    offer = call('/api/offers', True, 201)
    path = '/api/offers/' + offer['id']
    call(path + '/inspect', status=409)
    call(path + '/accept', True, 409)  # Consent stage has not been opened yet.
    opened = call(path + '/prepare', True)
    assert opened['claims'] == FIXTURE['claims']
    accepted = call(path + '/accept', True)
    assert accepted['status'] == 'ACCEPTED' and accepted['claims'] == FIXTURE['claims']
    repeat = call(path + '/accept', True)
    assert repeat['credentialId'] == accepted['credentialId']
    print('PASS: 受領・内容の一致・二重操作で同じ証明ID')
    inspection = call(path + '/inspect')
    assert inspection['credentialId'] == accepted['credentialId']
    assert inspection['raw'].endswith('~') and all(inspection['checks'].values())
    assert {d['name']: d['value'] for d in inspection['disclosures']} == FIXTURE['claims']
    assert all(inspection['reconstructed'][k] == v for k, v in FIXTURE['claims'].items())
    assert inspection['identities']['issuer']['did'].startswith('did:key:')
    assert inspection['identities']['holder']['did'] is None
    for identity in inspection['identities'].values():
        assert set(identity['publicJwk']) == {'kty', 'crv', 'x', 'y'}
    assert (DATA / 'config/token').read_text().strip() not in json.dumps(inspection)
    assert call(path + '/inspect')['raw'] == inspection['raw']
    print('PASS: 保存済み原文・デコード・署名とハッシュ・公開鍵の対応')
    return accepted


def secrets_fingerprint():
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in (DATA / 'config').iterdir() if p.is_file()}


def restart_and_check(accepted):
    before = secrets_fingerprint()
    with sqlite3.connect(DATA / 'ui.sqlite3') as db:
        identifiers = db.execute("SELECT name,value FROM settings WHERE name LIKE '%Key' OR name IN ('holder','issuer') ORDER BY name").fetchall()
    compose = ['docker', 'compose', '-f', 'compose.chapter04.yaml']
    subprocess.run([*compose, 'down'], cwd=ROOT, check=True)
    # While Core is stopped the UI must not claim a successful load.
    call('/api/state', status=503)
    subprocess.run([sys.executable, 'procivis-one/ui/server.py', '--prepare'], cwd=ROOT, check=True)
    assert before == secrets_fingerprint(), 'Preparation changed stored encryption keys'
    subprocess.run([*compose, 'up', '-d', '--no-build'], cwd=ROOT, check=True)
    for _ in range(45):
        try:
            request('http://localhost:18204/health')
            break
        except (ApiError, urllib.error.URLError, ConnectionError):
            time.sleep(1)
    else:
        raise RuntimeError('Core did not restart')
    restored = call('/api/offers/' + accepted['id'])
    assert restored['credentialId'] == accepted['credentialId']
    assert restored['status'] == 'ACCEPTED' and restored['claims'] == FIXTURE['claims']
    roundtrip()  # Requires issuer signing and holder proof using the persisted keys.
    with sqlite3.connect(DATA / 'ui.sqlite3') as db:
        after = db.execute("SELECT name,value FROM settings WHERE name LIKE '%Key' OR name IN ('holder','issuer') ORDER BY name").fetchall()
    assert after == identifiers, 'Keys or identities were rotated on restart'
    print('PASS: コンテナ再作成後の同じ証明・同じ鍵での新規発行と受領')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--restart', action='store_true')
    args = parser.parse_args()
    call('/api/offers', True, 403, origin='https://unrelated.example')
    call('/api/state', status=403, host='unrelated.example:18200')
    call('/api/offers', True, 400, body=b'{"url":"http://unrelated.example"}')
    call('/api/offers/' + '0'*36, status=404)
    call('/api/offers/' + '0'*36 + '/inspect', status=404)
    print('PASS: 他サイトからの操作・外部URL・不明な案内の拒否')
    accepted = roundtrip()
    offer = call('/api/offers', True, 201)
    path = '/api/offers/' + offer['id']
    call(path + '/prepare', True)
    assert call(path + '/reject', True)['status'] == 'CANCELLED'
    call(path + '/accept', True, 409)
    print('PASS: 受領中止と中止済み案内の拒否')
    # Directly replay the actual Core interaction to distinguish a UI guard
    # from the upstream rejection. Do not output raw responses or tokens.
    with sqlite3.connect(DATA / 'ui.sqlite3') as db:
        original = json.loads(db.execute('SELECT value FROM offers WHERE id=?', (accepted['id'],)).fetchone()[0])
        holder = json.loads(db.execute("SELECT value FROM settings WHERE name='holder'").fetchone()[0])
    try:
        request('http://localhost:18204/api/interaction/v1/issuance-accept',
                {'identifierId': holder, 'interactionId': original['interactionId']},
                headers={'Authorization': 'Bearer ' + (DATA / 'config/token').read_text().strip()})
    except ApiError as error:
        assert error.status == 400
        detail = json.loads(error.body)
        assert detail['code'] == 'BR_0395' and 'invalid_grant' in detail.get('cause', {}).get('message', '')
        print('PASS: Coreが受領済み案内の再使用をinvalid_grantで拒否')
    else:
        raise AssertionError('Core unexpectedly accepted a replay')
    if args.restart:
        restart_and_check(accepted)
    print('確認完了。テスト用の修了証と中止した案内はウォレットに残ります。')


if __name__ == '__main__':
    main()
