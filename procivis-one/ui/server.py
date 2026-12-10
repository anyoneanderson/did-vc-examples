#!/usr/bin/env python3
"""Chapter 4: a loopback-only UI for the real Procivis Core wallet APIs."""
import argparse
import base64
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import threading
import urllib.error
import urllib.parse
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
from lab import FIXTURE, ApiError, request
from inspection import InspectionError, inspect_sdjwt, public_key_info
from presentation import PresentationDemo

DATA = ROOT / 'runtime/chapter04'
STATIC = Path(__file__).parent / 'static'
CORE = 'http://localhost:18204'
UI_PORT = 18200


class DemoError(Exception):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status


class WalletDemo:
    def __init__(self, directory=DATA):
        self.directory = directory
        directory.mkdir(parents=True, exist_ok=True)
        directory.chmod(0o700)
        self.db = sqlite3.connect(directory / 'ui.sqlite3', check_same_thread=False)
        (directory / 'ui.sqlite3').chmod(0o600)
        self.db.execute('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)')
        self.db.execute('CREATE TABLE IF NOT EXISTS offers (id TEXT PRIMARY KEY, value TEXT NOT NULL)')
        self.db.commit()
        self.lock = threading.RLock()
        self.presentations = PresentationDemo(self, DemoError)

    def api(self, path, data=None):
        token = (self.directory / 'config/token').read_text().strip()
        return request(CORE + path, data, headers={'Authorization': 'Bearer ' + token})

    def get_setting(self, name):
        row = self.db.execute('SELECT value FROM settings WHERE name=?', (name,)).fetchone()
        return json.loads(row[0]) if row else None

    def remember(self, name, factory):
        value = self.get_setting(name)
        if value is None:
            value = factory()
            with self.db:
                self.db.execute('INSERT INTO settings VALUES (?,?)', (name, json.dumps(value)))
        return value

    def initialize(self):
        # Each completed step is durable; a later failure does not rotate keys.
        for role in ('issuer', 'holder'):
            org = self.remember(role + 'Org', lambda: self.api('/api/organisation/v1', {})['id'])
            key = self.remember(role + 'Key', lambda: self.api('/api/key/v1', {
                'keyParams': {}, 'keyType': 'ECDSA', 'name': role,
                'organisationId': org, 'storageParams': {}, 'storageType': 'INTERNAL'})['id'])
            body = {'name': 'Example研修社' if role == 'issuer' else '山田花子', 'organisationId': org}
            if role == 'holder':
                body['key'] = {'keyId': key}
            else:
                body['did'] = {'method': 'KEY', 'keys': {use: [key] for use in (
                    'authentication', 'assertionMethod', 'keyAgreement',
                    'capabilityInvocation', 'capabilityDelegation')}}
            self.remember(role, lambda: self.api('/api/identifier/v1', body)['id'])
        schema = self.remember('schema', lambda: self.api('/api/credential-schema/v2', {
            'claims': [{'datatype': 'STRING', 'key': key, 'required': True} for key in FIXTURE['claims']],
            'formats': [{'format': 'SD_JWT_VC'}], 'expiration': 86400,
            'allowSuspension': False, 'allowRevocation': False,
            'name': '安全研修 修了証', 'organisationId': self.get_setting('issuerOrg')})['id'])
        self.remember('claimIds', lambda: {c['key']: c['id'] for c in
                      self.api('/api/credential-schema/v2/' + schema)['claims']})

    def save(self, offer):
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO offers VALUES (?,?)',
                            (offer['id'], json.dumps(offer, ensure_ascii=False)))

    def offer(self, offer_id):
        row = self.db.execute('SELECT value FROM offers WHERE id=?', (offer_id,)).fetchone()
        if not row:
            raise DemoError('この発行案内は見つかりません。研修会社の画面で案内を作成してください。', 404)
        return json.loads(row[0])

    def create_offer(self):
        self.initialize()
        claims = self.get_setting('claimIds')
        credential = self.api('/api/credential/v1', {
            'claimValues': [{'claimId': claims[k], 'path': k, 'value': v} for k, v in FIXTURE['claims'].items()],
            'credentialSchemaId': self.get_setting('schema'),
            'protocol': 'OPENID4VCI_FINAL1', 'issuer': self.get_setting('issuer')})['id']
        url = self.api('/api/credential/v1/' + credential + '/share', {})['url']
        offer = {'id': str(uuid.uuid4()), 'issuerCredential': credential, 'offerUrl': url,
                 'createdAt': datetime.now(timezone.utc).isoformat(), 'status': 'OFFERED'}
        self.save(offer)
        return self.public_offer(offer)

    def matching_credential(self, offer):
        # Recover a completed acceptance even if the UI response was lost.
        if offer.get('credentialId'):
            return self.api('/api/credential/v1/' + offer['credentialId'])
        if not offer.get('interactionId'):
            return None
        page = 0
        while True:
            query = urllib.parse.urlencode({'organisationId': self.get_setting('holderOrg'),
                'page': page, 'pageSize': 100, 'roles[]': 'HOLDER'})
            result = self.api('/api/credential/v1?' + query)
            for item in result['values']:
                detail = self.api('/api/credential/v1/' + item['id'])
                if detail.get('interactionId') == offer['interactionId']:
                    offer['credentialId'] = detail['id']
                    self.save(offer)
                    return detail
            if len(result['values']) < 100:
                return None
            page += 1

    def public_offer(self, offer):
        detail = self.matching_credential(offer)
        if detail and detail['state'] in ('ACCEPTED', 'REJECTED', 'EXPIRED', 'ERROR', 'INTERACTION_EXPIRED'):
            offer['status'] = detail['state']
            self.save(offer)
        # Preview comes from the issuer's stored credential; accepted content is
        # read from the holder's copy. Raw bytes are only sent by the explicit
        # inspector endpoint; bearer codes are never returned to the browser.
        source = detail if detail and detail['state'] in ('ACCEPTED', 'EXPIRED') else self.api(
            '/api/credential/v1/' + offer['issuerCredential'])
        return {'id': offer['id'], 'createdAt': offer['createdAt'], 'status': offer['status'],
                'prepared': bool(offer.get('interactionId')), 'issuer': 'Example研修社',
                'claims': {c['path']: c['value'] for c in source['claims']},
                'credentialId': detail['id'] if detail else None,
                'issuedAt': source.get('issuanceDate'), 'expiresAt': source.get('expiresAt')}

    def prepare_offer(self, offer):
        current = self.public_offer(offer)
        if current['status'] != 'OFFERED' or offer.get('interactionId'):
            return current
        # Only URLs produced by this local issuer are stored. Arbitrary URLs
        # from a browser are never passed to handle-invitation.
        invite = self.api('/api/interaction/v1/handle-invitation', {
            'organisationId': self.get_setting('holderOrg'), 'transport': ['HTTP'], 'url': offer['offerUrl']})
        offer['interactionId'] = invite['interactionId']
        self.save(offer)
        return self.public_offer(offer)

    def accept(self, offer):
        current = self.public_offer(offer)
        if current['status'] == 'ACCEPTED':
            return current
        if current['status'] != 'OFFERED':
            raise DemoError('この案内では受け取れません。研修会社の画面で新しい案内を作成してください。')
        if not offer.get('interactionId'):
            raise DemoError('先に発行案内を開いて内容を確認してください。')
        result = self.api('/api/interaction/v1/issuance-accept', {
            'identifierId': self.get_setting('holder'), 'interactionId': offer['interactionId']})
        offer['credentialId'] = (result.get('credentialIds') or [result['id']])[0]
        self.save(offer)
        accepted = self.public_offer(offer)
        if accepted['status'] != 'ACCEPTED':
            raise DemoError('受領はまだ完了していません。「再読み込み」で状態を確認してください。')
        return accepted

    def reject(self, offer):
        current = self.public_offer(offer)
        if current['status'] == 'CANCELLED':
            return current
        if current['status'] != 'OFFERED' or not offer.get('interactionId'):
            raise DemoError('受け取りを中止できる発行案内ではありません。')
        # In v1.87.2 the final-1 invitation has no holder credential until
        # acceptance; issuance-reject returns BR_0004. This is a local UI
        # dismissal, not upstream revocation or invalidation of the offer code.
        offer['status'] = 'CANCELLED'
        self.save(offer)
        return self.public_offer(offer)

    def state(self):
        self.api('/health')
        rows = self.db.execute('SELECT value FROM offers ORDER BY rowid DESC').fetchall()
        return {'offers': [self.public_offer(json.loads(row[0])) for row in rows]}

    def identities(self):
        result = {}
        for role in ('issuer', 'holder'):
            identifier_id = self.get_setting(role)
            if not identifier_id:
                result[role] = None
                continue
            identifier = self.api('/api/identifier/v1/' + identifier_id)
            key = self.api('/api/key/v1/' + self.get_setting(role + 'Key'))
            result[role] = {**public_key_info(key), 'identifierId': identifier_id,
                            'name': identifier['name'], 'type': identifier['type'],
                            'did': identifier.get('did', {}).get('did')}
        return result

    def inspect(self, offer):
        current = self.public_offer(offer)
        if current['status'] not in ('ACCEPTED', 'EXPIRED') or not current['credentialId']:
            raise DemoError('修了証を受け取ってから原文を確認できます。')
        identities = self.identities()
        # The fixed Core REST API does not export stored credential bytes.
        # Read ONLY this holder credential blob; never query key storage.
        credential_id = str(uuid.UUID(current['credentialId']))
        holder_id = str(uuid.UUID(self.get_setting('holder')))
        query = ("SELECT encode(b.value, 'base64') FROM blob_storage b "
                 "JOIN credential c ON c.credential_blob_id=b.id "
                 f"WHERE c.id='{credential_id}' AND c.holder_identifier_id='{holder_id}' "
                 "AND c.role='HOLDER' AND c.deleted_at IS NULL AND b.type='CREDENTIAL' "
                 "AND octet_length(b.value)<=131072;")
        try:
            output = subprocess.run(
                ['docker', 'compose', '-f', 'compose.chapter04.yaml', 'exec', '-T',
                 '-e', 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000',
                 'database', 'psql', '-X', '-U', 'core', '-d', 'core', '-At', '-c', query],
                cwd=ROOT, capture_output=True, text=True, timeout=15, check=True)
        except (OSError, subprocess.SubprocessError):
            raise DemoError('保存済み証明を読み取れません。Dockerと第4回のデータベースの起動状態を確認してください。', 503) from None
        if not output.stdout.strip():
            raise DemoError('この受領済み証明の原文を取得できませんでした。', 404)
        raw = base64.b64decode(output.stdout).decode('utf-8')
        result = inspect_sdjwt(raw, identities['issuer'], identities['holder'])
        reconstructed = result['reconstructed']
        result['checks']['storedClaimsMatch'] = reconstructed is not None and all(
            reconstructed.get(k) == v for k, v in current['claims'].items())
        return {**result, 'credentialId': credential_id, 'identities': identities,
                'source': 'Procivis One Core v1.87.2 / holder credential_blob',
                'protocol': 'OPENID4VCI_FINAL1'}


