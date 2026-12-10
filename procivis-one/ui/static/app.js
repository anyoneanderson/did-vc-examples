'use strict';
const screen = document.querySelector('#screen');
const notice = document.querySelector('#notice');
const errorBox = document.querySelector('#error');
let selected = new URLSearchParams(location.search).get('offer');
const role = location.pathname === '/issuer' ? 'issuer' : location.pathname === '/wallet' || selected ? 'wallet' : 'home';
let offers = [], busy = false, loaded = false, newOffer = null, refreshPending = false;
let identities = {}, identityError = '', inspection = null;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('completion-demo') : null;
const labels = {OFFERED:'受領前', ACCEPTED:'受領済み', CANCELLED:'受け取りを中止', REJECTED:'受領を拒否', EXPIRED:'有効期限切れ', ERROR:'受領エラー', INTERACTION_EXPIRED:'案内の期限切れ'};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => value ? new Date(value).toLocaleString('ja-JP') : '—';
const walletUrl = id => `/wallet${id ? `?offer=${encodeURIComponent(id)}` : ''}`;
const newTab = (href, text, cls = '') => `<a class="${cls}" href="${escape(href)}" target="_blank" rel="noopener">${text}<span class="new-tab">別タブで開く ↗</span></a>`;
const badge = status => `<span class="badge ${status === 'ACCEPTED' ? 'success' : status !== 'OFFERED' ? 'failed' : ''}">${escape(labels[status] || status)}</span>`;
const saved = offer => ['ACCEPTED','EXPIRED'].includes(offer.status);
const status = offer => offer.status === 'ACCEPTED' && offer.expiresAt && Date.parse(offer.expiresAt) <= Date.now() ? 'EXPIRED' : offer.status;
function field(label, value) { return `<div class="field"><dt>${label}</dt><dd>${escape(value ?? '—')}</dd></div>`; }
function certificate(offer) {
  const c = offer.claims;
  return `<article class="certificate" aria-label="修了証の内容"><div class="certificate-top"><p class="issuer">${escape(offer.issuer)}</p><span class="certificate-mark" aria-hidden="true">✓</span></div>
    <h2>安全研修 修了証</h2><p class="course-code">${escape(c.courseId)}</p><p class="name">${escape(c.name)}<span>さん</span></p>
    <dl>${field('研修コード',c.courseId)}${field('修了日',c.completedOn)}${field('メールアドレス',c.email)}
    ${offer.issuedAt ? field('発行日時',date(offer.issuedAt)) : ''}${offer.expiresAt ? field('証明の有効期限',date(offer.expiresAt)) : ''}</dl></article>`;
}
function navigate(id = null) {
  selected = id; inspection = null;
  history.pushState(null,'',walletUrl(id));
  notice.textContent = ''; errorBox.hidden = true; render();
  document.querySelector('#main').focus();
}
function jsonBlock(value) { return `<pre class="json-data"><code>${escape(JSON.stringify(value,null,2))}</code></pre>`; }
function identityCard(kind, data) {
  const issuer = kind === 'issuer';
  if (!data) return `<section class="identity-panel"><h2>${issuer ? '発行者のDIDと公開鍵' : 'ウォレットの識別情報'}</h2><p>${escape(identityError || '最初の発行案内を作成すると、Coreが鍵と識別情報を生成します。')}</p></section>`;
  return `<section class="identity-panel"><h2>${issuer ? '発行者のDIDと公開鍵' : 'ウォレットの識別情報'}</h2><p>${issuer ? 'このDIDの鍵で、研修会社が修了証に署名します。' : 'このウォレットはDIDを使わず、専用の鍵を持っています。修了証には、この公開鍵が関連付けられます。'}</p>
    <dl>${field('DID',data.did || '使用していません（公開鍵で識別）')}${field('公開鍵の形式','ECDSA / P-256')}</dl>
    <details id="identity-${kind}"><summary>公開鍵のJSONを見る</summary><p class="hint">JWKは鍵をJSONで表す形式です。ここには公開鍵だけを表示しています。</p>${jsonBlock(data.publicJwk)}<p class="hint">Core内の鍵ID：<code>${escape(data.keyId)}</code></p></details></section>`;
}
function processRecord(offer) {
  const complete = saved(offer);
  const steps = [
    ['会社が発行案内を作成','POST /api/credential/v1 → /share',true],
    ['ウォレットが案内を読み取り','POST /api/interaction/v1/handle-invitation',offer.prepared],
    ['証明を受領してCoreに保存','POST /api/interaction/v1/issuance-accept',complete]
  ];
  return `<section class="process-record"><h2>ここまでに動いた処理</h2><p class="hint">Coreと教材に保存された状態から表示しています。</p><ol>${steps.map(([label,api,done])=>`<li class="${done ? 'done' : ''}"><span class="step-status">${done ? '完了' : offer.status === 'CANCELLED' ? '中止' : '未実行'}</span><div><strong>${label}</strong><code>${api}</code></div></li>`).join('')}</ol></section>`;
}
function inspectionPanel(offer) {
  if (!inspection || inspection.id !== offer.id) return '';
  const data = inspection.data;
  if (!data) return `<section id="inspection-panel" class="inspection-panel"><h2>保存された証明を読み込んでいます</h2><p>Coreの保有者側データベースから原文を取得しています。</p></section>`;
  const checks = [['issuerSignature','発行者の公開鍵でJWTの署名を確認'],['issuerDidMatches','issと発行者のDIDが一致'],['holderKeyMatches','cnf.jwkとウォレットの公開鍵が一致'],['disclosureDigests','別添えの属性とJWT内のハッシュが一致'],['storedClaimsMatch','復元した属性と券面の内容が一致']];
  return `<section id="inspection-panel" class="inspection-panel"><div class="heading"><div><h2>受け取った証明の中身</h2><p class="hint">Coreに保存されたSD-JWT VC · ${data.byteLength}バイト</p></div><button data-action="close-inspection">閉じる</button></div>
    <p>保存された文字列そのものと、属性を復元した表示用JSONを確認できます。エンコードは暗号化ではなく、文字列から内容を読み取れます。</p>
    <div class="data-columns"><section><h3>エンコードされた原文</h3><p class="hint">署名付きJWTと別添えの属性が、<code>~</code>でつながっています。</p><pre class="raw-data" tabindex="0"><code>${escape(data.raw)}</code></pre></section>
    <section><h3>属性を復元したJSON</h3><p class="hint">署名の対象そのものではありません。JWT本体は下で確認できます。</p>${data.reconstructed ? jsonBlock(data.reconstructed) : '<p>属性のハッシュが一致しないため、復元結果は表示しません。</p>'}</section></div>
    <div class="inspection-checks"><h3>この画面で確認したこと</h3><ul>${checks.map(([key,label])=>`<li><span class="check-result ${data.checks[key] ? 'success' : 'failed'}">${data.checks[key] ? '一致' : '不一致'}</span>${label}</li>`).join('')}</ul><p class="hint">署名とデータの対応を確認しています。有効期限は券面で確認できます。発行者を信用する判断や、失効状態の確認はここには含みません。</p></div>
    <details id="signed-payload"><summary>署名されたJWTのヘッダーと本体</summary><p>氏名などの属性の代わりに、<code>_sd</code>へハッシュが入っています。<code>iss</code>は発行者のDID、<code>cnf.jwk</code>は受講者の公開鍵です。</p><div class="data-columns"><section><h3>ヘッダー</h3>${jsonBlock(data.header)}<h3>署名（Base64url）</h3><pre class="raw-data short"><code>${escape(data.signatureBase64url)}</code></pre></section><section><h3>JWT本体</h3>${jsonBlock(data.payload)}</section></div></details>
    <details id="disclosures"><summary>別添えの属性データ（Disclosure）${data.disclosures.length}件</summary><p>各データは「ランダムな値（salt）、属性名、属性値」の配列です。エンコードされた文字列のSHA-256ハッシュがJWT本体の<code>_sd</code>と対応します。</p>${data.disclosures.map((d,i)=>`<section class="disclosure"><h3>${escape(d.name)} <span class="badge ${d.digestMatches ? 'success' : 'failed'}">${d.digestMatches ? 'ハッシュ一致' : 'ハッシュ不一致'}</span></h3>${jsonBlock(d.decoded)}<details id="disclosure-${i}"><summary>エンコードされた値とハッシュ</summary><pre class="raw-data short"><code>${escape(d.encoded)}</code></pre><p class="mono">SHA-256: ${escape(d.digest)}</p></details></section>`).join('')}<p class="hint">復元されていないハッシュ：${data.undisclosedDigestCount}件</p></details>
    <details id="participants"><summary>この証明の発行者と受講者の識別情報</summary><div class="data-columns">${identityCard('issuer',data.identities.issuer)}${identityCard('holder',data.identities.holder)}</div></details>
    <p class="source-note">取得元：${escape(data.source)}<br>証明ID：<code>${escape(data.credentialId)}</code></p><p class="hint">このデータは提示前のSD-JWT VCです。受講者が提示時に付ける署名（KB-JWT）は、ここにはまだありません。<a href="https://www.rfc-editor.org/rfc/rfc9901.html#section-4" target="_blank" rel="noopener">SD-JWTの形式（RFC 9901）</a></p></section>`;
}
function home() {
  return `<section class="intro"><p class="lesson">DID/VCを、発行する人と受け取る人の両方から体験</p>
    <h1>会社から届く修了証を、<br>自分のウォレットへ。</h1><p>研修会社が証明を発行し、受講者が内容を確認して受け取ります。<br class="desktop-only">発行・受領の後は、採用企業への提示まで試せます。</p></section>
    <div class="role-path"><section class="role-entry company-entry"><span class="step">1 / 発行する人</span><h2>研修会社の発行画面</h2><p class="role-name">Example研修社 · 発行者（Issuer）</p><p>山田花子さんの修了記録から発行案内を作成し、受取リンクを渡します。</p>${newTab('/issuer','発行画面を開く','button primary')}</section>
    <div class="handoff-arrow" aria-hidden="true">→<span>受取リンク</span></div>
    <section class="role-entry person-entry"><span class="step">2 / 受け取る人</span><h2>受講者のウォレット</h2><p class="role-name">山田花子さん · 保有者（Holder）</p><p>届いた案内を開き、修了証の内容を確認して、自分のウォレットに保存します。</p>${newTab('/wallet','ウォレットを開く','button primary')}</section></div>
    <section class="role-entry verifier-entry"><span class="step">3 / 確認する人</span><h2>採用企業の検証画面</h2><p class="role-name">Example採用社 · 検証者（Verifier）</p><p>修了証の提示を依頼し、氏名・研修コード・修了日を確認します。メールアドレスは求めません。</p>${newTab('/verifier','検証画面を開く','button primary')}</section><section class="first-time"><h2>はじめて試すときは</h2><ol><li>発行画面で「発行案内を作成する」を押します。</li><li>表示された受取リンクから、受講者のウォレットを開きます。</li><li>「発行案内を開く」で内容を確認し、「修了証を受け取る」を押します。</li></ol><p>この体験では1人で両方の役割を操作します。2つの画面は同じPCで動き、受け取った証明は再起動後も残ります。</p></section>`;
}
function issuerList() {
  if (!offers.length) return '<div class="empty compact"><p>発行案内はまだありません。上の修了記録から作成してください。</p></div>';
  return `<div class="table-wrap"><table><caption class="sr-only">発行案内と受領状況</caption><thead><tr><th scope="col">受講者 / 研修</th><th scope="col">作成日時</th><th scope="col">受領状況</th><th scope="col">受取リンク</th></tr></thead><tbody>${offers.map(o => `<tr><td><strong>${escape(o.claims.name)}</strong><small>${escape(o.claims.courseId)} · 安全研修</small></td><td>${escape(date(o.createdAt))}</td><td>${badge(status(o))}</td><td>${newTab(walletUrl(o.id),'ウォレットで開く')}</td></tr>`).join('')}</tbody></table></div>`;
}
function issuer() {
  return `<div class="admin-heading"><div><p class="org-label">Example研修社 / 修了証管理</p><h1>修了証の発行</h1></div><span class="operator">発行担当者</span></div>
    <div class="admin-layout"><section class="record"><div class="panel-title"><h2>発行対象の修了記録</h2><span class="badge success">研修修了</span></div><dl>${field('受講者','山田花子')}${field('研修','SEC-101 / 安全研修')}${field('修了日','2026-09-30')}${field('メールアドレス','hanako@example.com')}</dl><p class="record-note">この4項目を修了証に含めます。教材では、本人と修了記録の確認が済んでいる前提です。</p></section>
    <aside class="issue-action"><h2>受講者に修了証を届ける</h2><p>発行案内を作ると、受講者がウォレットで開くためのリンクが表示されます。</p><button class="primary" data-action="create">発行案内を作成する</button><p class="hint">この操作だけでは、受講者のウォレットには保存されません。</p></aside></div>
    ${identityCard('issuer',identities.issuer)}
    ${newOffer ? `<section class="handoff"><h2>受取リンクを用意しました</h2><p>受講者にこのリンクを渡します。このデモでは、リンクを別タブで開いて受講者の操作を試せます。</p><label for="receive-link">受講者用の受取リンク（このPC専用）</label><div class="copy-row"><input id="receive-link" readonly value="${escape(location.origin + walletUrl(newOffer))}"><button data-action="copy">リンクをコピー</button></div><div class="actions">${newTab(walletUrl(newOffer),'受講者のウォレットで開く','button primary')}</div><p class="hint">メールの送信は行いません。</p></section>` : ''}
    <div class="heading history-title"><div><h2>発行案内と受領状況</h2><p class="hint">受講者が受け取ると「受領済み」になります。画面に戻ると状態を更新します。</p></div><button data-action="reload">再読み込み</button></div>${issuerList()}`;
}
function walletList(items, received) {
  return `<ul class="${received ? 'wallet-cards' : 'list'}">${items.map(o => `<li class="${received ? 'wallet-card' : 'row'}"><div><p class="card-issuer">${escape(o.issuer)}</p><h3>安全研修 修了証</h3><p>${received ? escape(o.claims.name) + 'さん · ' + escape(o.claims.courseId) : escape(date(o.createdAt))}</p>${badge(status(o))}</div><button data-action="open" data-id="${o.id}">${received ? '修了証を見る' : '案内を見る'} <span aria-hidden="true">→</span></button></li>`).join('')}</ul>`;
}
function wallet() {
  const received = offers.filter(saved), pending = offers.filter(o => !saved(o));
  return `<div class="wallet-welcome"><div class="avatar" aria-hidden="true">花</div><div><p>山田花子さんの</p><h1>マイウォレット</h1></div><button data-action="reload">再読み込み</button></div><p class="wallet-description">受け取った証明を、手元に。いつでもここから確認できます。</p>
    ${identityCard('holder',identities.holder)}
    <section class="handoff"><h2>採用企業へ修了証を提示する</h2><p>相手と送る情報を確認してから提示できます。</p><a class="button primary" href="/present">提示の依頼を見る</a></section><h2>保存した修了証 <span class="count">${received.length}</span></h2>${received.length ? walletList(received,true) : `<section class="empty"><div class="empty-wallet" aria-hidden="true">✓</div><h3>最初の修了証を受け取りましょう</h3><p>研修会社から届く受取リンクを開くと、<br>修了証の内容を確認して保存できます。</p><a href="/">体験の入口で手順を確認する</a></section>`}
    ${pending.length ? `<h2 class="history-title">研修会社からの案内 <span class="count">${pending.length}</span></h2><p class="hint">このデモでは、会社が作成した案内をここにも表示します。</p>${walletList(pending,false)}` : ''}`;
}
function detail(offer) {
  const current = status(offer);
  return `<button class="back" data-action="back">← マイウォレットへ戻る</button><div class="heading"><div><h1>${saved(offer) ? '保存した修了証' : '修了証の受け取り'}</h1>${badge(current)}</div><button data-action="reload">再読み込み</button></div>
    <div class="document-layout">${certificate(offer)}<aside class="side">${saved(offer) ? `<div class="saved-mark" aria-hidden="true">✓</div><h2>ウォレットに保存しました</h2><p>${current === 'EXPIRED' ? 'この証明は有効期限を過ぎています。内容は引き続き確認できます。' : '画面を閉じても、修了証はこのPCに残ります。'}</p><div class="actions"><button class="primary" data-action="inspect" data-id="${offer.id}">証明の中身を見る</button><button data-action="back">マイウォレットへ戻る</button></div><details class="credential-details"><summary>証明IDを確認</summary><p class="mono">${escape(offer.credentialId)}</p></details>` : offer.status === 'OFFERED' ?
    `<h2>${offer.prepared ? 'あなたの修了証です' : '修了証が届いています'}</h2><p>Example研修社からの修了証です。受け取ると、このPCのウォレットに保存されます。</p><p>氏名やメールアドレスなど、記載された内容を確認してください。</p><div class="actions">${offer.prepared ? `<button class="primary" data-action="accept" data-id="${offer.id}">修了証を受け取る</button><button data-action="reject" data-id="${offer.id}">受け取りをやめる</button>` : `<button class="primary" data-action="prepare" data-id="${offer.id}">発行案内を開く</button>`}</div>` :
    `<h2>${escape(labels[offer.status] || offer.status)}</h2><p>必要な場合は、研修会社に新しい発行案内を依頼してください。</p><a href="/">体験の入口へ戻る</a>`}</aside></div>${processRecord(offer)}${inspectionPanel(offer)}`;
}
function render() {
  const openDetails = [...screen.querySelectorAll('details[open][id]')].map(el=>el.id);
  const focused = document.activeElement;
  const focusKey = screen.contains(focused) ? {id:focused.id, action:focused.dataset.action, item:focused.dataset.id, href:focused.getAttribute('href'), start:focused.selectionStart, end:focused.selectionEnd} : null;
  const offer = offers.find(o => o.id === selected);
  if (role === 'home') screen.innerHTML = home();
  else if (!loaded) screen.innerHTML = `<h1>${role === 'issuer' ? '発行記録' : 'ウォレット'}に接続しています</h1><p>保存したデータを確認します。</p><button data-action="reload">再読み込み</button>`;
  else if (role === 'issuer') screen.innerHTML = issuer();
  else if (selected && !offer) screen.innerHTML = '<h1>発行案内が見つかりません</h1><p>このPCで作成した案内を開いてください。</p><button data-action="back">マイウォレットへ戻る</button>';
  else screen.innerHTML = offer ? detail(offer) : wallet();
  openDetails.forEach(id=>screen.querySelector('#'+CSS.escape(id))?.setAttribute('open',''));
  screen.setAttribute('aria-busy',String(busy));
  screen.querySelectorAll('button').forEach(b => b.disabled = busy);
  if (focusKey) {
    const replacement = [...screen.querySelectorAll('button, a, input')].find(el =>
      focusKey.id ? el.id === focusKey.id : focusKey.action ? el.dataset.action === focusKey.action && el.dataset.id === focusKey.item : focusKey.href && el.getAttribute('href') === focusKey.href);
    replacement?.focus({preventScroll:true});
    if (replacement instanceof HTMLInputElement && focusKey.start !== null) replacement.setSelectionRange(focusKey.start,focusKey.end);
  }
}
async function api(path, post = false) {
  const response = await fetch(path,post ? {method:'POST',headers:{'Content-Type':'application/json','X-Demo-Request':'1'},body:'{}'} : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '処理を完了できませんでした。');
  return data;
}
async function perform(action,id,quiet = false) {
  if (busy) { if (action === 'reload') refreshPending = true; return; }
  busy = true;
  screen.setAttribute('aria-busy','true');
  screen.querySelectorAll('button').forEach(b => b.disabled = true);
  if (!quiet) {
    errorBox.hidden = true; render();
    notice.textContent = {create:'発行案内を作成しています…',prepare:'発行案内を確認しています…',accept:'修了証を受け取り、保存しています…',reject:'受け取りを中止しています…',reload:'保存状態を確認しています…'}[action] || '';
  }
  try {
    let result;
    if (action === 'inspect') {
      inspection = {id,data:null}; render();
      inspection.data = await api(`/api/offers/${id}/inspect`);
    } else if (action === 'create') result = await api('/api/offers',true);
    else if (action !== 'reload' && action !== 'inspect') result = await api(`/api/offers/${id}/${action}`,true);
    if (result) {
      if (action === 'create') newOffer = result.id;
      else { selected = result.id; history.replaceState(null,'',walletUrl(result.id)); }
      channel?.postMessage('changed');
    }
    offers = (await api('/api/state')).offers; loaded = true; errorBox.hidden = true;
    try { identities = await api('/api/identities'); identityError = ''; }
    catch (error) { identityError = error.message; }
    if (!quiet) notice.textContent = {create:'発行案内を作成しました。受取リンクから受講者の操作へ進めます。',prepare:'発行案内を開きました。内容を確認して受け取ってください。',accept:'修了証を受け取り、このPCに保存しました。',reject:'修了証の受け取りを中止しました。',reload:'',inspect:''}[action];
  } catch (error) {
    if (action === 'inspect') inspection = null;
    notice.textContent = ''; errorBox.textContent = error.message; errorBox.hidden = false;
  } finally {
    busy = false; render();
    if (action === 'inspect' && inspection?.data) document.querySelector('#inspection-panel')?.scrollIntoView({block:'start'});
    if (refreshPending) { refreshPending = false; perform('reload',null,true); }
  }
}
async function copyLink() {
  const input = document.querySelector('#receive-link');
  try { await navigator.clipboard.writeText(input.value); notice.textContent = '受取リンクをコピーしました。'; }
  catch { input.focus(); input.select(); notice.textContent = 'リンクを選択しました。コピーして受講者へ渡してください。'; }
}
document.body.dataset.role = role;
document.querySelector('#brand').textContent = {home:'修了証を受け取る体験',issuer:'Example研修社',wallet:'マイウォレット'}[role];
document.querySelector('#brand').href = {home:'/',issuer:'/issuer',wallet:'/wallet'}[role];
document.querySelector('.entrance-link').hidden = role === 'home';
document.title = {home:'修了証を受け取る体験',issuer:'修了証の発行 | Example研修社',wallet:'山田花子さんのマイウォレット'}[role] + ' | 学習用デモ';
screen.addEventListener('click', e => {
  const button = e.target.closest('button[data-action]');
  if (!button || busy) return;
  const {action,id} = button.dataset;
  if (action === 'back') navigate();
  else if (action === 'open') navigate(id);
  else if (action === 'copy') copyLink();
  else if (action === 'close-inspection') { inspection = null; render(); screen.querySelector('[data-action="inspect"]')?.focus(); }
  else perform(action,id);
});
window.addEventListener('popstate',() => { selected = new URLSearchParams(location.search).get('offer'); render(); });
if (role !== 'home') {
  window.addEventListener('focus',() => perform('reload',null,true));
  channel?.addEventListener('message',() => perform('reload',null,true));
  perform('reload');
} else render();
