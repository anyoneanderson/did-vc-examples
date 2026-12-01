'use strict';
const screen = document.querySelector('#screen');
const notice = document.querySelector('#notice');
const errorBox = document.querySelector('#error');
let offers = [];
let role = 'wallet';
let selected = new URLSearchParams(location.search).get('offer');
let busy = false;
let loaded = false;
const labels = {OFFERED: '受領前', ACCEPTED: '受領済み', CANCELLED: '受け取りを中止', REJECTED: '受領を拒否',
  EXPIRED: '有効期限切れ', ERROR: '受領エラー', INTERACTION_EXPIRED: '案内の期限切れ'};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => value ? new Date(value).toLocaleString('ja-JP') : '—';
const badge = status => `<span class="badge ${status === 'ACCEPTED' ? 'success' : status !== 'OFFERED' ? 'failed' : ''}">${escape(labels[status] || status)}</span>`;
function field(label, value) { return `<div class="field"><dt>${label}</dt><dd>${escape(value ?? '—')}</dd></div>`; }
function expired(offer) {
  return offer.status === 'ACCEPTED' && offer.expiresAt && Date.parse(offer.expiresAt) <= Date.now();
}
function certificate(offer) {
  const c = offer.claims;
  return `<article class="certificate" aria-label="修了証の内容"><p class="issuer">${escape(offer.issuer)}</p>
    <h2>安全研修 修了証</h2><p>SEC-101</p><p class="name">${escape(c.name)}<span>さん</span></p>
    <dl>${field('研修コード', c.courseId)}${field('修了日', c.completedOn)}${field('メールアドレス', c.email)}
    ${offer.issuedAt ? field('発行日時', date(offer.issuedAt)) : ''}${offer.expiresAt ? field('証明の有効期限', date(offer.expiresAt)) : ''}</dl></article>`;
}
function navigate(nextRole, id = null) {
  role = nextRole; selected = id;
  history.replaceState(null, '', id ? `/?offer=${encodeURIComponent(id)}` : '/');
  notice.textContent = ''; errorBox.hidden = true;
  render();
}
function render() {
  document.querySelector('#wallet-tab').toggleAttribute('aria-current', role === 'wallet');
  document.querySelector('#issuer-tab').toggleAttribute('aria-current', role === 'issuer');
  document.querySelectorAll('.navigation [aria-current]').forEach(el => el.setAttribute('aria-current', 'page'));
  const offer = offers.find(o => o.id === selected);
  if (!loaded) {
    screen.innerHTML = '<h1>ウォレットに接続しています</h1><p>保存した修了証を確認します。</p><button data-action="reload">再読み込み</button>';
  } else if (selected && !offer) {
    screen.innerHTML = '<h1>発行案内が見つかりません</h1><p>このPCで作成した案内を開いてください。</p><button data-action="back">ウォレットへ戻る</button>';
  } else if (offer) {
    const saved = ['ACCEPTED', 'EXPIRED'].includes(offer.status);
    const status = expired(offer) ? 'EXPIRED' : offer.status;
    screen.innerHTML = `<button class="back" data-action="back">← ウォレットへ戻る</button>
      <div class="heading"><div><h1>${saved ? '保存した修了証' : '修了証の受け取り'}</h1>${badge(status)}</div><button data-action="reload">再読み込み</button></div>
      <div class="document-layout">${certificate(offer)}<aside class="side">
      ${saved ? `<h2>このPCに保存されています</h2><p>${status === 'EXPIRED' ? 'この証明は有効期限を過ぎています。内容は引き続き確認できます。' : '受け取った修了証は、画面を閉じても残ります。'}</p>
      <p>証明ID</p><p class="mono">${escape(offer.credentialId)}</p><div class="actions"><button data-action="back">ウォレットへ戻る</button></div>` : offer.status === 'OFFERED' ?
      `<h2>内容を確認してください</h2><p>Example研修社からの修了証です。受け取ると、このPCのウォレットに保存されます。</p><p>メールアドレスも修了証に含まれています。受領する内容を確認してから操作してください。</p><div class="actions">
        ${offer.prepared ? `<button class="primary" data-action="accept" data-id="${offer.id}">修了証を受け取る</button><button data-action="reject" data-id="${offer.id}">受け取りをやめる</button>` : `<button class="primary" data-action="prepare" data-id="${offer.id}">発行案内を開く</button>`}</div>` :
      `<h2>${escape(labels[offer.status] || offer.status)}</h2><p>必要な場合は、研修会社の画面で新しい発行案内を作成してください。</p><button data-action="issuer">研修会社の発行画面へ</button>`}</aside></div>`;
  } else if (role === 'issuer') {
    const preview = {claims: {name:'山田花子',courseId:'SEC-101',completedOn:'2026-09-30',email:'hanako@example.com'},issuer:'Example研修社'};
    screen.innerHTML = `<div class="heading"><div><h1>修了証の発行</h1><p class="subtitle">Example研修社 / 架空の研修修了データ</p></div><button data-action="reload">再読み込み</button></div>
    <div class="document-layout">${certificate(preview)}<aside class="side"><h2>受講者へ発行案内を渡す</h2><p>この修了データで発行案内を作成します。受講者の画面で内容を確認してから、修了証を受け取れます。</p>
    <div class="actions"><button class="primary" data-action="create">発行案内を作成する</button></div></aside></div>
    <h2 class="history-title">作成した発行案内</h2>${list(offers, true)}`;
  } else {
    const received = offers.filter(o => ['ACCEPTED','EXPIRED'].includes(o.status));
    const pending = offers.filter(o => !['ACCEPTED','EXPIRED'].includes(o.status));
    screen.innerHTML = `<div class="heading"><div><h1>山田花子さんのウォレット</h1><p class="subtitle">受け取った修了証を、ここで確認できます。</p></div><button data-action="reload">再読み込み</button></div>
    ${received.length ? `<h2>保存した修了証</h2>${list(received)}` : `<section class="empty"><h2>まだ修了証を受け取っていません</h2><p>研修会社の画面で発行案内を作成すると、受け取りを試せます。</p><button data-action="issuer">研修会社の発行画面へ</button></section>`}
    ${pending.length ? `<h2 class="history-title">発行案内</h2>${list(pending)}` : ''}`;
  }
  screen.setAttribute('aria-busy', String(busy));
  document.querySelectorAll('button').forEach(b => b.disabled = busy);
}
function list(items, issuer = false) {
  if (!items.length) return '<p class="subtitle">発行案内はまだありません。</p>';
  return `<ul class="list">${items.map(o => `<li class="row"><div><h3>安全研修 修了証</h3><p>${escape(date(o.createdAt))}</p>${badge(expired(o) ? 'EXPIRED' : o.status)}</div>
    <button data-action="open" data-id="${o.id}">${issuer ? '受講者の画面へ' : ['ACCEPTED','EXPIRED'].includes(o.status) ? '修了証を見る' : '案内を見る'}</button></li>`).join('')}</ul>`;
}
async function api(path, post = false) {
  const response = await fetch(path, post ? {method:'POST',headers:{'Content-Type':'application/json','X-Demo-Request':'1'},body:'{}'} : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '処理を完了できませんでした。');
  return data;
}
async function perform(action, id) {
  if (busy) return;
  errorBox.hidden = true; notice.textContent = ''; busy = true; render();
  const progress = {create:'発行案内を作成しています…',prepare:'発行案内を確認しています…',accept:'修了証を受け取り、保存しています…',reject:'受け取りを中止しています…',reload:'保存状態を確認しています…'};
  notice.textContent = progress[action] || '';
  try {
    let result;
    if (action === 'create') result = await api('/api/offers', true);
    else if (action !== 'reload') result = await api(`/api/offers/${id}/${action}`, true);
    offers = (await api('/api/state')).offers;
    loaded = true;
    if (result) { role = 'wallet'; selected = result.id; history.replaceState(null, '', `/?offer=${result.id}`); }
    notice.textContent = {create:'発行案内を作成しました。受講者の画面に切り替えました。',prepare:'発行案内を開きました。内容を確認して受け取ってください。',accept:'修了証を受け取り、このPCに保存しました。',reject:'修了証の受け取りを中止しました。',reload:''}[action];
  } catch (error) {
    notice.textContent = '';
    errorBox.textContent = error.message; errorBox.hidden = false;
  } finally {
    busy = false; render();
  }
}
document.querySelector('#wallet-tab').addEventListener('click', () => navigate('wallet'));
document.querySelector('#issuer-tab').addEventListener('click', () => navigate('issuer'));
screen.addEventListener('click', e => {
  const button = e.target.closest('button[data-action]');
  if (!button || busy) return;
  const {action, id} = button.dataset;
  if (action === 'issuer') navigate('issuer');
  else if (action === 'back') navigate('wallet');
  else if (action === 'open') navigate('wallet', id);
  else perform(action, id);
});
perform('reload');
