const DB_NAME = 'sea-salt-diary';
const DB_VERSION = 1;
const STATE_KEY = 'app-state-v1';
const COLORS = [
  '#6FA8DC','#82C4D6','#91BAE7','#A8C7E8',
  '#76B99A','#9BCFBD','#9EBB79','#B7D49A',
  '#E7AD5B','#F2C879','#E6A06F','#D49A8D',
  '#E8B9C1','#D9A8C7','#BAA7D8','#9C8BC4'
];
const IMPORT_MAIN_CATEGORIES = ['银行','羊毛','财神爱我','理财','其他'];
const $ = (s, root=document) => root.querySelector(s);
const $$ = (s, root=document) => [...root.querySelectorAll(s)];
const app = $('#app');
const modal = $('#modal');
const modalBody = $('#modalBody');
const toastEl = $('#toast');
const today = () => new Date().toLocaleDateString('sv-SE');
const uid = (p='id') => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`;
const cents = n => Math.round(Number(n || 0) * 100);
const yuan = c => (Number(c || 0) / 100);
const fmt = c => `¥${yuan(c).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const esc = s => String(s ?? '').replace(/[&<>'"]/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[m]));
const clamp = (n,a,b) => Math.min(b,Math.max(a,n));

function emptyState(){ return {
  schemaVersion:1, initialized:false, createdAt:new Date().toISOString(),
  goal:{id:'goal_main',name:'我的财富目标',amountCents:2000000,unitCents:10000,period:'unlimited',startDate:today(),endDate:'',includeHistorical:true},
  projects:[], incomes:[], milestones:[], milestoneEvents:[], rewards:[], importBatches:[], importMappings:{}, settings:{reviewLevel:'main'}
}; }
let state = emptyState();
let route = {page:'home', detail:null};
let wizardStep = 0;

function migrateStageIds(){
  let changed=false;
  for(const record of state.incomes||[]){
    if(!Object.prototype.hasOwnProperty.call(record,'stageId')){record.stageId=record.countsToGoal===false?null:state.goal.id;changed=true;}
  }
  return changed;
}

function canonicalImportCategory(name){
  const value=String(name||'').trim();
  if(IMPORT_MAIN_CATEGORIES.slice(0,3).includes(value))return value;
  if(['理财','理财盈利','理财收益','投资收益'].includes(value))return '理财';
  return '其他';
}

function migrateImportedProjectCategories(){
  state.settings=state.settings||{};
  if((state.settings.importCategoryVersion||0)>=1)return false;
  let changed=false;
  const aliases=[['收入','其他'],['理财盈利','理财'],['理财收益','理财'],['投资收益','理财']];
  const replaceProjectId=(fromId,toId)=>{
    state.incomes.forEach(r=>{if(r.projectId===fromId){r.projectId=toId;changed=true;}});
    state.milestones.forEach(m=>{if(m.ownerType==='project'&&m.ownerId===fromId){m.ownerId=toId;changed=true;}});
    state.milestoneEvents.forEach(e=>{if(e.ownerType==='project'&&e.ownerId===fromId){e.ownerId=toId;changed=true;}});
    state.importBatches.forEach(b=>{if(Array.isArray(b.createdProjectIds)&&b.createdProjectIds.includes(fromId)){b.createdProjectIds=[...new Set(b.createdProjectIds.map(id=>id===fromId?toId:id))];changed=true;}});
  };
  const mergeMain=(oldName,newName)=>{
    const oldProjects=state.projects.filter(p=>!p.parentId&&p.name===oldName);
    oldProjects.forEach(source=>{
      let target=state.projects.find(p=>!p.parentId&&p.name===newName&&p.id!==source.id);
      if(!target){source.name=newName;changed=true;return;}
      state.projects.filter(p=>p.parentId===source.id).forEach(child=>{
        const duplicate=state.projects.find(p=>p.parentId===target.id&&p.name===child.name&&p.id!==child.id);
        if(duplicate){replaceProjectId(child.id,duplicate.id);state.projects=state.projects.filter(p=>p.id!==child.id);}
        else {child.parentId=target.id;changed=true;}
      });
      replaceProjectId(source.id,target.id);
      state.projects=state.projects.filter(p=>p.id!==source.id);
      changed=true;
    });
  };
  aliases.forEach(([oldName,newName])=>mergeMain(oldName,newName));
  state.settings.importCategoryVersion=1;
  return true;
}

function openDB(){ return new Promise((resolve,reject)=>{ const r=indexedDB.open(DB_NAME,DB_VERSION); r.onupgradeneeded=()=>{ const db=r.result; if(!db.objectStoreNames.contains('kv')) db.createObjectStore('kv'); }; r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); }); }
async function dbGet(key){ const db=await openDB(); return new Promise((res,rej)=>{ const r=db.transaction('kv','readonly').objectStore('kv').get(key); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); }
async function dbSet(key,val){ const db=await openDB(); return new Promise((res,rej)=>{ const r=db.transaction('kv','readwrite').objectStore('kv').put(val,key); r.onsuccess=()=>res(); r.onerror=()=>rej(r.error); }); }
async function save(){ state.updatedAt=new Date().toISOString(); await dbSet(STATE_KEY,state); }
function toast(msg){ toastEl.textContent=msg; toastEl.classList.add('show'); clearTimeout(toastEl._t); toastEl._t=setTimeout(()=>toastEl.classList.remove('show'),2200); }
function showModal(html){ modalBody.innerHTML=`<div class="modal-inner">${html}</div>`; modal.showModal(); }
function closeModal(){ if(modal.open) modal.close(); }
function project(id){ return state.projects.find(p=>p.id===id); }
function children(id){ return state.projects.filter(p=>p.parentId===id && !p.archived); }
function isUnusedImportedChild(p){
  if(!p?.parentId || state.incomes.some(r=>r.projectId===p.id))return false;
  return state.importBatches.some(batch=>Array.isArray(batch.createdProjectIds)&&batch.createdProjectIds.includes(p.id));
}
function visibleChildren(id){ return children(id).filter(p=>!isUnusedImportedChild(p)); }
function descendants(id){ return [id,...children(id).map(x=>x.id)]; }
function sumIncome(filter=()=>true){ return state.incomes.filter(filter).reduce((s,x)=>s+x.amountCents,0); }
function sumProject(id, records=state.incomes){ const ids=descendants(id); return records.filter(x=>ids.includes(x.projectId)).reduce((s,x)=>s+x.amountCents,0); }
function goalRecords(){ const g=state.goal; return state.incomes.filter(x=>x.countsToGoal!==false && x.stageId===g.id); }
function currentTotal(){ return goalRecords().reduce((s,x)=>s+x.amountCents,0); }
function percent(value,total){ return total>0 ? clamp(value/total*100,0,999) : 0; }
function projectName(id){ return project(id)?.name || '未归类'; }
function projectColor(id){ const p=project(id); return p?.color || '#91BAE7'; }
function mainProject(id){ let p=project(id); return p?.parentId ? project(p.parentId) : p; }
function monthKey(date=today()){ return date.slice(0,7); }

function reconcileMilestones(){
  const targets=[{type:'goal',id:state.goal.id,total:currentTotal()},...state.projects.map(p=>({type:'project',id:p.id,total:sumProject(p.id)}))];
  for(const t of targets){
    const ms=state.milestones.filter(m=>m.ownerType===t.type && m.ownerId===t.id).sort((a,b)=>a.amountCents-b.amountCents);
    for(const m of ms){
      const prior=state.milestoneEvents.find(e=>e.milestoneId===m.id && !e.invalidated);
      if(t.total>=m.amountCents && !prior){
        state.milestoneEvents.push({id:uid('event'),milestoneId:m.id,ownerType:t.type,ownerId:t.id,amountCents:m.amountCents,date:milestoneReachedDate(t.type,t.id,m.amountCents),invalidated:false});
        state.rewards.push({id:uid('reward'),eventId:state.milestoneEvents.at(-1).id,type:t.type==='goal'?'map_eligibility':'build_ticket',status:'available',createdAt:new Date().toISOString()});
      } else if(t.total>=m.amountCents && prior) {
        prior.date=milestoneReachedDate(t.type,t.id,m.amountCents);
      } else if(t.total<m.amountCents && prior && !state.rewards.some(r=>r.eventId===prior.id && r.status==='used')) {
        prior.invalidated=true; state.rewards.filter(r=>r.eventId===prior.id && r.status==='available').forEach(r=>r.status='revoked');
      }
    }
  }
}
function milestoneReachedDate(ownerType,ownerId,amountCents){
  const records=(ownerType==='goal'?goalRecords():state.incomes.filter(x=>descendants(ownerId).includes(x.projectId))).slice().sort((a,b)=>a.date.localeCompare(b.date)||(a.order||0)-(b.order||0)||(a.createdAt||'').localeCompare(b.createdAt||''));let running=0;for(const record of records){running+=record.amountCents;if(running>=amountCents)return record.date;}return today();
}

function setRoute(page, detail=null){ route={page,detail}; $$('.bottom-nav button').forEach(b=>b.classList.toggle('active',b.dataset.page===page)); $('#backBtn').hidden=!detail; render(); window.scrollTo({top:0,behavior:'smooth'}); }
function setTitle(title){ $('#pageTitle').textContent=title; }
function render(){
  const showLedgerSwitch=state.initialized&&route.page==='home'&&!route.detail;
  $('#ledgerSwitch').hidden=!showLedgerSwitch;
  $('.topbar').classList.toggle('ledger-home',showLedgerSwitch);
  const projectListScreen=state.initialized&&route.page==='projects'&&!route.detail;
  $('.app-shell').classList.toggle('project-list-screen',projectListScreen);
  document.documentElement.classList.toggle('ledger-list-screen',projectListScreen);
  if(!state.initialized){ renderWizard(); return; }
  $('#searchBtn').hidden=false;
  $('#incomeFab').hidden=false;
  $('#settingsBtn').hidden=false;
  if(route.detail?.type==='project') return renderProjectDetail(route.detail.id);
  ({home:renderHome,projects:renderProjects,review:renderReview}[route.page] || renderHome)();
}

function renderHome(){
  setTitle('海盐记账');
  const total=currentTotal(), goal=state.goal.amountCents, pct=percent(total,goal), unit=state.goal.unitCents || 10000;
  const allCells=Math.max(1,Math.ceil(goal/unit));
  const displayCells=Math.min(allCells,200);
  const scale=allCells/displayCells;
  const allocation={};
  goalRecords().forEach(r=>{ const m=mainProject(r.projectId); const k=m?.id||r.projectId; allocation[k]=(allocation[k]||0)+r.amountCents; });
  const segments=Object.entries(allocation).filter(([,v])=>v>0).map(([id,value])=>({color:projectColor(id),remaining:value}));
  let cursor=0;
  const cells=Array.from({length:displayCells},(_,i)=>{
    const cellValue=unit*scale; let rem=clamp(total-i*cellValue,0,cellValue); const parts=[];
    while(rem>0 && cursor<segments.length){ const seg=segments[cursor]; const use=Math.min(rem,seg.remaining); parts.push(`<i style="width:${use/cellValue*100}%;background:${seg.color}"></i>`); rem-=use; seg.remaining-=use; if(seg.remaining<=0) cursor++; }
    return `<span class="wealth-cell" title="第 ${i+1} 格">${parts.join('')}</span>`;
  }).join('');
  const milestones=state.milestones.filter(m=>m.ownerType==='goal').sort((a,b)=>a.amountCents-b.amountCents);
  const next=milestones.find(m=>m.amountCents>total); const achieved=state.milestoneEvents.filter(e=>e.ownerType==='goal'&&!e.invalidated).length;
  const month=monthKey(); const monthRecords=state.incomes.filter(x=>x.date.startsWith(month)); const monthTotal=sumIncome(x=>x.date.startsWith(month));
  const ranked=state.projects.filter(p=>!p.parentId&&!p.archived).map(p=>({...p,value:sumProject(p.id,monthRecords)})).sort((a,b)=>b.value-a.value);
  app.innerHTML=`
    <section class="paper-card stitched hero" data-action="goal-settings"><i class="tape"></i>
      <div class="hero-top"><p class="label">${esc(state.goal.name)}</p><button class="text-btn">目标设置</button></div>
      <div class="money">${fmt(total)}</div>
      <div class="progress-track"><div class="progress-bar" style="width:${clamp(pct,0,100)}%"></div></div>
      <div class="row-between muted"><span>已完成 ${pct.toFixed(1)}%</span><span>还差 ${fmt(Math.max(0,goal-total))}</span></div>
      ${total>goal?'<div class="goal-meta"><span class="chip">已超额完成 ✦</span></div>':''}
    </section>
    <section class="paper-card">
      <div class="section-head"><h2>财富填色本</h2><span class="muted">${allCells>200?`200格缩略 · 原${allCells}格`:`共${allCells}格`}</span></div>
      <div class="grid-wrap"><div class="wealth-grid">${cells}</div><div class="grid-caption"><span>0</span><span>${fmt(goal)}</span></div></div>
    </section>
    <section class="paper-card milestone-card" data-action="milestones"><div class="star-badge">★</div><div><div class="row-between"><h2>${next?'下一站':'本阶段里程碑'}</h2><span class="muted">已达成 ${achieved}</span></div><strong>${next?fmt(next.amountCents):'全部达成'}</strong><p class="muted">${next?`再赚 ${fmt(next.amountCents-total)} 就会记录这一刻`:'去历史里程碑看看你的成果'}</p></div></section>
    <section><div class="section-head"><h2>本月小结</h2><button class="text-btn" data-action="go-review">看复盘</button></div><div class="paper-card"><div class="metric-grid"><div class="metric"><span>本月净收益</span><b>${fmt(monthTotal)}</b></div><div class="metric"><span>收入笔数</span><b>${monthRecords.length}</b></div><div class="metric"><span>主要项目</span><b>${esc(ranked[0]?.name||'—')}</b></div><div class="metric"><span>贡献比例</span><b>${monthTotal>0&&ranked[0]?`${Math.max(0,ranked[0].value/monthTotal*100).toFixed(0)}%`:'—'}</b></div></div></div></section>`;
  $('[data-action="goal-settings"]')?.addEventListener('click',showGoalSettings);
  $('[data-action="milestones"]')?.addEventListener('click',()=>showMilestones('goal',state.goal.id));
  $('[data-action="go-review"]')?.addEventListener('click',()=>setRoute('review'));
}

function renderProjects(){
  setTitle('项目'); const mains=state.projects.filter(p=>!p.parentId&&!p.archived).sort((a,b)=>sumProject(b.id)-sumProject(a.id));
  app.innerHTML=`<div class="section-head"><h2>我的赚钱项目</h2><button class="primary" id="addProject">＋ 新增</button></div><div class="project-list-viewport">${mains.length?`<div class="project-list">${mains.map(p=>{const v=sumProject(p.id),n=visibleChildren(p.id).length;return `<button class="project-card main-project-card" data-id="${p.id}" style="--project-color:${p.color}"><div class="main-project-row"><div class="main-project-info"><div class="project-title"><i class="project-dot"></i><span>${esc(p.name)}</span></div><div class="muted main-project-count">${n} 个子项目</div></div><strong class="main-project-amount">${fmt(v)}</strong></div>${p.goalCents?`<div class="muted main-project-goal">目标 ${percent(v,p.goalCents).toFixed(0)}%</div>`:''}${p.goalCents?`<div class="progress-track"><div class="progress-bar" style="width:${clamp(percent(v,p.goalCents),0,100)}%;background:${p.color}"></div></div>`:''}</button>`}).join('')}</div>`:`<div class="paper-card empty"><div class="empty-art">🧺</div><h2>先装进第一个赚钱项目</h2><p>例如“银行”“卡券”“广告”，以后再慢慢拆成子项目。</p><button class="primary" id="emptyAdd">新增项目</button></div>`}</div>`;
  $('#addProject')?.addEventListener('click',()=>showProjectForm()); $('#emptyAdd')?.addEventListener('click',()=>showProjectForm());
  $$('.project-card').forEach(b=>b.addEventListener('click',()=>setRoute('projects',{type:'project',id:b.dataset.id})));
}

function renderProjectDetail(id){
  const p=project(id); if(!p){setRoute('projects');return;} const isChild=!!p.parentId, records=state.incomes.filter(x=>descendants(id).includes(x.projectId)).sort(sortRecords), total=sumProject(id);
  const goalSummary=p.goalCents?`<div class="progress-track"><div class="progress-bar" style="width:${clamp(percent(total,p.goalCents),0,100)}%;background:white"></div></div><div>${percent(total,p.goalCents).toFixed(1)}% · 独立目标 ${fmt(p.goalCents)}</div>`:`<div>还没有设置这个${isChild?'子项目':'项目'}的独立目标</div>`;
  setTitle(p.name); $('#incomeFab').hidden=false;
  app.innerHTML=`<section class="detail-head" style="--project-color:${p.color}"><p>${isChild?'子项目累计净收益':'主项目累计净收益'}</p><div class="money">${fmt(total)}</div>${goalSummary}<button class="detail-settings-btn" id="detailGoalSettings">${p.goalCents?'修改项目目标':'＋ 设置项目目标'}</button></section>
  ${!isChild?`<section><div class="section-head"><h2>子项目</h2><button class="text-btn" id="addChild">＋ 新增</button></div><div class="project-list">${visibleChildren(id).sort((a,b)=>sumProject(b.id)-sumProject(a.id)).map(c=>`<button class="project-card child-card" data-id="${c.id}" style="--project-color:${c.color}"><div class="project-title"><i class="project-dot"></i>${esc(c.name)}</div><div class="project-stats"><strong>${fmt(sumProject(c.id))}</strong><span class="muted">查看详情</span></div></button>`).join('')||'<div class="paper-card empty">还没有子项目，收入也可以直接记在主项目下。</div>'}</div></section>`:''}
  <section><div class="section-head"><h2>收入明细</h2><button class="text-btn" id="projectSettings">项目设置</button></div><div class="record-list">${records.slice(0,80).map(recordHTML).join('')||'<div class="paper-card empty">还没有记录</div>'}</div></section>`;
  $('#addChild')?.addEventListener('click',()=>showProjectForm(null,id)); $('#projectSettings').addEventListener('click',()=>showProjectForm(p)); $('#detailGoalSettings').addEventListener('click',()=>showProjectForm(p));
  $$('.child-card').forEach(b=>b.addEventListener('click',()=>setRoute('projects',{type:'project',id:b.dataset.id})));
  wireRecords();
}
function sortRecords(a,b){ return b.date.localeCompare(a.date) || (b.createdAt||'').localeCompare(a.createdAt||''); }
function recordHTML(r){ return `<article class="record ${r.amountCents<0?'negative':''}" style="--record-color:${projectColor(r.projectId)}"><div><h3>${esc(projectName(r.projectId))}</h3><p>${r.date}${r.note?` · ${esc(r.note)}`:''}</p></div><div><strong>${r.amountCents<0?'−':'+'}${fmt(Math.abs(r.amountCents))}</strong><div class="record-actions"><button class="mini-btn edit-record" data-id="${r.id}">编辑</button><button class="mini-btn delete-record" data-id="${r.id}">删除</button></div></div></article>`; }
function wireRecords(){ $$('.edit-record').forEach(b=>b.addEventListener('click',()=>showIncomeForm(state.incomes.find(x=>x.id===b.dataset.id)))); $$('.delete-record').forEach(b=>b.addEventListener('click',()=>deleteIncome(b.dataset.id))); }

function periodRecords(kind='month'){
  const now=new Date(), y=String(now.getFullYear()), m=today().slice(0,7); let start='',end='9999-12-31';
  if(kind==='month') start=m+'-01',end=m+'-31';
  if(kind==='year') start=y+'-01-01',end=y+'-12-31';
  if(kind==='specific'){ const sm=renderReview.filters?.month||m; start=sm+'-01';end=sm+'-31'; }
  if(kind==='custom'){ start=renderReview.filters?.start||m+'-01';end=renderReview.filters?.end||today(); }
  return state.incomes.filter(x=>x.date>=start&&x.date<=end);
}
function reviewPeriodLabel(kind='month'){
  const current=today(), month=current.slice(0,7), year=current.slice(0,4);
  if(kind==='month') return `${month} 全月`;
  if(kind==='specific') return `${renderReview.filters?.month||month} 全月`;
  if(kind==='year') return `${year}-01-01 至 ${year}-12-31`;
  if(kind==='custom') return `${renderReview.filters?.start||month+'-01'} 至 ${renderReview.filters?.end||current}`;
  const dates=state.incomes.map(x=>x.date).filter(Boolean).sort();
  return dates.length?`${dates[0]} 至 ${dates.at(-1)}`:'还没有记录';
}
function renderReview(kind=renderReview.kind||'month'){
  renderReview.kind=kind; setTitle('复盘'); const records=periodRecords(kind), total=records.reduce((s,x)=>s+x.amountCents,0);
  const level=state.settings.reviewLevel||'main'; const ps=(level==='main'?state.projects.filter(p=>!p.parentId):state.projects).filter(p=>!p.archived);
  const ranked=ps.map(p=>({...p,value:sumProject(p.id,records)})).filter(x=>x.value!==0).sort((a,b)=>b.value-a.value); const max=Math.max(1,...ranked.map(x=>Math.abs(x.value)));
  const byDay={}; records.forEach(r=>byDay[r.date]=(byDay[r.date]||0)+r.amountCents); const points=Object.entries(byDay).sort(([a],[b])=>a.localeCompare(b));
  const vals=points.map(([,v])=>v), min=Math.min(0,...vals), mx=Math.max(1,...vals); const poly=points.map(([,v],i)=>`${points.length<2?50:i/(points.length-1)*100},${140-(v-min)/(mx-min||1)*120}`).join(' ');
  const heat=heatmapHTML(records,kind), periodLabel=reviewPeriodLabel(kind);
  app.innerHTML=`<div class="review-tabs">${[['month','本月'],['specific','指定月份'],['year','本年'],['all','历史累计'],['custom','自定义']].map(([k,n])=>`<button class="${kind===k?'active':''}" data-period="${k}">${n}</button>`).join('')}</div>
  ${kind==='specific'?`<section class="paper-card"><div class="field" style="margin:0"><span>选择月份</span><input id="specificMonth" type="month" value="${renderReview.filters?.month||today().slice(0,7)}"></div></section>`:''}
  ${kind==='custom'?`<section class="paper-card"><div class="form-grid"><div class="field"><span>开始日期</span><input id="customStart" type="date" value="${renderReview.filters?.start||today().slice(0,7)+'-01'}"></div><div class="field"><span>结束日期</span><input id="customEnd" type="date" value="${renderReview.filters?.end||today()}"></div></div><button class="secondary full" id="applyCustom">应用日期范围</button></section>`:''}
  <section class="paper-card hero review-summary"><p class="label">${kind==='all'?'历史累计净收益':kind==='year'?'本年净收益':'区间净收益'}</p><p class="period-caption">${esc(periodLabel)}</p><div class="money">${fmt(total)}</div></section>
  <section class="paper-card"><div class="section-head"><h2>项目贡献</h2><label class="review-level-control"><select id="reviewLevel" aria-label="项目统计范围"><option value="main" ${level==='main'?'selected':''}>主项目</option><option value="all" ${level==='all'?'selected':''}>含子项目</option></select></label></div><div class="bar-list">${ranked.map(p=>`<div class="bar-row"><span>${esc(p.name)}</span><div class="bar-bg"><div class="bar-fill" style="--bar-color:${p.color};width:${Math.abs(p.value)/max*100}%"></div></div><b>${fmt(p.value)}</b></div>`).join('')||'<div class="empty">暂无收益数据</div>'}</div></section>
  <section class="paper-card"><h2>收入变化</h2>${points.length?`<svg class="trend" viewBox="0 0 100 150" preserveAspectRatio="none" aria-label="收入趋势图"><line x1="0" y1="140" x2="100" y2="140" stroke="#ddd5cc"/><polyline points="${poly}" fill="none" stroke="#729dce" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg><div class="row-between muted"><span>${points[0][0]}</span><span>${points.at(-1)[0]}</span></div>`:'<div class="empty">有记录后会出现趋势</div>'}</section>
  <section class="paper-card"><h2>赚钱足迹</h2><p class="footprint-copy"><span>${esc(heat.label)}</span><span>颜色越深，当天净收益越高。点一下查看明细。</span></p><div class="heatmap-scroll"><div class="heatmap ${heat.compact?'month-view':''}">${heat.html}</div></div></section>
  <section class="paper-card"><div class="section-head"><h2>历史里程碑</h2><button class="text-btn" id="showAllMilestones">查看</button></div><p class="muted">已记录 ${state.milestoneEvents.filter(e=>!e.invalidated).length} 个达成时刻。</p></section>`;
  $$('[data-period]').forEach(b=>b.addEventListener('click',()=>renderReview(b.dataset.period)));
  $('#specificMonth')?.addEventListener('change',e=>{renderReview.filters={...(renderReview.filters||{}),month:e.target.value};renderReview('specific');});
  $('#applyCustom')?.addEventListener('click',()=>{const start=$('#customStart').value,end=$('#customEnd').value;if(start>end)return toast('开始日期不能晚于结束日期');renderReview.filters={...(renderReview.filters||{}),start,end};renderReview('custom');});
  $('#reviewLevel').addEventListener('change',async e=>{state.settings.reviewLevel=e.target.value;await save();renderReview(kind);}); $('#showAllMilestones').addEventListener('click',showMilestoneHistory);
  $$('.heat-day[data-date]').forEach(d=>d.addEventListener('click',()=>showDay(d.dataset.date)));
}
function dateObj(key){const [y,m,d]=key.split('-').map(Number);return new Date(y,m-1,d);}
function dateKey(date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;}
function heatmapHTML(records,kind){
  const map={};records.forEach(r=>map[r.date]=(map[r.date]||0)+r.amountCents);let start,end,label;const current=today(),currentDate=dateObj(current),year=current.slice(0,4),month=current.slice(0,7);
  if(kind==='month'){start=`${month}-01`;end=dateKey(new Date(currentDate.getFullYear(),currentDate.getMonth()+1,0));label=`${start} 至 ${end}`;}
  else if(kind==='specific'){const chosen=renderReview.filters?.month||month;const d=dateObj(`${chosen}-01`);start=`${chosen}-01`;end=dateKey(new Date(d.getFullYear(),d.getMonth()+1,0));label=`${start} 至 ${end}`;}
  else if(kind==='year'){start=`${year}-01-01`;end=`${year}-12-31`;label=`${start} 至 ${end}`;}
  else if(kind==='custom'){start=renderReview.filters?.start||`${month}-01`;end=renderReview.filters?.end||current;label=`${start} 至 ${end}`;}
  else {start=state.incomes.map(x=>x.date).filter(Boolean).sort()[0]||current;end=current;label=`全部记录 · ${start} 至 ${end}`;}
  const startDate=dateObj(start),endDate=dateObj(end),span=Math.max(1,Math.round((endDate-startDate)/86400000)+1),max=Math.max(1,...Object.values(map));let html='';for(let i=0;i<startDate.getDay();i++)html+='<i class="heat-day ghost"></i>';for(let i=0;i<span;i++){const d=new Date(startDate);d.setDate(startDate.getDate()+i);const k=dateKey(d),v=map[k]||0,alpha=v>0?.18+.72*Math.sqrt(v/max):0;html+=`<i class="heat-day" ${v?'data-date="'+k+'"':''} title="${k} ${fmt(v)}" style="${v>0?`background:rgba(114,157,206,${alpha})`:v<0?'background:#e8b9c1':''}"></i>`;}return {html,label,compact:span<=62};
}
function showDay(date){ const rs=state.incomes.filter(x=>x.date===date).sort(sortRecords); showModal(`<div class="modal-head"><h2>${date}</h2><button class="close-btn">×</button></div><div class="record-list">${rs.map(recordHTML).join('')}</div>`); $('.close-btn').onclick=closeModal; wireRecords(); }

function showSearch(){
  let scope='today';
  showModal(`<div class="search-modal"><div class="search-head"><div class="search-box"><input id="billSearchInput" type="search" inputmode="search" autocomplete="off" placeholder="搜备注、项目或金额" aria-label="搜索账单"></div><button class="close-btn" aria-label="关闭">×</button></div><div class="search-scopes"><button class="active" data-search-scope="today">今天</button><button data-search-scope="month">本月</button><button data-search-scope="all">全部</button></div><div id="searchResults"></div></div>`);
  const input=$('#billSearchInput');
  const renderResults=()=>{
    const query=input.value.trim().toLocaleLowerCase('zh-CN');
    const tokens=query.split(/\s+/).filter(Boolean);
    const month=monthKey();
    const inScope=r=>scope==='all'||(scope==='today'?r.date===today():r.date.startsWith(month));
    const matches=r=>{
      const p=project(r.projectId),main=mainProject(r.projectId);
      const amount=yuan(Math.abs(r.amountCents));
      const haystack=[r.note,p?.name,main?.name,r.date,amount,amount.toFixed(2),fmt(Math.abs(r.amountCents))].filter(Boolean).join(' ').toLocaleLowerCase('zh-CN');
      return tokens.every(token=>haystack.includes(token));
    };
    const records=state.incomes.filter(r=>inScope(r)&&matches(r)).sort(sortRecords);
    const total=records.reduce((sum,r)=>sum+r.amountCents,0);
    const label=scope==='today'?'今天':scope==='month'?'本月':'全部时间';
    $('#searchResults').innerHTML=`<div class="search-summary"><span>${query?`“${esc(input.value.trim())}” · `:''}${label} ${records.length} 笔</span><b>${fmt(total)}</b></div>${records.length?`<div class="record-list">${records.slice(0,200).map(recordHTML).join('')}</div>`:`<div class="search-empty"><b>${query?'没找到这笔':'这里还没有记录'}</b><span>${query?'换个备注或项目关键词试试':'切换时间范围看看以前的记录'}</span></div>`}`;
    wireRecords();
  };
  $('.close-btn').onclick=closeModal;
  $$('[data-search-scope]').forEach(button=>button.onclick=()=>{scope=button.dataset.searchScope;$$('[data-search-scope]').forEach(x=>x.classList.toggle('active',x===button));renderResults();});
  input.addEventListener('input',renderResults);
  renderResults();
  setTimeout(()=>input.focus(),80);
}

function showIncomeForm(existing=null, presetProject=route.detail?.type==='project'?route.detail.id:''){
  if(!state.projects.length){toast('请先建立一个项目');setRoute('projects');return;}
  const r=existing||{amountCents:0,projectId:presetProject||state.projects.find(p=>!p.archived)?.id,date:today(),note:'',type:'income',countsToGoal:true,stageId:state.goal.id};
  const selectedProject=project(r.projectId), selectedMain=selectedProject?.parentId?project(selectedProject.parentId):selectedProject;
  const mains=state.projects.filter(p=>!p.parentId&&!p.archived);
  const initialMain=selectedMain?.id||mains[0]?.id;
  const preferredSubprojectId=(mainId,selectedId,preserveDirect=false)=>{
    const main=project(mainId), subs=visibleChildren(mainId);
    if(selectedId!==mainId&&subs.some(p=>p.id===selectedId))return selectedId;
    if(preserveDirect&&selectedId===mainId)return mainId;
    const defaultName=main?.name==='银行'?'工行':main?.name==='财神爱我'?'卡券':null;
    const fallbackId=(defaultName&&subs.find(p=>p.name===defaultName)?.id)||mainId;
    const counts=new Map(subs.map(p=>[p.id,0]));
    for(const record of state.incomes){
      if(counts.has(record.projectId))counts.set(record.projectId,counts.get(record.projectId)+1);
    }
    let bestId=fallbackId,bestCount=counts.get(fallbackId)||0;
    for(const sub of subs){
      const count=counts.get(sub.id);
      if(count>bestCount){bestId=sub.id;bestCount=count;}
    }
    return bestId;
  };
  const subprojectOptions=(mainId,selectedId)=>{
    const main=project(mainId), subs=visibleChildren(mainId);
    return `<option value="${mainId}" ${selectedId===mainId?'selected':''}>不细分（直接记在${esc(main?.name||'大类')}）</option>${subs.map(p=>`<option value="${p.id}" ${selectedId===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}`;
  };
  const initialSubproject=preferredSubprojectId(initialMain,r.projectId,!!existing);
  showModal(`<form id="incomeForm"><div class="modal-head"><h2>${existing?'编辑记录':'记一笔收益'}</h2><button type="button" class="close-btn">×</button></div><div class="form-grid"><div class="field"><span>金额 *</span><input name="amount" type="number" step="0.01" min="0" value="${existing?yuan(Math.abs(r.amountCents)):''}" inputmode="decimal" required autofocus></div><div class="field"><span>类型</span><select name="type"><option value="income" ${r.amountCents>=0?'selected':''}>收益</option><option value="loss" ${r.amountCents<0?'selected':''}>亏损</option></select></div></div><div class="field"><span>大类 *</span><select id="incomeMainProject" required>${mains.map(p=>`<option value="${p.id}" ${initialMain===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></div><div class="field"><span>子项目（可选）</span><select name="projectId" id="incomeSubproject" required>${subprojectOptions(initialMain,initialSubproject)}</select><small class="field-help">这里只显示当前大类下的项目，不会再把所有分类混在一起。</small></div><div class="field"><span>日期</span><input name="date" type="date" value="${r.date||today()}" required></div><div class="field"><span>备注（选填）</span><textarea name="note" placeholder="例如活动名称、结算说明">${esc(r.note||'')}</textarea></div><label class="choice"><input type="checkbox" name="countsToGoal" ${r.countsToGoal!==false?'checked':''}><span>计入当前阶段目标</span></label><button class="primary full" type="submit">保存</button></form>`);
  $('.close-btn').onclick=closeModal;
  $('#incomeMainProject').onchange=e=>{const mainId=e.target.value;$('#incomeSubproject').innerHTML=subprojectOptions(mainId,preferredSubprojectId(mainId,mainId));};
  $('#incomeForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget), amount=cents(f.get('amount')); if(amount<=0)return toast('金额需要大于 0'); const include=f.get('countsToGoal')==='on'; const data={id:existing?.id||uid('income'),amountCents:f.get('type')==='loss'?-amount:amount,projectId:f.get('projectId'),date:f.get('date'),note:String(f.get('note')||'').trim(),countsToGoal:include,stageId:include?state.goal.id:null,source:existing?.source||'manual',createdAt:existing?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),order:existing?.order||Date.now()}; if(existing) state.incomes[state.incomes.findIndex(x=>x.id===existing.id)]=data; else state.incomes.push(data); reconcileMilestones(); await save();closeModal();toast(existing?'已更新':'记下啦');render();};
}
async function deleteIncome(id){ const r=state.incomes.find(x=>x.id===id); if(!r||!confirm(`删除这笔 ${fmt(r.amountCents)} 的记录吗？相关统计会自动更新。`))return; state.incomes=state.incomes.filter(x=>x.id!==id);reconcileMilestones();await save();toast('已删除');render(); }

function showProjectForm(existing=null,parentId=null){ const p=existing||{name:'',color:project(parentId)?.color||COLORS[state.projects.length%COLORS.length],goalCents:0,unitCents:10000,parentId};
  showModal(`<form id="projectForm"><div class="modal-head"><h2>${existing?'项目设置':parentId?'新增子项目':'新增主项目'}</h2><button type="button" class="close-btn">×</button></div><div class="field"><span>名称 *</span><input name="name" value="${esc(p.name)}" maxlength="20" required></div><div class="field"><span>项目颜色</span><div class="color-row">${COLORS.map(c=>`<button type="button" class="color-swatch ${c===p.color?'selected':''}" data-color="${c}" style="background:${c}" aria-label="选择颜色"></button>`).join('')}</div><input type="hidden" name="color" value="${p.color}"></div><div class="form-grid"><div class="field"><span>独立目标（可留空）</span><input name="goal" type="number" min="0" step="0.01" value="${p.goalCents?yuan(p.goalCents):''}"></div><div class="field"><span>每格金额</span><input name="unit" type="number" min="0.01" step="0.01" value="${yuan(p.unitCents||10000)}"></div></div><button class="primary full">保存</button>${existing?`<div class="button-row"><button type="button" class="secondary" id="projectMilestones">里程碑</button><button type="button" class="danger-btn" id="archiveProject">${p.archived?'恢复':'归档'}</button></div>`:''}</form>`);
  $('.close-btn').onclick=closeModal; $$('.color-swatch').forEach(b=>b.onclick=()=>{$$('.color-swatch').forEach(x=>x.classList.remove('selected'));b.classList.add('selected');$('#projectForm [name=color]').value=b.dataset.color;});
  $('#projectForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget), name=String(f.get('name')).trim(); if(!name)return; const data={...p,id:existing?.id||uid('project'),name,color:f.get('color'),goalCents:cents(f.get('goal')),unitCents:cents(f.get('unit'))||10000,parentId:existing?.parentId||parentId||null,archived:existing?.archived||false,createdAt:existing?.createdAt||new Date().toISOString()}; if(existing)state.projects[state.projects.findIndex(x=>x.id===existing.id)]=data; else state.projects.push(data);await save();closeModal();toast('项目已保存');render();};
  $('#projectMilestones')?.addEventListener('click',()=>showMilestones('project',p.id)); $('#archiveProject')?.addEventListener('click',async()=>{p.archived=!p.archived;state.projects[state.projects.findIndex(x=>x.id===p.id)]=p;await save();closeModal();setRoute('projects');toast(p.archived?'已归档，历史收入仍保留':'已恢复项目');});
}

function showGoalSettings(){ const g=state.goal; showModal(`<form id="goalForm"><div class="modal-head"><h2>当前阶段目标</h2><button type="button" class="close-btn">×</button></div><div class="field"><span>目标名称</span><input name="name" value="${esc(g.name)}" required></div><div class="form-grid"><div class="field"><span>目标金额</span><input name="amount" type="number" min="0.01" step="0.01" value="${yuan(g.amountCents)}" required></div><div class="field"><span>每格金额</span><input name="unit" type="number" min="0.01" step="0.01" value="${yuan(g.unitCents)}" required></div></div><div class="form-grid"><div class="field"><span>开始日期</span><input name="start" type="date" value="${g.startDate||''}"></div><div class="field"><span>结束日期（可空）</span><input name="end" type="date" value="${g.endDate||''}"></div></div><button class="primary full">保存修改</button><div class="button-row"><button type="button" class="secondary" id="goalMilestones">设置里程碑</button><button type="button" class="secondary" id="newStage">开启新阶段</button></div></form>`); $('.close-btn').onclick=closeModal; $('#goalForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget);state.goal={...g,name:f.get('name'),amountCents:cents(f.get('amount')),unitCents:cents(f.get('unit')),startDate:f.get('start'),endDate:f.get('end')};reconcileMilestones();await save();closeModal();render();toast('目标已更新，原进度保留');}; $('#goalMilestones').onclick=()=>showMilestones('goal',g.id); $('#newStage').onclick=()=>{if(!confirm('开启新阶段会从今天重新累计，旧收入和里程碑历史仍会保留。继续吗？'))return; state.goal={...g,id:uid('goal'),startDate:today(),endDate:''}; closeModal();showGoalSettings();}; }
function showMilestones(ownerType,ownerId){ const ms=state.milestones.filter(m=>m.ownerType===ownerType&&m.ownerId===ownerId).sort((a,b)=>a.amountCents-b.amountCents); showModal(`<div class="modal-head"><h2>里程碑</h2><button class="close-btn">×</button></div><p class="muted">每行一个金额，达到后自动记录。已达成的历史不会因改名消失。</p><form id="milestoneForm"><div id="milestoneInputs">${(ms.length?ms:[{amountCents:10000},{amountCents:50000},{amountCents:100000}]).map(m=>`<div class="field"><input name="milestone" type="number" min="0.01" step="0.01" value="${yuan(m.amountCents)}"></div>`).join('')}</div><button type="button" class="secondary full" id="addMilestone">＋ 增加一档</button><button class="primary full" style="margin-top:10px">保存</button></form>`); $('.close-btn').onclick=closeModal; $('#addMilestone').onclick=()=>$('#milestoneInputs').insertAdjacentHTML('beforeend','<div class="field"><input name="milestone" type="number" min="0.01" step="0.01" placeholder="金额"></div>'); $('#milestoneForm').onsubmit=async e=>{e.preventDefault();const vals=$$('input[name=milestone]').map(i=>cents(i.value)).filter(Boolean); const old=state.milestones.filter(m=>m.ownerType===ownerType&&m.ownerId===ownerId); state.milestones=state.milestones.filter(m=>!(m.ownerType===ownerType&&m.ownerId===ownerId)); vals.forEach(v=>{const same=old.find(m=>m.amountCents===v);state.milestones.push(same||{id:uid('milestone'),ownerType,ownerId,amountCents:v});});reconcileMilestones();await save();closeModal();render();toast('里程碑已保存');}; }
function showMilestoneHistory(){ const events=state.milestoneEvents.filter(e=>!e.invalidated).sort((a,b)=>b.date.localeCompare(a.date)); showModal(`<div class="modal-head"><h2>历史里程碑</h2><button class="close-btn">×</button></div><div class="record-list">${events.map(e=>`<div class="record"><div><h3>${e.ownerType==='goal'?esc(state.goal.name):esc(projectName(e.ownerId))}</h3><p>${e.date}</p></div><strong>${fmt(e.amountCents)}</strong></div>`).join('')||'<div class="empty">还没有达成记录</div>'}</div>`); $('.close-btn').onclick=closeModal; }

function showSettings(){ showModal(`<div class="modal-head"><h2>设置与数据</h2><button class="close-btn">×</button></div><div class="settings-list"><button id="importBill">📥 导入一木记账 / Excel / CSV</button><button id="exportBackup">🧳 导出完整备份</button><button id="restoreBackup">♻️ 恢复备份</button><button id="exportCsv">📄 导出收入明细 CSV</button><button id="importHistory">🧾 导入批次与撤销</button><button id="clearAllData" class="settings-danger">🗑️ 清空全部记账数据</button></div><div class="notice">数据只保存在当前浏览器。换设备、清除浏览器数据前，请先导出完整备份。</div><p class="privacy">账单文件在你的设备内解析，不会上传到网站服务器。部署代码中不含任何真实账单数据。</p><input type="file" id="hiddenRestore" accept="application/json" hidden>`); $('.close-btn').onclick=closeModal; $('#importBill').onclick=showImport; $('#exportBackup').onclick=exportBackup; $('#restoreBackup').onclick=()=>$('#hiddenRestore').click(); $('#hiddenRestore').onchange=restoreBackup; $('#exportCsv').onclick=exportCSV; $('#importHistory').onclick=showImportHistory; $('#clearAllData').onclick=showClearDataConfirmation; }
function download(name,blob){ const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000); }
function exportBackup(){ download(`海盐记账备份_${today()}.json`,new Blob([JSON.stringify({app:'sea-salt-diary',version:1,exportedAt:new Date().toISOString(),state},null,2)],{type:'application/json'}));toast('备份已导出'); }
function showClearDataConfirmation(){
  showModal(`<div class="modal-head"><h2>清空全部记账数据</h2><button class="close-btn">×</button></div><div class="clear-warning"><b>这一步无法撤销</b><p>项目、收入记录、目标、里程碑、奖励及导入批次都会被清空。PWA 安装、网站登录和应用本身不会受影响。</p></div><button class="secondary full" id="backupBeforeClear">🧳 先导出完整备份</button><label class="field clear-confirm-field"><span>请输入“确认清空”后继续</span><input id="clearConfirmText" autocomplete="off" placeholder="确认清空"></label><div class="button-row"><button class="secondary" id="cancelClear">取消</button><button class="danger-btn" id="confirmClear" disabled>永久清空</button></div>`);
  $('.close-btn').onclick=closeModal;
  $('#backupBeforeClear').onclick=exportBackup;
  $('#cancelClear').onclick=showSettings;
  const input=$('#clearConfirmText'), button=$('#confirmClear');
  input.oninput=()=>{button.disabled=input.value.trim()!=='确认清空';};
  button.onclick=clearAllData;
}
async function clearAllData(){
  const button=$('#confirmClear');
  if(!button || button.disabled || $('#clearConfirmText')?.value.trim()!=='确认清空')return;
  button.disabled=true;button.textContent='正在清空…';
  state=emptyState();wizardStep=0;route={page:'home',detail:null};
  await dbSet(STATE_KEY,state);
  closeModal();render();toast('记账数据已清空，可以重新设置并导入');
}
async function restoreBackup(e){
  const file=e.target.files[0];if(!file)return;
  try{
    const data=JSON.parse(await file.text());if(data.app!=='sea-salt-diary'||!data.state)throw Error();
    window._restoreDraft=data.state;
    showModal(`<div class="modal-head"><h2>恢复前预览</h2><button class="close-btn">×</button></div><div class="import-summary"><div>收入记录<b>${data.state.incomes?.length||0}</b></div><div>项目数量<b>${data.state.projects?.length||0}</b></div><div>导入批次<b>${data.state.importBatches?.length||0}</b></div><div>里程碑成果<b>${data.state.milestoneEvents?.filter(x=>!x.invalidated).length||0}</b></div></div><div class="notice">覆盖会用备份替换当前数据；合并会保留当前目标，并按记录 ID 去重加入备份内容。</div><div class="button-row"><button class="danger-btn" id="restoreReplace">覆盖恢复</button><button class="primary" id="restoreMerge">合并恢复</button></div>`);
    $('.close-btn').onclick=()=>{delete window._restoreDraft;closeModal();};
    $('#restoreReplace').onclick=()=>applyRestore('replace');$('#restoreMerge').onclick=()=>applyRestore('merge');
  }catch{toast('这不是有效的海盐记账备份');}
}
async function applyRestore(mode){
  const incoming=window._restoreDraft;if(!incoming)return;
  if(mode==='replace') state=incoming;
  else {
    const mergeById=(a=[],b=[])=>{const map=new Map(a.map(x=>[x.id,x]));b.forEach(x=>{if(!map.has(x.id))map.set(x.id,x);});return [...map.values()];};
    state.projects=mergeById(state.projects,incoming.projects);state.incomes=mergeById(state.incomes,incoming.incomes);state.milestones=mergeById(state.milestones,incoming.milestones);state.milestoneEvents=mergeById(state.milestoneEvents,incoming.milestoneEvents);state.rewards=mergeById(state.rewards,incoming.rewards);state.importBatches=mergeById(state.importBatches,incoming.importBatches);state.importMappings={...(incoming.importMappings||{}),...(state.importMappings||{})};
  }
  state.settings=state.settings||{};state.settings.importCategoryVersion=0;migrateStageIds();migrateImportedProjectCategories();reconcileMilestones();await save();delete window._restoreDraft;closeModal();render();toast(mode==='replace'?'备份已覆盖恢复':'备份已合并恢复');
}
function exportCSV(){ const rows=[['日期','类型','金额','主项目','子项目','备注'],...state.incomes.sort(sortRecords).map(r=>{const p=project(r.projectId),m=mainProject(r.projectId);return [r.date,r.amountCents<0?'亏损':'收益',yuan(r.amountCents),m?.name||'',p?.parentId?p.name:'',r.note||''];})]; const csv='\ufeff'+rows.map(row=>row.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\r\n');download(`海盐记账收入明细_${today()}.csv`,new Blob([csv],{type:'text/csv;charset=utf-8'}));toast('收入明细已导出'); }

function showImport(){ showModal(`<div class="modal-head"><h2>导入账单</h2><button class="close-btn">×</button></div><p class="muted">支持一木记账 .xls、.xlsx，以及通用 CSV。文件只在本机解析。</p><label class="field"><span>选择文件</span><input id="billFile" type="file" accept=".xls,.xlsx,.csv"></label><div id="importPreview"></div>`);$('.close-btn').onclick=closeModal;$('#billFile').onchange=handleBillFile; }
async function handleBillFile(e){ const file=e.target.files[0];if(!file)return;const box=$('#importPreview');box.innerHTML='<div class="notice">正在读取并核对字段…</div>';try{const buf=await file.arrayBuffer();let rows=[];if(file.name.toLowerCase().endsWith('.csv')){const text=new TextDecoder('utf-8').decode(buf);rows=XLSX.utils.sheet_to_json(XLSX.read(text,{type:'string'}).Sheets[XLSX.read(text,{type:'string'}).SheetNames[0]],{defval:''});}else{const wb=XLSX.read(buf,{type:'array',cellDates:false});rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{defval:'',raw:false});}previewImport(file,rows);}catch(err){console.error(err);box.innerHTML='<div class="notice">读取失败。请确认它是真正的 Excel/CSV 文件，而不是仅修改了扩展名。</div>';}}
function normalizeRow(r,index){
  const dateRaw=r['日期']||r['时间']||r['交易时间']||'';const date=parseDate(dateRaw);const type=String(r['收支类型']||r['类型']||'').trim();const rawAmount=String(r['金额']||r['收入金额']||'').replace(/[,¥￥]/g,'');const amount=Math.abs(Number(rawAmount));const rawCat=String(r['一级分类']||r['类别']||'未分类').trim()||'未分类';const cat=canonicalImportCategory(rawCat);const sub=String(r['二级分类']||r['子分类']||'').trim();const note=String(r['备注']||r['说明']||'').trim();const book=String(r['账本']||'').trim();const rawTime=String(dateRaw);const fingerprint=[rawTime,type,Number.isFinite(amount)?amount.toFixed(2):'',rawCat,sub,note,book].join('|');let exclusionReason='';
  if(!date) exclusionReason='日期无法识别';else if(!Number.isFinite(amount)||amount<=0) exclusionReason='金额为空或无效';else if(!type) exclusionReason='缺少收支类型';else if(type.includes('转账')) exclusionReason='账户转账';else if(type.includes('支出')) exclusionReason='普通支出';else if(!type.includes('收入')) exclusionReason=`未识别类型：${type}`;
  return {index,date,rawTime,type,amountCents:Number.isFinite(amount)?cents(amount):0,category:cat,subcategory:sub,note,book,fingerprint,exclusionReason,canInclude:!!date&&Number.isFinite(amount)&&amount>0,raw:r};
}
function parseDate(v){ const s=String(v).trim();const m=s.match(/(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})/);if(m)return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;const d=new Date(v);return isNaN(d)?'':d.toLocaleDateString('sv-SE'); }
function previewImport(file,rows){
  const normalized=rows.map(normalizeRow),candidates=normalized.filter(r=>!r.exclusionReason),excluded=normalized.filter(r=>r.exclusionReason),existingCount={};state.incomes.filter(x=>x.fingerprint).forEach(x=>existingCount[x.fingerprint]=(existingCount[x.fingerprint]||0)+1);const seen={};candidates.forEach(r=>{seen[r.fingerprint]=(seen[r.fingerprint]||0)+1;r.duplicateOrdinal=seen[r.fingerprint];r.possibleDuplicate=r.duplicateOrdinal<=(existingCount[r.fingerprint]||0);});const usable=candidates.filter(r=>!r.possibleDuplicate),cats=[...new Set(usable.map(r=>r.category))];window._importDraft={fileName:file.name,rawCount:rows.length,rows:normalized,candidates,usable,excluded,cats,manualIncludes:new Set(),mode:'parent',includeGoal:true};renderImportPreview();
}
function renderImportPreview(){
  const d=window._importDraft;if(!d)return;const selected=d.excluded.filter(r=>d.manualIncludes.has(r.index)),incomeSum=d.usable.reduce((s,r)=>s+r.amountCents,0),lossSum=selected.reduce((s,r)=>s+r.amountCents,0),reasons=d.excluded.reduce((m,r)=>(m[r.exclusionReason]=(m[r.exclusionReason]||0)+1,m),{}),breakdown=Object.entries(reasons).map(([k,v])=>`${k} ${v} 条`).join('、')||'无';
  const outerProjects=[...new Set(d.usable.map(r=>d.mode==='sub'?(r.subcategory||r.category):r.category))];
  $('#importPreview').innerHTML=`<div class="import-summary"><div>原始笔数<b>${d.rawCount}</b></div><div>可导入收入<b>${d.usable.length}</b></div><div>预计净收益<b>${fmt(incomeSum-lossSum)}</b></div><div>疑似重复<b>${d.candidates.length-d.usable.length}</b></div></div><button class="excluded-review-btn" id="reviewExcluded"><span>已排除 ${d.excluded.length} 条</span><small>${esc(breakdown)}</small><b>查看复核</b></button><p class="muted import-hint">重复记录会自动跳过，只补进新增月份或新增交易；完全相同的合法多笔交易仍按出现次数保留。${selected.length?`已选择 ${selected.length} 条作为亏损纳入。`:''}</p><div class="field"><span>项目展示方式</span><select id="importMode"><option value="parent" ${d.mode==='parent'?'selected':''}>保留大类与子项目（推荐）</option><option value="main" ${d.mode==='main'?'selected':''}>只显示大类</option><option value="sub" ${d.mode==='sub'?'selected':''}>子项目全部放到外层</option></select><small class="field-help">例如“银行 / 工行”：项目页显示银行，点进去显示工行，再点工行查看每笔记录。</small></div><div class="project-structure-preview"><span>导入后外层项目</span><b>${outerProjects.map(esc).join('、')||'无'}</b></div><label class="choice import-goal-choice"><input id="importGoal" type="checkbox" ${d.includeGoal?'checked':''}><span>历史收入计入当前阶段目标</span></label><button class="primary full" id="confirmImport">确认导入</button>`;
  $('#importMode').onchange=e=>{d.mode=e.target.value;renderImportPreview();};$('#importGoal').onchange=e=>d.includeGoal=e.target.checked;$('#reviewExcluded').onclick=renderExcludedReview;$('#confirmImport').onclick=confirmImport;
}
function renderExcludedReview(){
  const d=window._importDraft;if(!d)return;$('#importPreview').innerHTML=`<div class="excluded-head"><div><h3>复核排除记录</h3><p class="muted">普通支出默认不算赚钱收益。若某笔确实是赚钱成本，可勾选作为亏损纳入。</p></div><button class="secondary" id="backImportPreview">返回</button></div><div class="excluded-list">${d.excluded.map(r=>`<label class="excluded-row ${!r.canInclude?'disabled':''}"><input type="checkbox" class="excluded-check" data-index="${r.index}" ${d.manualIncludes.has(r.index)?'checked':''} ${!r.canInclude?'disabled':''}><span><b>${esc(r.exclusionReason)}</b><small>${esc(r.date||'无有效日期')} · ${esc(r.category)}${r.subcategory?` / ${esc(r.subcategory)}`:''}${r.note?` · ${esc(r.note)}`:''}</small></span><strong>${r.amountCents?fmt(r.amountCents):'—'}</strong></label>`).join('')||'<div class="empty">没有排除记录</div>'}</div><div class="sticky-review-actions"><span id="selectedExcludedCount">已选 ${d.manualIncludes.size} 条</span><button class="primary" id="finishExcludedReview">确认复核</button></div>`;const sync=()=>{$$('.excluded-check').forEach(c=>c.checked?d.manualIncludes.add(Number(c.dataset.index)):d.manualIncludes.delete(Number(c.dataset.index)));$('#selectedExcludedCount').textContent=`已选 ${d.manualIncludes.size} 条`;};$$('.excluded-check').forEach(c=>c.onchange=sync);$('#backImportPreview').onclick=renderImportPreview;$('#finishExcludedReview').onclick=()=>{sync();renderImportPreview();};
}
async function confirmImport(){
  const d=window._importDraft;if(!d)return;const mode=d.mode,batchId=uid('batch'),created=[],includeGoal=d.includeGoal,selectedLosses=d.excluded.filter(r=>d.manualIncludes.has(r.index));if(state.settings.startSource==='import'&&!state.incomes.length&&!state.importBatches.length)state.projects=[];function ensure(name,parentId=null){let p=state.projects.find(x=>x.name===name&&(x.parentId||null)===(parentId||null));if(!p){p={id:uid('project'),name,color:parentId?project(parentId).color:COLORS[state.projects.filter(x=>!x.parentId).length%COLORS.length],goalCents:0,unitCents:10000,parentId,archived:false,createdAt:new Date().toISOString()};state.projects.push(p);created.push(p.id);}return p;}const all=[...d.usable.map(r=>({...r,importAmountCents:r.amountCents})),...selectedLosses.map(r=>({...r,importAmountCents:-r.amountCents}))];all.forEach((r,i)=>{let p;if(mode==='main')p=ensure(r.category);else if(mode==='sub')p=ensure(r.subcategory||r.category);else{const main=ensure(r.category);p=r.subcategory?ensure(r.subcategory,main.id):main;}state.incomes.push({id:uid('income'),amountCents:r.importAmountCents,projectId:p.id,date:r.date,note:r.note,countsToGoal:includeGoal,stageId:includeGoal?state.goal.id:null,source:'import',batchId,fingerprint:r.fingerprint,rawTime:r.rawTime,createdAt:new Date().toISOString(),order:Date.now()+i});});const total=all.reduce((s,r)=>s+r.importAmountCents,0);state.importBatches.push({id:batchId,fileName:d.fileName,createdAt:new Date().toISOString(),recordCount:all.length,amountCents:total,createdProjectIds:created,status:'active'});reconcileMilestones();await save();closeModal();render();toast(`已导入 ${d.usable.length} 笔收入${selectedLosses.length?`，纳入 ${selectedLosses.length} 笔亏损`:''}`);delete window._importDraft;
}
function showImportHistory(){ const batches=state.importBatches.slice().reverse();showModal(`<div class="modal-head"><h2>导入批次</h2><button class="close-btn">×</button></div><div class="record-list">${batches.map(b=>`<div class="record"><div><h3>${esc(b.fileName)}</h3><p>${new Date(b.createdAt).toLocaleString('zh-CN')} · ${b.recordCount} 笔 · ${b.status==='undone'?'已撤销':'有效'}</p></div><div><strong>${fmt(b.amountCents)}</strong>${b.status==='active'?`<div><button class="mini-btn undo-batch" data-id="${b.id}">整批撤销</button></div>`:''}</div></div>`).join('')||'<div class="empty">暂无导入记录</div>'}</div>`);$('.close-btn').onclick=closeModal;$$('.undo-batch').forEach(b=>b.onclick=()=>undoBatch(b.dataset.id)); }
async function undoBatch(id){ const b=state.importBatches.find(x=>x.id===id);if(!b||!confirm(`撤销 ${b.recordCount} 笔导入记录吗？手动记录不会受影响。`))return;state.incomes=state.incomes.filter(x=>x.batchId!==id);b.status='undone';b.undoneAt=new Date().toISOString();reconcileMilestones();await save();closeModal();render();toast('已整批撤销'); }

function renderWizard(){
  $('#settingsBtn').hidden=true;$('#searchBtn').hidden=true;$('#incomeFab').hidden=true;$('.bottom-nav').hidden=true;setTitle('欢迎来到海盐记账');
  const steps=[wizardGoal,wizardSource,wizardProjects,wizardMilestones,wizardConfirm];app.innerHTML=`<div class="wizard"><div class="wizard-progress">${steps.map((_,i)=>`<i class="${i<=wizardStep?'done':''}"></i>`).join('')}</div><section class="paper-card stitched"><i class="tape"></i><div id="wizardContent"></div></section></div>`;steps[wizardStep]();
}
function wizardNav(nextText='下一步'){ return `<div class="button-row">${wizardStep?'<button type="button" class="secondary" id="wizardBack">返回</button>':''}<button class="primary" type="submit">${nextText}</button></div>`; }
function wireWizard(form,onNext){ $('#wizardBack')?.addEventListener('click',()=>{wizardStep--;renderWizard();});$(form).onsubmit=async e=>{e.preventDefault();await onNext(new FormData(e.currentTarget));wizardStep++;renderWizard();}; }
function wizardGoal(){ $('#wizardContent').innerHTML=`<h2>先定一个想看见的目标</h2><p class="muted">以后都能改，先从一个舒服的数字开始。</p><form id="wg"><div class="field"><span>目标名称</span><input name="name" value="${esc(state.goal.name)}" required></div><div class="form-grid"><div class="field"><span>目标金额</span><input name="amount" type="number" step="0.01" value="${yuan(state.goal.amountCents)}" required></div><div class="field"><span>每格金额</span><input name="unit" type="number" step="0.01" value="${yuan(state.goal.unitCents)}" required></div></div><div class="field"><span>周期</span><select name="period"><option value="unlimited">不限时间</option><option value="year">今年</option><option value="month">本月</option></select></div>${wizardNav()}</form>`;wireWizard('#wg',async f=>{state.goal.name=f.get('name');state.goal.amountCents=cents(f.get('amount'));state.goal.unitCents=cents(f.get('unit'));state.goal.period=f.get('period');state.goal.startDate=f.get('period')==='month'?today().slice(0,7)+'-01':f.get('period')==='year'?today().slice(0,4)+'-01-01':today();await save();}); }
function wizardSource(){ $('#wizardContent').innerHTML=`<h2>数据从哪里开始？</h2><p class="muted">建议先完成初始化，再到设置里导入账单，导入时可以预览和调整分类。</p><form id="ws"><div class="choice-list">${[['import','一木记账 / Excel / CSV'],['manual','手动建立项目'],['zero','从零开始']].map(([v,n],i)=>`<label class="choice"><input type="radio" name="source" value="${v}" ${i===0?'checked':''}><span><b>${n}</b></span></label>`).join('')}</div>${wizardNav()}</form>`;wireWizard('#ws',async f=>{state.settings.startSource=f.get('source');await save();}); }
function wizardProjects(){ if(state.settings.startSource==='import'){ $('#wizardContent').innerHTML=`<h2>项目会从账单自动建立</h2><p class="muted">导入时会按账单中的大类和子分类生成项目，不需要在这里提前填写，避免出现重复或多余项目。</p><form id="wp"><div class="notice">完成初始化后，到设置里选择账单；确认前会先显示即将生成的外层项目。</div>${wizardNav()}</form>`;wireWizard('#wp',async()=>{state.projects=[];await save();});return;} $('#wizardContent').innerHTML=`<h2>先放几个项目篮子</h2><p class="muted">每行一个主项目，例如：银行、羊毛、卡券、广告。也可以留空，之后再建。</p><form id="wp"><div class="field"><span>主项目（每行一个）</span><textarea name="projects" placeholder="银行\n羊毛\n广告">${state.projects.filter(p=>!p.parentId).map(p=>p.name).join('\n')}</textarea></div>${wizardNav()}</form>`;wireWizard('#wp',async f=>{const names=String(f.get('projects')||'').split(/\n/).map(s=>s.trim()).filter(Boolean);state.projects=names.map((name,i)=>state.projects.find(p=>p.name===name&&!p.parentId)||{id:uid('project'),name,color:COLORS[i%COLORS.length],goalCents:0,unitCents:state.goal.unitCents,parentId:null,archived:false,createdAt:new Date().toISOString()});await save();}); }
function wizardMilestones(){ $('#wizardContent').innerHTML=`<h2>留几个值得庆祝的节点</h2><p class="muted">达到后会自动记录。可修改、增删，也可以留空跳过。</p><form id="wm"><div class="field"><span>总目标里程碑（用逗号分隔）</span><input name="milestones" value="100,500,1000,3000,5000,10000"></div>${wizardNav()}</form>`;wireWizard('#wm',async f=>{const vals=String(f.get('milestones')||'').split(/[,，\s]+/).map(cents).filter(Boolean);state.milestones=state.milestones.filter(m=>m.ownerType!=='goal');vals.forEach(v=>state.milestones.push({id:uid('milestone'),ownerType:'goal',ownerId:state.goal.id,amountCents:v}));await save();}); }
function wizardConfirm(){
  $('#wizardContent').innerHTML=`<h2>准备好啦</h2><div class="metric-grid"><div class="metric"><span>总目标</span><b>${fmt(state.goal.amountCents)}</b></div><div class="metric"><span>每格</span><b>${fmt(state.goal.unitCents)}</b></div><div class="metric"><span>主项目</span><b>${state.projects.length}</b></div><div class="metric"><span>里程碑</span><b>${state.milestones.length}</b></div></div><div class="notice">数据会保存在此浏览器。完成后可在设置中导入真实账单和导出备份。</div><form id="wc">${wizardNav('进入首页')}</form>`;
  $('#wizardBack')?.addEventListener('click',()=>{wizardStep--;renderWizard();});
  $('#wc').onsubmit=async e=>{e.preventDefault();state.initialized=true;await save();$('.bottom-nav').hidden=false;$('#settingsBtn').hidden=false;$('#incomeFab').hidden=false;setRoute('home');};
}

$('#incomeFab').addEventListener('click',()=>showIncomeForm()); $('#searchBtn').addEventListener('click',showSearch); $('#settingsBtn').addEventListener('click',showSettings); $('#backBtn').addEventListener('click',()=>setRoute(route.page));
$$('.bottom-nav button').forEach(b=>b.addEventListener('click',()=>setRoute(b.dataset.page))); modal.addEventListener('click',e=>{if(e.target===modal)closeModal();});

(async function init(){ try{state=await dbGet(STATE_KEY)||emptyState();migrateStageIds();migrateImportedProjectCategories();reconcileMilestones();await save();}catch(e){console.error(e);toast('本地数据库初始化失败');} render(); })();