class Handler(BaseHTTPRequestHandler):
    server_version = 'LocalCredentialDemo/1'

    def log_message(self, *_):
        pass  # Never log incoming URLs or response bodies.

    def send(self, code, payload, content_type='application/json; charset=utf-8'):
        body = json.dumps(payload, ensure_ascii=False).encode() if isinstance(payload, dict) else payload
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers()
        self.wfile.write(body)

    def dispatch(self, post=False):
        hosts = {f'localhost:{UI_PORT}', f'127.0.0.1:{UI_PORT}'}
        try:
            path = urllib.parse.urlsplit(self.path).path
            body = {}
            if self.headers.get('Host') not in hosts:
                raise DemoError('localhostから開いてください。', 403)
            if post:
                if (self.headers.get('Origin') not in {'http://' + h for h in hosts}
                        or self.headers.get('X-Demo-Request') != '1'
                        or self.headers.get('Content-Type') != 'application/json'):
                    raise DemoError('この画面から操作してください。', 403)
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 1024:
                    raise DemoError('リクエストの形式が正しくありません。', 400)
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict):
                    raise DemoError('リクエストの形式が正しくありません。', 400)
                if body and path != '/api/presentations' and not re.fullmatch(r'/api/presentations/[a-f0-9-]{36}/submit', path):
                    raise DemoError('この教材は固定の架空データを使います。', 400)
            if path == '/favicon.ico' and not post:
                return self.send(204, b'')
            assets = {'/': ('index.html', 'text/html; charset=utf-8'),
                      '/issuer': ('index.html', 'text/html; charset=utf-8'),
                      '/wallet': ('index.html', 'text/html; charset=utf-8'),
                      '/verifier': ('presentation.html', 'text/html; charset=utf-8'),
                      '/present': ('presentation.html', 'text/html; charset=utf-8'),
                      '/presentation.js': ('presentation.js', 'text/javascript; charset=utf-8'),
                      '/app.js': ('app.js', 'text/javascript; charset=utf-8'),
                      '/style.css': ('style.css', 'text/css; charset=utf-8')}
            if not post and path in assets:
                name, kind = assets[path]
                return self.send(200, (STATIC / name).read_bytes(), kind)
            with self.server.demo.lock:
                demo = self.server.demo
                presentations = demo.presentations
                if path == '/api/presentations':
                    return self.send(201 if post else 200,
                                     presentations.create(body) if post else presentations.state())
                presentation_match = re.fullmatch(r'/api/presentations/([a-f0-9-]{36})(?:/(prepare|submit|reject|inspect))?', path)
                if presentation_match:
                    item = presentations.get(presentation_match[1])
                    action = presentation_match[2]
                    if not post and not action:
                        return self.send(200, presentations.consent(item))
                    if not post and action == 'inspect':
                        return self.send(200, presentations.inspect(item))
                    if post and action == 'submit':
                        return self.send(200, presentations.submit(item, body))
                    if post and action in ('prepare', 'reject'):
                        return self.send(200, getattr(presentations, action)(item))
                if path == '/api/state' and not post:
                    return self.send(200, demo.state())
                if path == '/api/identities' and not post:
                    return self.send(200, demo.identities())
                if path == '/api/offers' and post:
                    return self.send(201, demo.create_offer())
                match = re.fullmatch(r'/api/offers/([a-f0-9-]{36})(?:/(prepare|accept|reject|inspect))?', path)
                if match:
                    offer = demo.offer(match[1])
                    if not post and not match[2]:
                        return self.send(200, demo.public_offer(offer))
                    if not post and match[2] == 'inspect':
                        return self.send(200, demo.inspect(offer))
                    if post and match[2] in ('prepare', 'accept', 'reject'):
                        fn = {'prepare': demo.prepare_offer, 'accept': demo.accept, 'reject': demo.reject}[match[2]]
                        return self.send(200, fn(offer))
                raise DemoError('ページが見つかりません。', 404)
        except DemoError as error:
            self.send(error.status, {'error': str(error)})
        except InspectionError as error:
            self.send(422, {'error': str(error)})
        except (ValueError, json.JSONDecodeError):
            self.send(400, {'error': 'リクエストの形式が正しくありません。'})
        except ApiError as error:
            self.send(502, {'error': f'Coreが処理を完了できませんでした（HTTP {error.status}）。再読み込みで状態を確認してください。提示のエラーは採用企業の画面で新しい依頼を作成し、受領のエラーは新しい発行案内でお試しください。'})
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            self.send(503, {'error': 'Coreに接続できません。起動状態を確認し、「再読み込み」を押してください。'})
        except FileNotFoundError:
            self.send(503, {'error': '初期設定がありません。READMEの準備コマンドを実行してください。'})
        except Exception as error:
            print(f'UI request failed: {type(error).__name__}', file=sys.stderr)
            self.send(500, {'error': '画面の処理に失敗しました。再読み込みして状態を確認してください。'})

    def do_GET(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch(post=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    if args.prepare:
        from prepare import procivis
        DATA.mkdir(parents=True, exist_ok=True)
        DATA.chmod(0o700)
        config = DATA / 'config'
        if (DATA / 'postgres/18').exists() and not (config / 'ready').exists():
            parser.error('Database exists but configuration is missing. Restore config with its original encryption keys; do not regenerate keys.')
        config.mkdir(exist_ok=True)
        # The outer chapter04 directory is private on the host. Core runs as
        # UID 1000 and needs to traverse this read-only mount inside Docker.
        config.chmod(0o755)
        # Public upstream source/config files must remain readable by UID 1000
        # after Docker COPY. Secret files already have explicit permissions,
        # and the outer DATA directory remains private.
        previous_mask = os.umask(0o022)
        try:
            procivis(DATA / 'config', 18204)
        finally:
            os.umask(previous_mask)
        print('Prepared chapter 4. Configuration is saved under ignored runtime/chapter04/.')
        return
    if not (DATA / 'config/ready').exists():
        parser.error('Run with --prepare first, then start compose.chapter04.yaml.')
    # Bind before opening SQLite so a second UI process cannot serve the same store.
    server = ThreadingHTTPServer(('127.0.0.1', UI_PORT), Handler)
    server.demo = WalletDemo()
    print(f'受領画面: http://localhost:{UI_PORT}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        server.demo.db.close()


if __name__ == '__main__':
    main()
