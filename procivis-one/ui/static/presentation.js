'use strict';
const screen = document.querySelector('#screen'), notice = document.querySelector('#notice'), errorBox = document.querySelector('#error');
const verifier = location.pathname === '/verifier';
const labels = {name:'氏名',courseId:'研修コード',completedOn:'修了日',email:'メールアドレス'};
const claimNames = keys => keys.map(k=>labels[k]).join('・');
let requestDraft = new Set(['name','courseId','completedOn']), disclosureDraft = new Set(), chosenOffer = null;
const states = {REQUESTED:'提示待ち',ACCEPTED:'検証成功',CANCELLED:'提示を中止',REJECTED:'提示を拒否',ERROR:'検証エラー',EXPIRED:'依頼の期限切れ',RETRACTED:'依頼を取り下げ済み'};
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => value ? new Date(value).toLocaleString('ja-JP') : '—';
const pretty = value => `<pre class="json-data"><code>${esc(JSON.stringify(value,null,2))}</code></pre>`;
const link = (href,label,cls='') => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener">${label}<span class="new-tab">別タブで開く ↗</span></a>`;
const badge = item => `<span class="badge ${item.status === 'ACCEPTED' ? 'success' : item.status !== 'REQUESTED' ? 'failed' : ''}">${esc(states[item.status] || item.status)}</span>`;
let selected = new URLSearchParams(location.search).get('request'), items = [], current = null, evidence = null, busy = false, ready = false;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('completion-demo') : null;
function fields(values) { return `<dl>${Object.entries(values).map(([k,v])=>`<div class="field"><dt>${esc(labels[k] || k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`; }
function list() {
  if (!items.length) return `<section class="empty compact"><h2>提示の依頼はまだありません</h2><p>${verifier ? '上のボタンから、研修修了証の提示を依頼してください。' : '採用企業が作成した依頼のリンクを開いてください。'}</p></section>`;
  return `<div class="table-wrap"><table><caption class="sr-only">提示依頼の一覧</caption><thead><tr><th>作成日時</th><th>依頼内容</th><th>状態</th><th>操作</th></tr></thead><tbody>${items.map(i=>`<tr><td>${esc(date(i.createdAt))}</td><td>安全研修の修了確認<small>${esc(claimNames(i.requiredClaims))}</small></td><td>${badge(i)}</td><td><button data-action="open" data-id="${i.id}">${verifier ? '詳細を見る' : '依頼を見る'}</button></td></tr>`).join('')}</tbody></table></div>`;
}
function home() {
  return verifier ? `<div class="admin-heading"><div><p class="org-label">Example採用社 / 応募書類の確認</p><h1>研修修了証の確認</h1></div><span class="operator">採用担当者</span></div>
  <form id="request-form" class="admin-layout"><section class="record"><fieldset class="claim-fieldset"><legend>応募者に提示してもらう情報</legend><p>修了証の4項目から、必要な情報を選んでください。</p>${Object.entries(labels).map(([k,label])=>`<label class="claim-choice"><input type="checkbox" name="requested" value="${k}" ${requestDraft.has(k)?'checked':''}><span>${label}</span></label>`).join('')}</fieldset><p class="privacy-note" id="request-summary" aria-live="polite"></p></section><aside class="issue-action"><h2>選んだ項目で依頼する</h2><p>選んだ項目は、この依頼の必須項目になります。受講者は提示するか中止するかを決められます。</p><button class="primary" type="submit">提示の依頼を作成する</button></aside></form>
  <div class="heading history-title"><h2>依頼と検証結果</h2><button data-action="reload">再読み込み</button></div>${list()}` :
  `<div class="wallet-welcome"><div class="avatar" aria-hidden="true">花</div><div><p>山田花子さんの</p><h1>提示の依頼</h1></div><button data-action="reload">再読み込み</button></div><p><a href="/wallet">保存した修了証へ戻る</a></p><p>提示先と送る情報を確認してから、修了証を提示できます。</p>${list()}`;
}
function requestDetails(i) {
  return `<details class="identity-panel" id="request-data"><summary>提示要求と検証者の識別情報</summary><p>この依頼は教材内のExample採用社が作成しています。企業の実在性を認定する表示ではありません。</p><p class="mono">検証者DID：${esc(i.verifierDid)}</p><p>DCQLは、求める証明や項目を記述するJSONです。以下はCoreが作成した要求の抜粋です。</p>${pretty(i.requestDetails)}<p class="hint">OpenID4VP 1.0 / dc+sd-jwt / direct_post.jwt。秘密鍵と管理APIのトークンは表示しません。</p></details>`;
}
function evidencePanel() {
  if (!evidence) return '';
  const names = {issuerSignature:'発行者の署名',disclosureDigests:'開示した値のハッシュ',issuerDidMatches:'教材の発行者DIDとの一致',holderKeyMatches:'教材の受講者公開鍵との一致',requiredClaimsOnly:'受信した開示項目が要求した項目と一致すること',unrequestedClaimsAbsent:'要求していない項目がJWT本体と開示項目にないこと',nonceMatches:'今回の要求のnonceとの一致',audienceMatches:'今回の提示先との一致',sdHashMatches:'提示データとKey Binding JWTのハッシュの一致'};
  return `<section class="inspection-panel" id="received-data"><h2>採用企業が受信したデータ</h2><p>${esc(evidence.source)}</p><p>未開示の属性に対応するハッシュは${evidence.undisclosedDigestCount}個残っています。値を送らなくても、発行者や公開鍵、有効期限などの検証情報は届きます。</p>
  <h3>開示された項目</h3>${pretty(evidence.disclosedClaims)}<h3>保存データを読み取って確認した結果</h3><ul class="check-list">${Object.entries(evidence.checks).map(([k,v])=>`<li>${v ? '✓' : '×'} ${esc(names[k] || k)}：${v ? '一致・確認済み' : '不一致'}</li>`).join('')}</ul><p class="hint">この一覧は教材の補助検査です。提示のプロトコル検証はCoreが行っています。</p>
  <details><summary>提示したSD-JWT VCの原文</summary><pre class="json-data raw-token"><code>${esc(evidence.raw)}</code></pre></details><details><summary>発行者が署名したJWTの本体</summary>${pretty(evidence.issuerPayload)}</details><details><summary>受講者のKey Binding JWT</summary><p>今回の提示先とnonce、提示データのハッシュを含む、受講者の鍵で署名されたデータです。</p>${pretty(evidence.keyBinding)}</details></section>`;
}
function detail(i) {
  let action;
  if (verifier) {
    action = i.status === 'REQUESTED' ? `<section class="handoff"><h2>応募者に渡すリンク</h2><label for="request-link">このPCで開く提示依頼</label><div class="copy-row"><input id="request-link" readonly value="${esc(location.origin+'/present?request='+i.id)}"><button data-action="copy">リンクをコピー</button></div><div class="actions">${link('/present?request='+i.id,'受講者のウォレットで開く','button primary')}</div><p class="hint">メールの送信は行いません。提示後は「再読み込み」で結果を確認できます。</p></section>` : '';
  } else if (i.status !== 'REQUESTED') action = '';
  else if (!i.prepared) action = `<section class="side"><h2>採用企業から確認の依頼が届きました</h2><p>依頼を開くと、ウォレット内の修了証が要求に合うかを確認します。まだ証明は送りません。</p><button class="primary" data-action="prepare">提示する情報を確認する</button></section>`;
  else if (!i.candidates.length) action = `<section class="empty compact"><h2>提示できる修了証がありません</h2><p>有効期限が切れている場合は、研修会社から新しい修了証を受け取ってください。</p><div class="actions">${link('/issuer','研修会社の発行画面を開く','button')}${link('/wallet','ウォレットを開く','button')}<button data-action="reject">提示をやめる</button></div></section>`;
  else {
    const candidate = i.candidates.find(c=>c.offerId===chosenOffer) || i.candidates[0];
    chosenOffer = candidate.offerId;
    action = `<form id="consent-form" class="consent-panel"><fieldset><legend>提示する修了証</legend>${i.candidates.map(c=>`<label class="credential-choice"><input type="radio" name="offer" value="${c.offerId}" ${c.offerId===chosenOffer?'checked':''}><span>安全研修 修了証<small>有効期限：${esc(date(c.expiresAt))}</small></span></label>`).join('')}</fieldset>
    <fieldset class="claim-fieldset"><legend>相手に送る項目を選ぶ</legend><p>採用企業が求めた項目と値を確認し、送ってよい項目にチェックしてください。</p>${Object.entries(labels).map(([k,label])=>{const requested=i.requiredClaims.includes(k);return `<label class="claim-choice ${requested?'':'not-requested'}"><input type="checkbox" name="disclosed" value="${k}" ${requested?'':'disabled'} ${disclosureDraft.has(k)?'checked':''}><span><strong>${label}</strong><small>${requested?esc(candidate.claims[k]):'依頼されていないため、送信しません'}</small></span><span class="claim-requirement">${requested?'要求あり・必須':'要求なし'}</span></label>`;}).join('')}</fieldset>
    <section class="selection-summary" aria-live="polite"><h2>今回送る情報</h2><p id="disclosure-summary"></p><p id="disclosure-missing" class="hint"></p></section>
    <label class="consent-check"><input type="checkbox" name="consent" required><span>Example採用社に、選択した項目を提示することに同意します</span></label><div class="actions"><button class="primary" type="submit">選択した項目を提示する</button><button type="button" data-action="reject">提示をやめる</button></div></form>`;
  }
  return `<button class="back" data-action="back">← ${verifier?'依頼の一覧':'ウォレットの依頼一覧'}へ戻る</button><div class="heading"><div><p class="org-label">${esc(i.verifier)}</p><h1>${verifier?'修了証の検証結果':'修了証を提示する'}</h1>${badge(i)}</div><button data-action="reload">再読み込み</button></div>
  <section class="request-overview"><h2>${esc(i.purpose)}</h2><p>要求項目：${esc(claimNames(i.requiredClaims))}</p><p>依頼の有効期限：${esc(date(i.expiresAt))}</p></section>${action}
  ${i.status==='ACCEPTED' ? `<section class="result-panel"><h2>Coreが提示を検証しました</h2><p>検証結果：ACCEPTED</p><p>今回提示した項目：${esc(claimNames(i.selectedClaims.length ? i.selectedClaims : Object.keys(i.receivedClaims)))}</p>${fields(i.receivedClaims)}<p>発行者の資格、応募者の本人確認、採用可否は別途判断します。</p><button class="primary" data-action="inspect">受信したデータを見る</button></section>` : i.status !== 'REQUESTED' ? `<section class="side"><h2>${esc(states[i.status] || i.status)}</h2><p>提示をやり直す場合は、採用企業の画面で新しい依頼を作成してください。</p></section>` : ''}
  ${i.status==='CANCELLED' ? '<p class="hint">ウォレット側で中止しました。この版のCoreは中止を検証者へ通知しないため、採用企業側のCoreは提示待ちのままです。このデモでは共有する操作記録から中止を表示しています。</p>' : ''}${requestDetails(i)}${evidencePanel()}`;
}
function render() {
  const open = [...screen.querySelectorAll('details[open][id]')].map(e=>e.id);
  screen.innerHTML = ready ? (current ? detail(current) : home()) : '<h1>接続しています</h1><button data-action="reload">再読み込み</button>';
  screen.setAttribute('aria-busy',String(busy));
  screen.querySelectorAll('button').forEach(b=>b.disabled=busy);
  updateSelectionSummary();
  for (const id of open) document.getElementById(id)?.setAttribute('open','');
}
function updateSelectionSummary() {
  const requestSummary = document.querySelector('#request-summary');
  if (requestSummary) requestSummary.textContent = requestDraft.size ? `要求する情報：${claimNames([...requestDraft])}` : '要求する項目を1つ以上選んでください。';
  const summary = document.querySelector('#disclosure-summary');
  if (summary && current) {
    summary.textContent = disclosureDraft.size ? claimNames([...disclosureDraft]) : 'まだ項目を選択していません。';
    const missing = current.requiredClaims.filter(k=>!disclosureDraft.has(k));
    document.querySelector('#disclosure-missing').textContent = missing.length ? `未選択の必須項目：${claimNames(missing)}。このままでは提示できません。` : '要求された項目をすべて選択しました。内容を確認して同意してください。';
  }
}
async function api(path,body) {
  const r = await fetch(path,body===undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json','X-Demo-Request':'1'},body:JSON.stringify(body)});
  const data = await r.json(); if (!r.ok) throw new Error(data.error || '処理を完了できませんでした。'); return data;
}
async function perform(action,id,body) {
  if (busy) return;
  busy=true; errorBox.hidden=true; notice.textContent={create:'依頼を作成しています…',prepare:'要求と修了証を確認しています…',submit:'提示して、検証結果を確認しています…',reject:'提示を中止しています…',inspect:'受信データを読み取っています…'}[action] || '';
  screen.setAttribute('aria-busy','true');screen.querySelectorAll('button,input').forEach(b=>b.disabled=true);
  try {
    if (action==='create') { selected=(await api('/api/presentations',body)).id; evidence=null; }
    else if (action==='open') {selected=id; evidence=null;disclosureDraft.clear();chosenOffer=null;}
    else if (action==='back') {selected=null;evidence=null;disclosureDraft.clear();chosenOffer=null;}
    else if (action==='inspect') evidence=await api(`/api/presentations/${selected}/inspect`);
    else if (['prepare','submit','reject'].includes(action)) await api(`/api/presentations/${selected}/${action}`,body || {});
    if (['create','submit','reject'].includes(action)) channel?.postMessage('changed');
    items=(await api('/api/presentations')).presentations;
    current=selected ? await api('/api/presentations/'+selected) : null;
    ready=true; history.replaceState(null,'',location.pathname+(selected?'?request='+selected:''));
    notice.textContent={create:'依頼を作成しました。',prepare:'提示先と送る情報を確認してください。',submit:'提示の結果を確認しました。',reject:'提示を中止しました。'}[action] || '';
  } catch(e) {
    notice.textContent='';errorBox.textContent=e.message;errorBox.hidden=false;
    // A request may have reached Core even if the response was lost.
    if (selected) { try {current=await api('/api/presentations/'+selected);ready=true;} catch {} }
  } finally {busy=false;render();if(action!=='reload' && action!=='inspect') document.querySelector('#main').focus();if(action==='inspect' && evidence) document.querySelector('#received-data')?.scrollIntoView();}
}
document.body.dataset.role=verifier?'verifier':'wallet';
document.querySelector('#brand').textContent=verifier?'Example採用社':'マイウォレット';
document.querySelector('#brand').href=verifier?'/verifier':'/wallet';
document.title=verifier?'修了証の検証 | Example採用社':'修了証の提示 | マイウォレット';
screen.addEventListener('click',async e=>{const b=e.target.closest('button[data-action]');if(!b||busy)return;
 if(b.dataset.action==='copy'){const i=document.querySelector('#request-link');try{await navigator.clipboard.writeText(i.value);notice.textContent='リンクをコピーしました。';}catch{i.select();notice.textContent='リンクを選択しました。コピーしてください。';}return;}
 perform(b.dataset.action,b.dataset.id);
});
screen.addEventListener('change',e=>{
  errorBox.hidden=true;
  if (e.target.name==='requested') {e.target.checked?requestDraft.add(e.target.value):requestDraft.delete(e.target.value);updateSelectionSummary();}
  if (e.target.name==='disclosed') {e.target.checked?disclosureDraft.add(e.target.value):disclosureDraft.delete(e.target.value);document.querySelector('[name="consent"]').checked=false;updateSelectionSummary();}
  if (e.target.name==='offer') {chosenOffer=e.target.value;disclosureDraft.clear();render();}
});
screen.addEventListener('submit',e=>{
  e.preventDefault();if(busy)return;
  const f=new FormData(e.target);
  if (e.target.id==='request-form') {
    if (!requestDraft.size) {errorBox.textContent='要求する項目を1つ以上選んでください。';errorBox.hidden=false;return;}
    perform('create',null,{claims:[...requestDraft]});return;
  }
  const missing=current.requiredClaims.filter(k=>!disclosureDraft.has(k));
  if (missing.length) {errorBox.textContent=`${claimNames(missing)}が選択されていません。すべて選ぶか、提示をやめてください。`;errorBox.hidden=false;return;}
  perform('submit',null,{offerId:f.get('offer'),claims:[...disclosureDraft],consent:f.get('consent')==='on'});
});
// Do not overwrite an unfinished consent form when another tab changes.
window.addEventListener('focus',()=>{if(verifier && selected)perform('reload');});
channel?.addEventListener('message',()=>{if(verifier && selected)perform('reload');});
perform('reload');
