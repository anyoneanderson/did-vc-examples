#!/usr/bin/env python3
"""Exercise chapter 5 against the running native Core and UI, without raw logs."""
import importlib.util
import json
from pathlib import Path
import sqlite3
import sys
from check import call, BASE, DATA
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
from lab import FIXTURE, request, ApiError


def issue():
    o = call('/api/offers', True, 201)
    path = '/api/offers/' + o['id']
    call(path + '/prepare', True)
    return call(path + '/accept', True)


def create(claims=None):
    p = call('/api/presentations', True, 201, body=json.dumps({'claims': claims or FIXTURE['presentation']['requiredClaims']}).encode())
    return p, '/api/presentations/' + p['id']


def core(path, data=None):
    return request('http://localhost:18204' + path, data, headers={
        'Authorization': 'Bearer ' + (DATA / 'config/token').read_text().strip()})


def stored(item_id):
    with sqlite3.connect(DATA / 'ui.sqlite3') as db:
        return json.loads(db.execute('SELECT value FROM presentations WHERE id=?', (item_id,)).fetchone()[0])


def main():
    call('/api/presentations', True, 403, origin='https://unrelated.example')
    call('/api/presentations', True, 400, body=b'{"url":"https://unrelated.example"}')
    call('/api/presentations/' + '0'*36, status=404)
    p, path = create()
    call(path + '/submit', True, 409)
    call(path + '/inspect', status=409)
    offered = issue()
    consent = call(path + '/prepare', True)
    assert any(c['offerId'] == offered['id'] for c in consent['candidates'])
    assert consent['requiredClaims'] == FIXTURE['presentation']['requiredClaims']
    assert all('email' not in c['claims'] for c in consent['candidates'])
    call(path + '/submit', True, 400, body=json.dumps({'offerId': offered['id'], 'consent': False, 'claims': FIXTURE['presentation']['requiredClaims']}).encode())
    call(path + '/submit', True, 409, body=json.dumps({'offerId': '0'*36, 'consent': True, 'claims': FIXTURE['presentation']['requiredClaims']}).encode())
    body = json.dumps({'offerId': offered['id'], 'consent': True, 'claims': FIXTURE['presentation']['requiredClaims']}).encode()
    call(path + '/submit', True, 400, body=json.dumps({'offerId': offered['id'], 'consent': True, 'claims': ['name']}).encode())
    assert call(path)['status'] == 'REQUESTED'
    accepted = call(path + '/submit', True, body=body)
    assert accepted['status'] == accepted['coreState'] == 'ACCEPTED'
    assert accepted['receivedClaims'] == {k: FIXTURE['claims'][k] for k in FIXTURE['presentation']['requiredClaims']}
    evidence = call(path + '/inspect')
    assert all(evidence['checks'].values()), evidence['checks']
    assert set(evidence['disclosedClaims']) == set(FIXTURE['presentation']['requiredClaims'])
    assert evidence['undisclosedDigestCount'] == 1
    assert (DATA / 'config/token').read_text().strip() not in json.dumps(evidence)
    call(path + '/submit', True, 409, body=body)
    print('PASS: 同意後に3項目を提示し、Coreが検証。受信原文にもメールアドレスなし。二重操作を拒否')

    item = stored(p['id'])
    query = item['request']['dcql_query']['credentials'][0]['id']
    try:
        core('/api/interaction/v2/presentation-submit', {'interactionId': item['interactionId'],
            'submission': {query: [{'credentialId': offered['credentialId']}]}})
    except ApiError as e:
        print('PASS: Coreも完了済みinteractionへの再送信を拒否 (HTTP ' + str(e.status) + ')')
    else:
        raise AssertionError('Core accepted repeated submission')

    p2, path2 = create()
    call(path2 + '/prepare', True)
    rejected = call(path2 + '/reject', True)
    assert rejected['status'] in ('REJECTED', 'CANCELLED')
    call(path2 + '/submit', True, 409, body=body)
    print('PASS: 提示を中止し、中止した依頼への送信を拒否。Core状態=' + rejected['coreState'])

    # Empty submission is a wallet API validation failure, not a cryptographic
    # missing-claim experiment. Do not count it as verifier claim validation.
    p3, path3 = create()
    call(path3 + '/prepare', True)
    item3 = stored(p3['id'])
    try:
        core('/api/interaction/v2/presentation-submit', {'interactionId': item3['interactionId'], 'submission': {}})
    except ApiError as e:
        print('PASS: Coreが証明を選んでいない送信を拒否 (HTTP ' + str(e.status) + ')')
    else:
        raise AssertionError('Core accepted empty submission')
    for keys in (['email'], ['name', 'email'], list(FIXTURE['claims'])):
        flexible, flexible_path = create(keys)
        dcql_claims = flexible['requestDetails']['dcql_query']['credentials'][0]['claims']
        assert {c['path'][0] for c in dcql_claims} == set(keys)
        consent = call(flexible_path + '/prepare', True)
        assert all(set(c['claims']) == set(keys) for c in consent['candidates'])
        body = json.dumps({'offerId': offered['id'], 'consent': True, 'claims': keys}).encode()
        result = call(flexible_path + '/submit', True, body=body)
        assert result['status'] == 'ACCEPTED'
        assert result['receivedClaims'] == {k: FIXTURE['claims'][k] for k in keys}
        received = call(flexible_path + '/inspect')
        assert all(received['checks'].values())
        assert set(received['disclosedClaims']) == set(keys)
        assert received['undisclosedDigestCount'] == 4 - len(keys)
        print('PASS: Verifierの要求とHolderの選択、受信原文が一致 ' + ','.join(keys))

    # Reuse the chapter 3 adversarial client, isolated from the UI's holder key.
    spec = importlib.util.spec_from_file_location('procivis_cases', Path(__file__).resolve().parents[1] / 'run.py')
    cases = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cases)
    cases.api = core
    for case in cases.CASES['cases']:
        if case['id'] not in ('missing-required-claim', 'wrong-nonce', 'wrong-audience', 'missing-key-binding', 'expired'):
            continue
        result = cases.run_case(case, log_compose=['docker', 'compose', '-f', 'compose.chapter04.yaml'])
        assert result['actualDecision'] == 'REJECT' and result['targetCovered'], result['caseId']
        print('PASS: 検証用クライアントで ' + case['id'] + ' を拒否（' + result['observedCheck'] + '）')
    print('第5回の確認完了。作成した依頼と修了証はローカルに残ります。')


if __name__ == '__main__':
    main()
