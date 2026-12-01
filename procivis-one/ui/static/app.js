'use strict';
const screen = document.querySelector('#screen');
const notice = document.querySelector('#notice');
const errorBox = document.querySelector('#error');
let selected = new URLSearchParams(location.search).get('offer');
const role = location.pathname === '/issuer' ? 'issuer' : location.pathname === '/wallet' || selected ? 'wallet' : 'home';
let offers = [], busy = false, loaded = false, newOffer = null, refreshPending = false;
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
  selected = id;
  history.pushState(null,'',walletUrl(id));
  notice.textContent = ''; errorBox.hidden = true; render();
  document.querySelector('#main').focus();
}
function home() {
  return `<section class="intro"><p class="lesson">DID/VCを、発行する人と受け取る人の両方から体験</p>
    <h1>会社から届く修了証を、<br>自分のウォレットへ。</h1><p>研修会社が証明を発行し、受講者が内容を確認して受け取ります。<br class="desktop-only">2つの画面を開いて、証明が手元に届くまでを試してみましょう。</p></section>
    <div class="role-path"><section class="role-entry company-entry"><span class="step">1 / 発行する人</span><h2>研修会社の発行画面</h2><p class="role-name">Example研修社 · 発行者（Issuer）</p><p>山田花子さんの修了記録から発行案内を作成し、受取リンクを渡します。</p>${newTab('/issuer','発行画面を開く','button primary')}</section>
    <div class="handoff-arrow" aria-hidden="true">→<span>受取リンク</span></div>
    <section class="role-entry person-entry"><span class="step">2 / 受け取る人</span><h2>受講者のウォレット</h2><p class="role-name">山田花子さん · 保有者（Holder）</p><p>届いた案内を開き、修了証の内容を確認して、自分のウォレットに保存します。</p>${newTab('/wallet','ウォレットを開く','button primary')}</section></div>
    <section class="first-time"><h2>はじめて試すときは</h2><ol><li>発行画面で「発行案内を作成する」を押します。</li><li>表示された受取リンクから、受講者のウォレットを開きます。</li><li>「発行案内を開く」で内容を確認し、「修了証を受け取る」を押します。</li></ol><p>この体験では1人で両方の役割を操作します。2つの画面は同じPCで動き、受け取った証明は再起動後も残ります。</p></section>`;
}
function issuerList() {
  if (!offers.length) return '<div class="empty compact"><p>発行案内はまだありません。上の修了記録から作成してください。</p></div>';
  return `<div class="table-wrap"><table><caption class="sr-only">発行案内と受領状況</caption><thead><tr><th scope="col">受講者 / 研修</th><th scope="col">作成日時</th><th scope="col">受領状況</th><th scope="col">受取リンク</th></tr></thead><tbody>${offers.map(o => `<tr><td><strong>${escape(o.claims.name)}</strong><small>${escape(o.claims.courseId)} · 安全研修</small></td><td>${escape(date(o.createdAt))}</td><td>${badge(status(o))}</td><td>${newTab(walletUrl(o.id),'ウォレットで開く')}</td></tr>`).join('')}</tbody></table></div>`;
}
function issuer() {
  return `<div class="admin-heading"><div><p class="org-label">Example研修社 / 修了証管理</p><h1>修了証の発行</h1></div><span class="operator">発行担当者</span></div>
    <div class="admin-layout"><section class="record"><div class="panel-title"><h2>発行対象の修了記録</h2><span class="badge success">研修修了</span></div><dl>${field('受講者','山田花子')}${field('研修','SEC-101 / 安全研修')}${field('修了日','2026-09-30')}${field('メールアドレス','hanako@example.com')}</dl><p class="record-note">この4項目を修了証に含めます。教材では、本人と修了記録の確認が済んでいる前提です。</p></section>
    <aside class="issue-action"><h2>受講者に修了証を届ける</h2><p>発行案内を作ると、受講者がウォレットで開くためのリンクが表示されます。</p><button class="primary" data-action="create">発行案内を作成する</button><p class="hint">この操作だけでは、受講者のウォレットには保存されません。</p></aside></div>
    ${newOffer ? `<section class="handoff"><h2>受取リンクを用意しました</h2><p>受講者にこのリンクを渡します。このデモでは、リンクを別タブで開いて受講者の操作を試せます。</p><label for="receive-link">受講者用の受取リンク（このPC専用）</label><div class="copy-row"><input id="receive-link" readonly value="${escape(location.origin + walletUrl(newOffer))}"><button data-action="copy">リンクをコピー</button></div><div class="actions">${newTab(walletUrl(newOffer),'受講者のウォレットで開く','button primary')}</div><p class="hint">メールの送信は行いません。</p></section>` : ''}
    <div class="heading history-title"><div><h2>発行案内と受領状況</h2><p class="hint">受講者が受け取ると「受領済み」になります。画面に戻ると状態を更新します。</p></div><button data-action="reload">再読み込み</button></div>${issuerList()}`;
}
function walletList(items, received) {
  return `<ul class="${received ? 'wallet-cards' : 'list'}">${items.map(o => `<li class="${received ? 'wallet-card' : 'row'}"><div><p class="card-issuer">${escape(o.issuer)}</p><h3>安全研修 修了証</h3><p>${received ? escape(o.claims.name) + 'さん · ' + escape(o.claims.courseId) : escape(date(o.createdAt))}</p>${badge(status(o))}</div><button data-action="open" data-id="${o.id}">${received ? '修了証を見る' : '案内を見る'} <span aria-hidden="true">→</span></button></li>`).join('')}</ul>`;
}
function wallet() {
  const received = offers.filter(saved), pending = offers.filter(o => !saved(o));
  return `<div class="wallet-welcome"><div class="avatar" aria-hidden="true">花</div><div><p>山田花子さんの</p><h1>マイウォレット</h1></div><button data-action="reload">再読み込み</button></div><p class="wallet-description">受け取った証明を、手元に。いつでもここから確認できます。</p>
    <h2>保存した修了証 <span class="count">${received.length}</span></h2>${received.length ? walletList(received,true) : `<section class="empty"><div class="empty-wallet" aria-hidden="true">✓</div><h3>最初の修了証を受け取りましょう</h3><p>研修会社から届く受取リンクを開くと、<br>修了証の内容を確認して保存できます。</p><a href="/">体験の入口で手順を確認する</a></section>`}
    ${pending.length ? `<h2 class="history-title">研修会社からの案内 <span class="count">${pending.length}</span></h2><p class="hint">このデモでは、会社が作成した案内をここにも表示します。</p>${walletList(pending,false)}` : ''}`;
}
function detail(offer) {
  const current = status(offer);
  return `<button class="back" data-action="back">← マイウォレットへ戻る</button><div class="heading"><div><h1>${saved(offer) ? '保存した修了証' : '修了証の受け取り'}</h1>${badge(current)}</div><button data-action="reload">再読み込み</button></div>
    <div class="document-layout">${certificate(offer)}<aside class="side">${saved(offer) ? `<div class="saved-mark" aria-hidden="true">✓</div><h2>ウォレットに保存しました</h2><p>${current === 'EXPIRED' ? 'この証明は有効期限を過ぎています。内容は引き続き確認できます。' : '画面を閉じても、修了証はこのPCに残ります。'}</p><button data-action="back">マイウォレットへ戻る</button><details class="credential-details"><summary>証明IDを確認</summary><p class="mono">${escape(offer.credentialId)}</p></details>` : offer.status === 'OFFERED' ?
    `<h2>${offer.prepared ? 'あなたの修了証です' : '修了証が届いています'}</h2><p>Example研修社からの修了証です。受け取ると、このPCのウォレットに保存されます。</p><p>氏名やメールアドレスなど、記載された内容を確認してください。</p><div class="actions">${offer.prepared ? `<button class="primary" data-action="accept" data-id="${offer.id}">修了証を受け取る</button><button data-action="reject" data-id="${offer.id}">受け取りをやめる</button>` : `<button class="primary" data-action="prepare" data-id="${offer.id}">発行案内を開く</button>`}</div>` :
    `<h2>${escape(labels[offer.status] || offer.status)}</h2><p>必要な場合は、研修会社に新しい発行案内を依頼してください。</p><a href="/">体験の入口へ戻る</a>`}</aside></div>`;
}
function render() {
  const focused = document.activeElement;
  const focusKey = screen.contains(focused) ? {id:focused.id, action:focused.dataset.action, item:focused.dataset.id, href:focused.getAttribute('href'), start:focused.selectionStart, end:focused.selectionEnd} : null;
  const offer = offers.find(o => o.id === selected);
  if (role === 'home') screen.innerHTML = home();
  else if (!loaded) screen.innerHTML = `<h1>${role === 'issuer' ? '発行記録' : 'ウォレット'}に接続しています</h1><p>保存したデータを確認します。</p><button data-action="reload">再読み込み</button>`;
  else if (role === 'issuer') screen.innerHTML = issuer();
  else if (selected && !offer) screen.innerHTML = '<h1>発行案内が見つかりません</h1><p>このPCで作成した案内を開いてください。</p><button data-action="back">マイウォレットへ戻る</button>';
  else screen.innerHTML = offer ? detail(offer) : wallet();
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
    if (action === 'create') result = await api('/api/offers',true);
    else if (action !== 'reload') result = await api(`/api/offers/${id}/${action}`,true);
    if (result) {
      if (action === 'create') newOffer = result.id;
      else { selected = result.id; history.replaceState(null,'',walletUrl(result.id)); }
      channel?.postMessage('changed');
    }
    offers = (await api('/api/state')).offers; loaded = true; errorBox.hidden = true;
    if (!quiet) notice.textContent = {create:'発行案内を作成しました。受取リンクから受講者の操作へ進めます。',prepare:'発行案内を開きました。内容を確認して受け取ってください。',accept:'修了証を受け取り、このPCに保存しました。',reject:'修了証の受け取りを中止しました。',reload:''}[action];
  } catch (error) {
    notice.textContent = ''; errorBox.textContent = error.message; errorBox.hidden = false;
  } finally {
    busy = false; render();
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
  else perform(action,id);
});
window.addEventListener('popstate',() => { selected = new URLSearchParams(location.search).get('offer'); render(); });
if (role !== 'home') {
  window.addEventListener('focus',() => perform('reload',null,true));
  channel?.addEventListener('message',() => perform('reload',null,true));
  perform('reload');
} else render();
