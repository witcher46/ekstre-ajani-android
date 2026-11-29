import {maskPdfRows,pdfIdentityKeyId,isUnmaskedQnbLegacyReference,maskPaymentIdentifiers} from './privacy.mjs';
import {qnbDamagedPayment} from './qnb-payment.mjs';
import {validateBalanceApprovals} from './balance-approval-storage.mjs';

export const merchantKey=value=>String(value??'').normalize('NFKD').replace(/\p{M}/gu,'').replace(/ı/g,'i').toUpperCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export const categories=['Market / Gıda','Dışarıda yeme','Akaryakıt','Fatura / İnternet','Abonelik','Oyun / Dijital','Online alışveriş','Ulaşım','Sağlık','Giyim','Ev / Kira','Eğitim','Faiz / Ücret','Diğer'];
export const id=()=>crypto.randomUUID();
export const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
export function money(input,{wide=false}={}){
 const value=String(input).trim();
 const plain=(wide?/^([+-]?)(\d{1,14})(?:[,.](\d{1,2}))?$/:/^([+-]?)(\d{1,10})(?:[,.](\d{1,2}))?$/).exec(value);
 const turkish=/^([+-]?)(\d{1,3}(?:\.\d{3})+),(\d{1,2})$/.exec(value);
 const english=/^([+-]?)(\d{1,3}(?:,\d{3})+)\.(\d{1,2})$/.exec(value);
 const match=plain||turkish||english;
 if(!match)throw Error('Tutarın ayraçlarını kontrol et. Örneğin 1234,56 yaz ve en fazla iki ondalık basamak kullan.');
 const [,sign,whole,fraction='']=match;
 const digits=whole.replace(/[.,]/g,'');
 const maxDigits=wide?14:10;
 if(digits.length>maxDigits)throw Error(`Tutar en fazla ${maxDigits} tam basamak içerebilir.`);
 const amount=Number(digits+fraction.padEnd(2,'0'));
 if(!Number.isSafeInteger(amount))throw Error('Tutar güvenli kuruş sınırını aşıyor.');
 return sign==='-'&&amount!==0?-amount:amount;
}
// Keep ordinary totals as numbers and widen only when the exact sum needs it.
export function addCents(a,b){
 if(typeof a==='number'&&typeof b==='number'){
  const sum=a+b;
  if(Number.isSafeInteger(sum))return sum;
 }
 const sum=BigInt(a)+BigInt(b),n=Number(sum);
 return Number.isSafeInteger(n)?n:sum;
}
export const positiveCents=n=>n>0?n:0;
export const absCents=n=>n<0?-n:n;
export const compareCents=(a,b)=>a<b?-1:a>b?1:0;
const lira=new Intl.NumberFormat('tr-TR',{style:'currency',currency:'TRY'});
function moneyParts(amount){
 const value=BigInt(absCents(amount));
 return {whole:value/100n,fraction:String(value%100n).padStart(2,'0')};
}
export function decimalMoney(amount){
 const {whole,fraction}=moneyParts(amount);
 return `${amount<0?'-':''}${whole}.${fraction}`;
}
export function formatMoney(amount){
 const {whole,fraction}=moneyParts(amount);
 const signed=amount<0?(whole===0n?-0:-whole):whole;
 return lira.formatToParts(signed).map(part=>part.type==='fraction'?fraction:part.value).join('');
}
export const validDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export const empty=()=>({format:'ekstre-android',version:1,accounts:[],transactions:[],statements:[],budgets:{},subscriptions:[],categories:[...categories]});
const text=(s,n=200)=>typeof s==='string'&&s.length<=n;
const cents=n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e12;
const observationFields=['observedDate','observedAmountCents','sourceKind','note'];
const observationSources={bank:['bankDocument','manualBank'],cash:['cashCount']};
const observationTimestamp=value=>typeof value==='string'&&
 /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
 Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;

function validateBalanceReconciliation(state){
 const section=state.balanceReconciliation;
 if(!section||!Array.isArray(section.observations)||section.observations.length>50000){
  throw Error('Bakiye gözlemleri bölümü eksik veya geçersiz.');
 }
 const types=new Map(state.accounts.map(a=>[a.id,a.type]));
 const ids=new Set();
 for(const row of section.observations){
  if(!row||!text(row.id)||!row.id||/[^A-Za-z0-9_-]/.test(row.id)||ids.has(row.id)||
     !['anchor','observation'].includes(row.role)||
     !observationSources[types.get(row.accountId)]?.includes(row.sourceKind)||
     !validDate(row.observedDate)||!Number.isSafeInteger(row.observedAmountCents)||
     (row.note!==undefined&&!text(row.note,2000))){
   throw Error('Bakiye gözlemi veya bağlı hesap geçersiz.');
  }
  if(!observationTimestamp(row.createdAt)||!observationTimestamp(row.updatedAt)||
     row.updatedAt<row.createdAt){
   throw Error('Bakiye gözleminin kayıt zamanı geçersiz.');
  }
  ids.add(row.id);
 }
}

export function validate(s){
 if(!s||s.format!=='ekstre-android')throw Error('Bu dosya Android cüzdan yedeği değil.');
 if(![1,2,3,4,5].includes(s.version))throw Error('Bu Android cüzdan yedeği sürümü desteklenmiyor.');
 for(const k of ['accounts','transactions','statements','subscriptions','categories'])if(!Array.isArray(s[k])||s[k].length>50000)throw Error('Yedek yapısı veya boyutu geçersiz.');
 if(!s.budgets||typeof s.budgets!=='object'||Array.isArray(s.budgets))throw Error('Bütçe verisi geçersiz.');
 const ids=new Set();for(const a of s.accounts){if(!text(a.id)||ids.has(a.id)||!text(a.name)||!a.name.trim()||!['card','bank','cash'].includes(a.type)||!cents(a.opening))throw Error('Hesap kaydı geçersiz.');ids.add(a.id);}
 if(s.version>=2)validateBalanceReconciliation(s);
 if(s.version>=3)validateBalanceApprovals(s.balanceReconciliation.approvals);
 if(s.version===5)validateSavingsGoals(s);
 const txids=new Set();for(const t of s.transactions){if(!text(t.id)||txids.has(t.id)||!ids.has(t.account)||!validDate(t.date)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(t.period)||!text(t.desc,500)||!text(t.category)||!text(t.note??'',2000)||!cents(t.amount)||t.amount<0||!['expense','income','refund','cardPayment','payment','transfer'].includes(t.kind))throw Error('İşlem kaydı geçersiz.');if(['payment','transfer'].includes(t.kind)&&(!ids.has(t.target)||t.target===t.account))throw Error('Hedef hesap geçersiz.');if(t.installment&&!/^\d{1,3}\/\d{1,3}$/.test(t.installment))throw Error('Taksit geçersiz.');txids.add(t.id);}
 const statementIds=new Set();
 for(const st of s.statements){
  if(!st||!text(st.id)||!ids.has(st.account)||!validDate(st.cut)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(st.period)||!(st.debt===null||cents(st.debt))||!(st.due===null||validDate(st.due)))throw Error('Ekstre kaydı geçersiz.');
  if(statementIds.has(st.id))throw Error('Ekstre kimliği birden fazla kayıtta kullanılmış.');
  statementIds.add(st.id);
 }
 for(const [k,v] of Object.entries(s.budgets))if(!/^\d{4}-(0[1-9]|1[0-2])\|.{1,200}$/.test(k)||!cents(v)||v<0)throw Error('Bütçe kaydı geçersiz.');
 const subscriptionIds=new Set();
 for(const r of s.subscriptions){
  if(!r||!text(r.id)||!text(r.name)||!ids.has(r.account)||!validDate(r.next)||!cents(r.amount)||r.amount<=0)throw Error('Abonelik geçersiz.');
  if(subscriptionIds.has(r.id))throw Error('Abonelik kimliği birden fazla kayıtta kullanılmış.');
  subscriptionIds.add(r.id);
 }
 if(s.categories.some(c=>!text(c)||!c.trim())||new Set(s.categories).size!==s.categories.length)throw Error('Kategori listesi geçersiz.');
 if(s.merchantCategoryRules!==undefined){
  if(!Array.isArray(s.merchantCategoryRules)||s.merchantCategoryRules.length>50000)throw Error('Satıcı kategori kuralları geçersiz.');
  const keys=new Set(),ids=new Set(),allowed=new Set(s.categories);
  for(const rule of s.merchantCategoryRules){
   if(!rule||!text(rule.id)||!rule.id||ids.has(rule.id)||!text(rule.merchant,500)||!allowed.has(rule.category))throw Error('Satıcı kategori kuralı geçersiz.');
   const key=merchantKey(rule.merchant);
   if(!key||keys.has(key))throw Error('Bu satıcı için zaten bir kategori kuralı var.');
   ids.add(rule.id);keys.add(key);
  }
 }
 if(s.incomeCategories!==undefined&&(!Array.isArray(s.incomeCategories)||s.incomeCategories.length>50000||s.incomeCategories.some(c=>!text(c)||!c.trim())||new Set(s.incomeCategories).size!==s.incomeCategories.length))throw Error('Gelir kategorileri geçersiz.');
 if(s.incomePlans!==undefined){
  if(!Array.isArray(s.incomePlans)||s.incomePlans.length>50000)throw Error('Gelir planları geçersiz.');
  const planIds=new Set();for(const p of s.incomePlans){if(!text(p.id)||!p.id||planIds.has(p.id)||!text(p.name)||!p.name.trim()||!s.accounts.some(a=>a.id===p.account&&a.type!=='card')||!cents(p.amount)||p.amount<=0||!validDate(p.next)||(p.category!==undefined&&!text(p.category))||(p.billingDay!==undefined&&(!Number.isInteger(p.billingDay)||p.billingDay<1||p.billingDay>31)))throw Error('Gelir planı geçersiz.');planIds.add(p.id);}
 }
 const plans=new Map();
 const links=new Map(),byId=new Map(s.transactions.map(t=>[t.id,t]));
 for(const t of s.transactions){
  // Legacy target metadata is inert unless it resolves to a ledger account.
  validateKind(s,t,{allowInertTarget:true});
  if(t.installmentPlan!==undefined){
   if(!text(t.installmentPlan)||!t.installmentPlan||t.kind!=='expense'||!isCardTransaction(s,t)||sourceOf(t)!=='manual'||!t.installment||t.amount<=0)throw Error('Taksit planı kaydı geçersiz.');
   if(!plans.has(t.installmentPlan))plans.set(t.installmentPlan,[]);
   plans.get(t.installmentPlan).push(t);
  }
  if(t.linkedTo!==undefined){
   const target=byId.get(t.linkedTo);
   if(!text(t.linkedTo)||!t.linkedTo||!target||target===t||target.linkedTo||
      (t.matchStatus!==undefined&&t.matchStatus!=='linked')||t.matchCandidates!==undefined){
    throw Error('Yedekte geçersiz işlem bağlantısı var.');
   }
   appendToGroup(links,target,t);
  }
  if(t.matchStatus!==undefined&&!['pending','linked','distinct'].includes(t.matchStatus))throw Error('Eşleşme durumu geçersiz.');
  if(t.matchStatus==='linked'&&!t.linkedTo)throw Error('Eşleşme hedefi eksik.');
  if(t.matchStatus==='pending'&&(!Array.isArray(t.matchCandidates)||(!t.matchCandidates.length&&t.matchReason!=='sourceChanged'&&!isCsvReview(t))||t.matchCandidates.some(x=>!txids.has(x)||x===t.id)))throw Error('İnceleme adayı geçersiz.');
  if(t.csvSourceId!==undefined&&(!text(t.csvSourceId)||!t.csvSourceId.trim()||sourceOf(t)!=='csv'))throw Error('CSV kaynak işlem kimliği geçersiz.');
  if(t.csvBatchId!==undefined&&(!text(t.csvBatchId)||!t.csvBatchId.trim()||sourceOf(t)!=='csv'||t.csvSourceId!==undefined))throw Error('CSV aktarım kimliği geçersiz.');
 }
 validateLinkGroups(s,links);
 if(s.version>=4)validateExpenseAllocations(s,byId,links);
 if(s.csvDismissals!==undefined){
  if(!Array.isArray(s.csvDismissals)||s.csvDismissals.length>50000)throw Error('CSV inceleme kayıtları geçersiz.');
  const cardIds=new Set(s.accounts.filter(a=>a.type==='card').map(a=>a.id));
  for(const receipt of s.csvDismissals){
   if(!cardIds.has(readCsvDismissal(receipt).account))throw Error('CSV inceleme kaydının kartı bulunamadı.');
  }
 }
 for(const [plan,rows] of plans){
  rows.sort((a,b)=>a.date.localeCompare(b.date));
  const first=rows[0],day=Number(first.date.slice(8,10));
  let date=first.date;
  if(first.id!==plan||rows.length<2||rows.length>120)throw Error('Taksit planı eksik veya geçersiz.');
  for(const [i,row] of rows.entries()){
   if(row.account!==first.account||row.date!==date||row.period!==date.slice(0,7)||row.installment!==`${i+1}/${rows.length}`)throw Error('Taksit planı eksik veya geçersiz.');
   date=nextMonth(date,day);
  }
 }
 return s;
}
export function merchantRule(s,merchant){
 const key=merchantKey(merchant);
 return s.merchantCategoryRules?.find(r=>merchantKey(r.merchant)===key);
}
// Recognize a branch suffix only when a store number is followed by a known province.
const branchProvinces=new Set((
 'ADANA ADIYAMAN AFYON AFYONKARAHISAR AGRI AKSARAY AMASYA ANKARA ANTALYA ARDAHAN ARTVIN AYDIN '+
 'BALIKESIR BARTIN BATMAN BAYBURT BILECIK BINGOL BITLIS BOLU BURDUR BURSA CANAKKALE CANKIRI CORUM '+
 'DENIZLI DIYARBAKIR DUZCE EDIRNE ELAZIG ERZINCAN ERZURUM ESKISEHIR GAZIANTEP GIRESUN GUMUSHANE '+
 'HAKKARI HATAY IGDIR ISPARTA ISTANBUL IZMIR KAHRAMANMARAS KARABUK KARAMAN KARS KASTAMONU KAYSERI '+
 'KIRIKKALE KIRKLARELI KIRSEHIR KILIS KOCAELI KONYA KUTAHYA MALATYA MANISA MARDIN MERSIN MUGLA MUS '+
 'NEVSEHIR NIGDE ORDU OSMANIYE RIZE SAKARYA SAMSUN SIIRT SINOP SIVAS SANLIURFA SIRNAK TEKIRDAG TOKAT '+
 'TRABZON TUNCELI USAK VAN YALOVA YOZGAT ZONGULDAK'
).split(' '));
const genericMerchantNames=new Set(['POS','POS SATIS','SANAL POS','MARKET','SUPERMARKET','MAGAZA','ISYERI',
 'KARTLI ALISVERIS','ALISVERIS','ODEME','SATIS','HARCAMA','SUBE','KREDI KARTI']);
function branchMerchantName(key){
 const match=/^(.+?) (?:SUBE )?[0-9]{3,6} ([A-Z]+)$/.exec(key);
 if(!match)return null;
 const [,name,province]=match;
 return /\p{L}/u.test(name)&&!genericMerchantNames.has(name)&&branchProvinces.has(province)?name:null;
}
export function suggestCategory(s,merchant){
 return categorySuggestion(s,merchant)?.category??null;
}
function mergeBranchRule(current,category,source,autoApplyPdf=false){
 if(current===undefined)return {category,source,autoApplyPdf};
 if(current===null||current.category!==category)return null;
 if(current.source!==source)current.source='parent-and-sibling';
 current.autoApplyPdf&&=autoApplyPdf;
 return current;
}
export function categorySuggestion(s,merchant){
 return matchCategory(merchant,()=>merchantRule(s,merchant),name=>{
  let match;
  for(const rule of s.merchantCategoryRules??[]){
   const key=merchantKey(rule.merchant);
   if(key===name)match=mergeBranchRule(match,rule.category,'parent');
   else if(branchMerchantName(key)===name)match=mergeBranchRule(match,rule.category,'sibling');
   if(match===null)return null;
  }
  return match;
 });
}
function matchCategory(merchant,exactRule,branchMatch,{includeConflicts=false,includeAutomation=false}={}){
 const key=merchantKey(merchant),exact=exactRule(key);
 if(exact)return {category:exact.category,match:'merchant',source:'exact',...(includeAutomation&&{autoApplyPdf:exact.autoApplyPdf===true})};
 const name=branchMerchantName(key);
 if(!name)return null;
 const branch=branchMatch(name);
 if(branch===null&&includeConflicts)return {source:'conflict'};
 return branch?.category==null?null:{category:branch.category,match:'branch',source:branch.source,...(includeAutomation&&{autoApplyPdf:branch.autoApplyPdf})};
}
export function indexCategorySuggestions(s,options){
 const rules=new Map(),branches=new Map();
 const record=(name,rule,source)=>{
  const previous=branches.get(name);
  const next=mergeBranchRule(previous,rule.category,source,rule.autoApplyPdf===true);
  if(next!==previous)branches.set(name,next);
 };
 for(const rule of s.merchantCategoryRules??[]){
  const key=merchantKey(rule.merchant),name=branchMerchantName(key);
  if(!rules.has(key))rules.set(key,rule);
  record(key,rule,'parent');
  if(name)record(name,rule,'sibling');
 }
 return merchant=>matchCategory(merchant,key=>rules.get(key),name=>branches.get(name),options);
}
export function saveMerchantRule(s,merchant,category,ruleId,{autoApplyPdf}={}){
 const next=structuredClone(s);
 next.merchantCategoryRules??=[];
 const rule={id:ruleId||id(),merchant:String(merchant).trim(),category};
 const index=next.merchantCategoryRules.findIndex(r=>r.id===ruleId);
 if(ruleId&&index<0)throw Error('Düzenlenecek kural bulunamadı.');
 if((autoApplyPdf??next.merchantCategoryRules[index]?.autoApplyPdf)===true)rule.autoApplyPdf=true;
 if(index>=0)next.merchantCategoryRules[index]=rule;
 else next.merchantCategoryRules.push(rule);
 return validate(next);
}
export function removeMerchantRule(s,ruleId){
 const next=structuredClone(s);
 next.merchantCategoryRules=(next.merchantCategoryRules||[]).filter(r=>r.id!==ruleId);
 return validate(next);
}
export function activeExpenseCategory(s,preferred){
 if(s.categories.includes(preferred))return preferred;
 return s.categories.includes('Diğer')?'Diğer':'';
}
function expenseCategoryName(s,newName,existing){
 const name=String(newName??'').trim();
 if(!name||name.length>200)throw Error('Geçerli bir kategori adı gir.');
 if(name===existing)return name;
 if(name==='Toplam')throw Error('“Toplam” aylık toplam bütçesi için ayrılmıştır.');
 if(s.categories.includes(name))throw Error('Bu gider kategorisi zaten var.');
 return name;
}
export function addExpenseCategory(s,newName){
 const name=expenseCategoryName(s,newName);
 return validate({...s,categories:[...s.categories,name]});
}
export function renameExpenseCategory(s,category,newName){
 if(!s.categories.includes(category))throw Error('Gider kategorisi bulunamadı.');
 const name=expenseCategoryName(s,newName,category);
 if(name===category)return s;
 const next=structuredClone(s);
 next.categories=next.categories.map(c=>c===category?name:c);
 for(const row of next.transactions){
  if((row.kind==='expense'||row.kind==='refund')&&row.category===category)row.category=name;
  for(const allocation of allocationsFor(next,row)??[]){
   if(allocation.category===category)allocation.category=name;
  }
 }
 for(const row of [...next.subscriptions,...(next.merchantCategoryRules??[])]){
  if(row.category===category)row.category=name;
 }
 // The reserved monthly total is independent of any expense category label.
 if(category!=='Toplam'){
  for(const [key,amount] of Object.entries(next.budgets)){
   if(key.slice(8)!==category)continue;
   const target=key.slice(0,8)+name;
   if(Object.hasOwn(next.budgets,target))throw Error('Yeni kategori adı bir bütçe ile çakışıyor.');
   next.budgets[target]=amount;
   delete next.budgets[key];
  }
 }
 return validate(next);
}

export function removeExpenseCategory(s,category,{moveRulesTo,removeRules=false}={}){
 if(!s.categories.includes(category))throw Error('Gider kategorisi bulunamadı.');
 if(s.version>=4&&Object.values(s.expenseAllocations).some(parts=>parts.some(part=>part.category===category))){
  throw Error('Bu kategori bir gider bölümünde kullanılıyor. Önce ilgili bölümleri düzenle.');
 }
 const categories=s.categories.filter(c=>c!==category);
 if(!categories.length)throw Error('En az bir gider kategorisi kalmalı.');
 if(moveRulesTo!==undefined&&(!categories.includes(moveRulesTo)||removeRules))throw Error('Başka bir hedef gider kategorisi seç.');
 const next=structuredClone(s);
 if(next.merchantCategoryRules?.some(rule=>rule.category===category)){
  if(removeRules)next.merchantCategoryRules=next.merchantCategoryRules.filter(rule=>rule.category!==category);
  else if(moveRulesTo){
   for(const rule of next.merchantCategoryRules)if(rule.category===category)rule.category=moveRulesTo;
  }else throw Error('Kategoriye bağlı satıcı kurallarını taşı veya kaldır.');
 }
 next.categories=categories;
 return validate(next);
}
export const sourceOf=t=>t.source||(t.statement?'pdf':t.csvKey?'csv':'manual');
export const isFutureManualCardPayment=(t,asOf)=>t.kind==='payment'&&sourceOf(t)==='manual'&&t.date>asOf;
export const effective=t=>!t.linkedTo&&t.matchStatus!=='pending';
const allocationError=()=>Error('Gider bölümleri en az iki geçerli kategori ve pozitif tutar içermeli. Bölümlerin toplamı gider tutarına eşit olmalı.');
const ineligibleAllocation=()=>Error('Yalnızca elle girilen, bağlantısız ve taksitsiz TL giderleri bölümlere ayrılabilir.');

function allocationParent(t){
 return t?.kind==='expense'&&(t.source==null||t.source===''||t.source==='manual')&&effective(t)&&t.matchStatus!=='linked'&&
  (t.currency===undefined||t.currency==='TRY')&&
  ['statement','csvKey','csvSourceId','csvBatchId','importKey','installment','installmentPlan',
   'subscriptionId','subscriptionDue','target'].every(key=>t[key]==null||t[key]==='');
}
export function canAllocateExpense(s,t){
 return allocationParent(t)&&!s.transactions.some(row=>row.linkedTo===t.id);
}
export function allocationsFor(s,t){
 return s.version>=4&&Object.hasOwn(s.expenseAllocations,t.id)?s.expenseAllocations[t.id]:undefined;
}
export function expenseCategoryAmounts(s,t){
 if(t.kind!=='expense'&&t.kind!=='refund')return [];
 return allocationsFor(s,t)??[t];
}
// Category lists show one row per parent, even when that category has several parts.
export function expenseCategoryRow(s,t,category){
 const parts=expenseCategoryAmounts(s,t).filter(part=>part.category===category);
 if(!parts.length)return null;
 if(parts[0]===t)return t;
 return {...t,category,amount:parts.reduce((sum,part)=>addCents(sum,part.amount),0),allocationView:true};
}
function validateExpenseAllocations(s,byId,links){
 const allocations=s.expenseAllocations;
 if(!allocations||typeof allocations!=='object'||Array.isArray(allocations))throw allocationError();
 const categories=new Set(s.categories);
 for(const [id,parts] of Object.entries(allocations)){
  const t=byId.get(id);
  if(!allocationParent(t)||links.has(t))throw ineligibleAllocation();
  if(!Array.isArray(parts)||parts.length<2||parts.length>50000)throw allocationError();
  let remaining=t.amount;
  for(const part of parts){
   if(!part||Object.keys(part).length!==2||!categories.has(part.category)||part.category==='Toplam'||
      !cents(part.amount)||part.amount<=0||part.amount>remaining)throw allocationError();
   remaining-=part.amount;
  }
  if(remaining!==0)throw allocationError();
 }
}
function prepareExpenseAllocationStorage(next,conflictMessage){
 if(next.version>=4)return;
 if(Object.hasOwn(next,'expenseAllocations')||
    (next.version===1&&Object.hasOwn(next,'balanceReconciliation'))||
    (next.version===2&&Object.hasOwn(next.balanceReconciliation,'approvals'))){
  throw Error(conflictMessage);
 }
 next.expenseAllocations={};
 next.balanceReconciliation={observations:[],...next.balanceReconciliation,approvals:next.balanceReconciliation?.approvals??[]};
 next.version=4;
}

function applyExpenseAllocations(next,id,allocations){
 if(allocations===undefined)return;
 if(allocations===null){
  if(next.version>=4)delete next.expenseAllocations[id];
  return;
 }
 prepareExpenseAllocationStorage(next, 'Eski yedekteki ayrılmış alanlar korunuyor. Bu gider bölümlere ayrılamadı.');
 // Legacy IDs can include names such as "__proto__".
 next.expenseAllocations={...next.expenseAllocations,[id]:structuredClone(allocations)};
}
export function postedCardPaymentSources(s,asOf){
 const payments=new Map();
 for(const row of s.transactions){
  if(row.kind==='payment'&&sourceOf(row)==='manual'&&effective(row))payments.set(row.id,row);
 }
 const posted=new Map();
 if(!payments.size)return posted;
 for(const row of s.transactions){
  if(!payments.has(row.linkedTo)||row.kind!=='cardPayment'||row.date>asOf)continue;
  const source=sourceOf(row);
  if(source==='pdf'||(source==='csv'&&!posted.has(row.linkedTo)))posted.set(row.linkedTo,row);
 }
 for(const [id,document] of posted){
  const bank=payments.get(id);
  // Keep a posted card payment in its original month when the bank outflow arrives later.
  if(bank.date<=asOf&&document.date.slice(0,7)>=bank.date.slice(0,7))posted.delete(id);
 }
 return posted;
}
const cardAccount=t=>t.kind==='payment'?t.target:t.account;
const effectKind=t=>['payment','cardPayment'].includes(t.kind)?'cardPayment':t.kind;
const sameTerms=(a,b)=>cardAccount(a)===cardAccount(b)&&effectKind(a)===effectKind(b)&&a.amount===b.amount&&(!a.installment||!b.installment||a.installment===b.installment);
const installmentMonth=t=>t.statement&&t.installment?t.period:t.date.slice(0,7);
export function paymentDatesWithinMatchWindow(first,second){
 return Math.abs(Date.parse(first)-Date.parse(second))<=3*86400000;
}
function sameEconomic(a,b){
 if(!sameTerms(a,b))return false;
 if((a.installmentPlan||b.installmentPlan)&&a.installment&&b.installment){
  return installmentMonth(a)===installmentMonth(b);
 }
 return a.date===b.date||(effectKind(a)==='cardPayment'&&paymentDatesWithinMatchWindow(a.date,b.date));
}
function incompatibleStatementPeriods(a,b){
 const x=sourceOf(a),y=sourceOf(b);
 return effectKind(a)!=='cardPayment'&&a.period!==b.period&&
  ((x==='pdf'&&y==='csv')||(x==='csv'&&y==='pdf'));
}
function incompatibleDocumentPayments(a,b){
 const x=sourceOf(a),y=sourceOf(b);
 return a.kind==='cardPayment'&&b.kind==='cardPayment'&&
  ((x==='pdf'&&y==='csv')||(x==='csv'&&y==='pdf'))&&!sameEconomic(a,b);
}
function connectedLinkRows(target,aliases){
 const connected=[target],remaining=[...aliases];
 if(target.kind==='payment')return [...connected,...remaining];
 while(remaining.length){
  const index=remaining.findIndex(row=>connected.some(other=>sameEconomic(row,other)));
  if(index<0)break;
  connected.push(...remaining.splice(index,1));
 }
 return connected;
}
function validateLinkGroups(s,links){
 if(!links.size)return;
 const statements=new Map(s.statements.map(st=>[st.id,st]));
 const cardIds=new Set(s.accounts.filter(a=>a.type==='card').map(a=>a.id));
 for(const [target,aliases] of links){
  const group=[target,...aliases],kind=effectKind(target);
  const sources=new Set();
  let installment=null;
  for(const row of group){
   const source=sourceOf(row);
   const sourceIdentity={
    manual:!row.statement&&!row.csvKey,
    // A valid legacy PDF payment may not carry a statement reference.
    pdf:!row.csvKey&&(row.statement===undefined||typeof row.statement==='string'&&!!row.statement),
    csv:typeof row.csvKey==='string'&&!!row.csvKey&&!row.statement,
   };
   const validSource=Object.hasOwn(sourceIdentity,source)&&sourceIdentity[source]&&!sources.has(source);
   const validDirection=row.kind==='payment'
    ?row===target&&source==='manual'
    :!row.target&&(row.kind!=='cardPayment'||source!=='manual');
   if(!validSource||!validDirection||!['expense','refund','cardPayment'].includes(kind)||
      !cardIds.has(cardAccount(row))||!sameTerms(row,target)||
      (row.installment&&installment&&row.installment!==installment)){
    throw Error('Yedekte hesap, tür, tutar veya kaynağı uyuşmayan işlem bağlantısı var.');
   }
   if(row.statement){
    const st=statements.get(row.statement);
    if(source!=='pdf'||!st||st.account!==row.account||st.period!==row.period){
     throw Error('Yedekte işlem bağlantısının ekstre dönemi uyuşmuyor.');
    }
   }
   if(source==='csv')validateCsvLinkPeriod(row);
   if(row.installment)installment=row.installment;
   sources.add(source);
  }
  const csv=group.find(row=>sourceOf(row)==='csv'),pdf=group.find(row=>sourceOf(row)==='pdf');
  if(pdf&&csv&&incompatibleDocumentPayments(pdf,csv)){
   throw Error('PDF ve CSV ödemelerinin tarihleri veya işlem bilgileri uyuşmuyor.');
  }
  // Previously confirmed legacy links did not require the two export periods to match.
  if(pdf&&csv?.csvKey.startsWith('["csv-v2",')&&incompatibleStatementPeriods(csv,pdf)){
   throw Error('Yedekte PDF ve CSV ekstre dönemleri uyuşmuyor.');
  }
  if(connectedLinkRows(target,aliases).length!==group.length){
   throw Error('Yedekte tarih veya taksit dönemi uyuşmayan işlem bağlantısı var.');
  }
 }
}
const normalized=s=>String(s??'').replace(/ı/g,'i').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
function originalDescription(t){if(t.sourceDesc!==undefined)return t.sourceDesc;if(t.csvKey){try{const key=JSON.parse(t.csvKey);if(key[1]&&typeof key[1]==='object'&&typeof key[1].desc==='string')return key[1].desc;}catch{}}return t.desc;}
const csvFields=t=>[t.account,t.period,t.kind,t.date,t.amount,normalized(originalDescription(t))];
const csvSignature=t=>JSON.stringify(csvFields(t));
const csvKeyFor=row=>JSON.stringify(['csv-v2',...csvFields(row),row.csvSourceId??null]);
function validateCsvLinkPeriod(row){
 let key;
 try{key=JSON.parse(row.csvKey);}catch{return;}
 if(!Array.isArray(key))return;
 if(key[0]==='csv-v2'){
  if(row.csvKey!==csvKeyFor(row))throw Error('Yedekte CSV işlem bağlantısının kaynağı veya dönemi uyuşmuyor.');
 }else if(key[1]?.period&&key[1].period!==row.period){
  throw Error('Yedekte CSV işlem bağlantısının dönemi uyuşmuyor.');
 }
}
function readCsvDismissal(receipt){
 const invalid=()=>Error('CSV inceleme kaydı geçersiz.');
 if(!Array.isArray(receipt)||receipt.length!==2||!text(receipt[0],5000))throw invalid();
 let key;
 try{key=JSON.parse(receipt[0]);}catch{throw invalid();}
 if(!Array.isArray(key)||key.length!==8||key[0]!=='csv-v2')throw invalid();
 const [,account,period,kind,date,amount,sourceDesc,sourceId]=key;
 const batch=receipt[1];
 if(!text(account)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)||!['expense','refund','cardPayment'].includes(kind)||
    !validDate(date)||!cents(amount)||amount<0||!text(sourceDesc,2000)||
    (sourceId===null?(!text(batch)||!batch.trim()):(batch!==null||!text(sourceId)||!sourceId.trim()))){
  throw invalid();
 }
 return {account,period,kind,date,amount,sourceDesc,csvSourceId:sourceId,csvBatchId:batch};
}
function csvBatchSignature(rows){
 return JSON.stringify(rows.map(csvSignature).sort());
}
function appendToGroup(groups,key,row){
 if(!groups.has(key))groups.set(key,[]);
 groups.get(key).push(row);
}
function matchingRows(rows,t){
 const viaAliases=new Set(),incompatible=new Set();
 for(const row of rows){
  if(row.id===t.id)continue;
  if(sourceOf(row)===sourceOf(t)){
   // A confirmed statement payment uses this source's slot; sibling rows are separate evidence.
   if(row.linkedTo&&t.kind==='cardPayment'&&row.kind==='cardPayment'&&t.statement===row.statement&&t.statement){
    incompatible.add(row.linkedTo);
   }
   continue;
  }
  if(incompatibleStatementPeriods(row,t)||incompatibleDocumentPayments(row,t))incompatible.add(row.linkedTo||row.id);
  if(row.linkedTo&&sameEconomic(row,t))viaAliases.add(row.linkedTo);
 }
 return rows.filter(r=>r.id!==t.id&&effective(r)&&sourceOf(r)!==sourceOf(t)&&
  !incompatible.has(r.id)&&(sameEconomic(r,t)||viaAliases.has(r.id)));
}
function markCandidate(t,rows,{requireManual=false}={}){
 if(t.matchStatus==='distinct'||t.linkedTo)return;
 const candidates=matchingRows(rows,t);
 if(candidates.length&&(!requireManual||candidates.some(r=>sourceOf(r)==='manual'))){
  t.matchStatus='pending';
  t.matchCandidates=candidates.map(r=>r.id);
 }
}
function validateKind(s,t,{allowInertTarget=false}={}){
 const a=s.accounts.find(a=>a.id===t.account);
 if(!a)throw Error('Önce bir hesap ekle.');
 if(t.kind==='income'&&a.type==='card')throw Error('Gelir banka veya nakit hesabına eklenir.');
 if(t.kind==='cardPayment'&&a.type!=='card')throw Error('Ekstre ödemesi bir kredi kartına ait olmalı.');
 if(t.kind==='payment'||t.kind==='transfer'){
  const b=s.accounts.find(a=>a.id===t.target);
  if(!b||a.id===b.id||a.type==='card'||(t.kind==='payment'?b.type!=='card':b.type==='card'))throw Error('Transfer iki banka/nakit hesabı arasında, kart ödemesi banka/nakitten karta yapılır.');
 }else if(t.target!=null&&(!allowInertTarget||s.accounts.some(a=>a.id===t.target)))throw Error('Hedef hesap bağlantısı yalnızca transfer veya kart borcu ödemesinde kullanılabilir.');
}
export function addTransaction(s,t,{editing=false,allocations}={}){
 validateKind(s,t,{allowInertTarget:editing});const next=structuredClone(s),row={...t,id:t.id||id(),period:t.period||t.date.slice(0,7),source:sourceOf(t)};
 if(!editing&&next.transactions.some(alias=>alias.linkedTo===row.id&&!sameEconomic(alias,row)))throw Error('Kaynakla bağlantılı bir tutar, tarih veya hesap değiştirilemez. Önce inceleme kutusundan bağlantıyı ayır.');
 if(!editing&&!row.statement&&!row.csvKey&&!row.matchStatus)markCandidate(row,next.transactions);
 next.transactions.push(row);
 applyExpenseAllocations(next,row.id,allocations);
 return validate(next);
}
export function addInstallmentPlan(s,purchase,count){
 if(purchase.kind!=='expense'||!isCardTransaction(s,purchase))throw Error('Taksit planı için bir kredi kartı seç.');
 if(!validDate(purchase.date))throw Error('İlk taksit tarihini seç.');
 if(!Number.isInteger(count)||count<2||count>120)throw Error('Taksit sayısı 2 ile 120 arasında olmalı.');
 if(!cents(purchase.amount)||purchase.amount<count)throw Error('Her taksit en az 1 kuruş olmalı.');
 const next=structuredClone(s),plan=purchase.id||id(),day=Number(purchase.date.slice(8,10));
 const share=Math.floor(purchase.amount/count);
 let date=purchase.date;
 for(let i=1;i<=count;i++){
  const amount=i===count?purchase.amount-share*(count-1):share;
  const row={...purchase,id:i===1?plan:id(),date,period:date.slice(0,7),amount,
   source:'manual',installment:`${i}/${count}`,installmentPlan:plan};
  markCandidate(row,s.transactions);
  next.transactions.push(row);
  date=nextMonth(date,day);
 }
 return validate(next);
}
export function updateTransaction(s,t,{allocations}={}){
 const old=s.transactions.find(r=>r.id===t.id);
 if(!old)throw Error('Düzenlenecek kayıt bulunamadı.');
 const financialChange=['account','target','date','period','amount','kind','installment','installmentPlan'].some(k=>old[k]!==t[k]);
 const allocationEdit=!!allocationsFor(s,old)||allocations!=null;
 if(allocationEdit&&(financialChange||!canAllocateExpense(s,old)||!allocationParent(t))){
  throw Error('Gider bölümlerini düzenlerken işlemin finansal alanları ve kaynak bağlantısı korunmalı.');
 }
 if(old.installmentPlan&&financialChange)throw Error('Taksit planının tutarı, tarihi ve hesabı tek tek değiştirilemez.');
 if((old.linkedTo||s.transactions.some(r=>r.linkedTo===old.id))&&
    (financialChange||old.linkedTo!==t.linkedTo||old.matchStatus!==t.matchStatus)){
  throw Error('Bağlı kaydın finansal alanları değiştirilemez. Önce bağlantıyı ayır.');
 }
 const next=structuredClone(s);
 next.transactions=next.transactions.filter(r=>r.id!==t.id);
 const row={...t};
 if(financialChange&&sourceOf(old)==='manual'){
  delete row.matchStatus;delete row.matchReason;delete row.matchCandidates;delete row.previousLinkedTo;
  for(const candidate of next.transactions){
   if(candidate.matchCandidates?.includes(row.id)&&!sameEconomic(candidate,row)){
    candidate.matchCandidates=candidate.matchCandidates.filter(id=>id!==row.id);
    if(!candidate.matchCandidates.length)candidate.matchReason='sourceChanged';
   }
  }
  markCandidate(row,next.transactions);
 }
 const updated=addTransaction(next,row,{editing:true,allocations});
 if(allocationEdit)updated.transactions.splice(s.transactions.indexOf(old),0,updated.transactions.pop());
 return updated;
}
export function setTransactionCategory(s,id,category,{confirm=false}={}){
 const row=s.transactions.find(t=>t.id===id);
 if(!row||row.linkedTo||!['expense','refund'].includes(row.kind))throw Error('Bu işlemin kategorisi burada değiştirilemez.');
 if(!s.categories.includes(category))throw Error('Geçerli bir gider kategorisi seç.');
 const categoryConfirmed=confirm&&sourceOf(row)==='pdf';
 if(row.category===category&&(!categoryConfirmed||row.categoryConfirmed===true))return s;
 const updated={...row,category};
 if(categoryConfirmed)updated.categoryConfirmed=true;
 return validate({...s,transactions:s.transactions.map(t=>t===row?updated:t)});
}
function ledgerEffect(t,a){let n=0;if(t.account===a.id)n=a.type==='card'?(t.kind==='expense'?t.amount:['refund','cardPayment'].includes(t.kind)?-t.amount:0):(['income','refund'].includes(t.kind)?t.amount:-t.amount);if(t.target===a.id)n+=a.type==='card'?-t.amount:t.amount;return n;}
export function cardDates(s,posted){
 const cuts=new Map(s.statements.map(st=>[st.id,st.cut]));
 const pdfDates=new Map();
 for(const t of s.transactions)if(sourceOf(t)==='pdf'&&!pdfDates.has(t.linkedTo||t.id)){
  const date=t.kind==='expense'&&t.installment&&t.date.slice(0,7)!==t.period?cuts.get(t.statement)??t.date:t.date;
  pdfDates.set(t.linkedTo||t.id,date);
 }
 return t=>posted?.get(t.linkedTo||t.id)?.date??pdfDates.get(t.linkedTo||t.id)??t.date;
}
export function cardEffectDate(s,t){
 const canonical=t.linkedTo?s.transactions.find(r=>r.id===t.linkedTo)||t:t;
 return cardDates(s,postedCardPaymentSources(s,today()))(canonical);
}
export function cardAfterCut(s,dateOf=cardDates(s)){
 const statementByMovement=new Map();
 for(const row of s.transactions)if(row.statement&&sourceOf(row)==='pdf'){
  statementByMovement.set(row.linkedTo||row.id,row.statement);
 }
 // A PDF row and its linked records are one movement already included in that statement.
 return (row,statement)=>dateOf(row)>statement.cut&&statementByMovement.get(row.linkedTo||row.id)!==statement.id;
}
export function cardStatus(s,account,{asOf=today()}={}){
 const a=s.accounts.find(a=>a.id===(typeof account==='string'?account:account.id));if(!a||a.type!=='card')throw Error('Kredi kartı bulunamadı.');
 const latest=s.statements.filter(st=>st.account===a.id).sort((x,y)=>y.cut.localeCompare(x.cut))[0];
 const currentAnchor=s.statements.filter(st=>st.account===a.id&&st.debt!==null).sort((x,y)=>y.cut.localeCompare(x.cut))[0];
 const posted=postedCardPaymentSources(s,asOf),anchored=latest&&latest.debt!==null;
 const rows=s.transactions.filter(t=>effective(t)&&(!isFutureManualCardPayment(t,asOf)||posted.has(t.id)));
 const cardDate=cardDates(s,posted),afterCut=cardAfterCut(s,cardDate);
 let current=currentAnchor?currentAnchor.debt:a.opening;
 for(const t of rows)if((!t.installmentPlan||cardDate(t)<=asOf)&&(!currentAnchor||afterCut(t,currentAnchor)))current=addCents(current,ledgerEffect(t,a));
 const paidAfterCut=anchored?rows.filter(t=>cardAccount(t)===a.id&&effectKind(t)==='cardPayment'&&afterCut(t,latest)).reduce((n,t)=>addCents(n,t.amount),0):0;
 return {current,statementDebt:latest?.debt??null,statementRemaining:anchored?positiveCents(addCents(latest.debt,-paidAfterCut)):null,paidAfterCut,latest:latest||null,currentAnchor:currentAnchor||null,pending:s.transactions.filter(t=>t.matchStatus==='pending'&&cardAccount(t)===a.id).length};
}
const countsForCashBalance=t=>effective(t)||(t.matchStatus==='pending'&&t.kind==='payment'&&!t.linkedTo);

export function cashBalanceMovementEffect(row,account){
 if((row.account!==account.id&&row.target!==account.id)||!countsForCashBalance(row))return null;
 return ledgerEffect(row,account);
}

export function balance(s,a){
 const asOf=today();
 if(a.type==='card')return cardStatus(s,a,{asOf}).current;
 return s.transactions.filter(t=>countsForCashBalance(t)&&!isFutureManualCardPayment(t,asOf))
  .reduce((n,t)=>addCents(n,ledgerEffect(t,a)),a.opening);
}

export const isSavingsAccount=account=>account.type==='bank'||account.type==='cash';
export const savingsGoals=state=>state.version===5?state.savingsGoals:[];

function validateSavingsGoals(state){
 const goals=state.savingsGoals;
 if(!Array.isArray(goals)||goals.length>50000)throw Error('Birikim hedefleri bölümü geçersiz.');
 const accounts=new Set(state.accounts.filter(isSavingsAccount).map(account=>account.id));
 const ids=new Set();
 for(const goal of goals){
  if(!goal||typeof goal.id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(goal.id)||ids.has(goal.id)||
     !text(goal.name)||!goal.name.trim()||!accounts.has(goal.account)||
     !validDate(goal.due)||!cents(goal.target)||goal.target<=0||!cents(goal.reserved)||goal.reserved<0){
   throw Error('Birikim hedefinin adını, vadesini, tutarlarını ve banka veya nakit hesabını kontrol et.');
  }
  ids.add(goal.id);
 }
}

export function saveSavingsGoal(state,goal){
 const next=structuredClone(state);
 if(next.version<5){
  const conflict='Eski yedekteki ayrılmış alanlar korunuyor. Birikim hedefi kaydedilemedi.';
  if(Object.hasOwn(next,'savingsGoals'))throw Error(conflict);
  prepareExpenseAllocationStorage(next,conflict);
  next.version=5;
  next.savingsGoals=[];
 }
 const index=next.savingsGoals.findIndex(row=>row.id===goal.id);
 if(index<0)next.savingsGoals.push({...goal});
 else next.savingsGoals[index]={...next.savingsGoals[index],...goal};
 return validate(next);
}

export function removeSavingsGoal(state,id){
 if(!savingsGoals(state).some(goal=>goal.id===id))throw Error('Birikim hedefi bulunamadı.');
 return validate({...state,savingsGoals:state.savingsGoals.filter(goal=>goal.id!==id)});
}

export function savingsGoalWarnings(state){
 const totals=new Map();
 for(const goal of savingsGoals(state)){
  totals.set(goal.account,addCents(totals.get(goal.account)??0,goal.reserved));
 }
 const warnings=[];
 for(const account of state.accounts){
  const reserved=totals.get(account.id);
  if(!reserved)continue;
  const available=positiveCents(balance(state,account));
  if(reserved>available)warnings.push({account,reserved,excess:addCents(reserved,-available)});
 }
 return warnings;
}

// Reconstruct from an independently established end-of-day balance and the current ledger.
export function balanceAt(state,accountId,date,{anchor}={}){
 if(!validDate(date))throw Error('Geçerli bir bakiye tarihi seç.');
 const account=state.accounts.find(a=>a.id===accountId);
 if(!account||!['bank','cash'].includes(account.type))throw Error('Tarihli bakiye için banka veya nakit hesabı seç.');
 if(anchor===undefined)return {status:'unavailable',reason:'missing-anchor'};
 if(!anchor||anchor.accountId!==accountId||!validDate(anchor.date)||!Number.isSafeInteger(anchor.amountCents)){
  throw Error('Bakiye dayanağının hesabını, tarihini ve kuruş tutarını kontrol et.');
 }
 if(date<anchor.date)return {status:'unavailable',reason:'before-anchor'};

 let amountCents=anchor.amountCents;
 for(const row of state.transactions){
  // The anchor already includes its closing day. Use the cash movement date.
  if(row.date>anchor.date&&row.date<=date&&countsForCashBalance(row)){
   amountCents=addCents(amountCents,ledgerEffect(row,account));
  }
 }
 return {status:'calculated',amountCents};
}
export function isCardTransaction(s,t){return s.accounts.find(a=>a.id===cardAccount(t))?.type==='card';}
export function reportPeriod(s,t){const group=[t,...s.transactions.filter(r=>r.linkedTo===t.id)],pdf=group.find(r=>sourceOf(r)==='pdf'),csv=group.find(r=>sourceOf(r)==='csv');return pdf?.period??csv?.period??t.period;}
export function calendarPeriods(s){
 const statementPeriods=new Map();
 for(const t of s.transactions){
  if(t.statement&&t.kind==='expense'&&t.installment)statementPeriods.set(t.linkedTo||t.id,t.period);
 }
 return t=>t.kind==='expense'&&t.installment&&!t.installmentPlan&&statementPeriods.has(t.id)?
  statementPeriods.get(t.id):t.date.slice(0,7);
}
export function rowsForPeriod(s,period,mode='calendar'){
 const monthOf=mode==='statement'?t=>reportPeriod(s,t):calendarPeriods(s);
 return s.transactions.filter(t=>effective(t)&&monthOf(t)===period&&(mode!=='statement'||isCardTransaction(s,t)));
}
export function summary(s,period,mode='calendar'){
 const rows=rowsForPeriod(s,period,mode),cats=new Map();let spent=0,refunds=0,income=0;
 for(const t of rows){
  if(t.kind==='income')income=addCents(income,t.amount);
  if(t.kind==='expense')spent=addCents(spent,t.amount);
  if(t.kind==='refund')refunds=addCents(refunds,t.amount);
  for(const {category,amount} of expenseCategoryAmounts(s,t)){
   cats.set(category,addCents(cats.get(category)||0,t.kind==='refund'?-amount:amount));
  }
 }
 return {spent,refunds,income,net:addCents(spent,-refunds),categories:[...cats].sort((a,b)=>compareCents(b[1],a[1]))};
}
export function nextMonth(date,anchorDay=Number(date.slice(8,10))){const d=new Date(date+'T12:00:00Z');d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+1);d.setUTCDate(Math.min(anchorDay,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()));return d.toISOString().slice(0,10);}
export function paySubscription(s,rid,options={}){
 const r=s.subscriptions.find(r=>r.id===rid);if(!r)throw Error('Abonelik bulunamadı.');const due=options.expectedDue||r.next,paidOn=options.paidOn||today();
 if(due!==r.next||s.transactions.some(t=>t.subscriptionId===rid&&t.subscriptionDue===due))throw Error('Bu vade zaten işlendi. Abonelik ekranını yenile.');
 if(!validDate(paidOn))throw Error('Gerçek ödeme tarihini seç.');
 const next=addTransaction(s,{account:r.account,date:paidOn,desc:r.name,amount:r.amount,kind:'expense',category:activeExpenseCategory(s,r.category??'Abonelik'),note:'Abonelik ödemesi',subscriptionId:rid,subscriptionDue:due});
 const sub=next.subscriptions.find(x=>x.id===rid);sub.billingDay=r.billingDay||Number(due.slice(8,10));sub.next=nextMonth(due,sub.billingDay);sub.lastPaidOn=paidOn;return next;
}
function reopenSource(row){
 row.previousLinkedTo=row.linkedTo;
 delete row.linkedTo;
 row.matchStatus='pending';
 row.matchReason='sourceChanged';
 row.matchCandidates=[];
}
function repairReferences(s){
 const byId=new Map(s.transactions.map(row=>[row.id,row])),links=new Map();
 for(const row of s.transactions){
  if(row.linkedTo){
   const target=byId.get(row.linkedTo);
   if(target)appendToGroup(links,target,row);
   else reopenSource(row);
  }
  if(row.matchStatus==='pending'){
   row.matchCandidates=(row.matchCandidates||[]).filter(id=>byId.has(id)&&id!==row.id);
   if(!row.matchCandidates.length&&!isCsvReview(row))row.matchReason='sourceChanged';
  }
 }
 for(const [target,aliases] of links){
  const connected=new Set(connectedLinkRows(target,aliases));
  // If a removed source was the only link, leave the dependent row in review.
  for(const row of aliases)if(!connected.has(row))reopenSource(row);
 }
 return s;
}
function isCsvReview(row){return row.matchStatus==='pending'&&['csvRepeatedRow','csvSourceConflict'].includes(row.matchReason);}
export function repointCandidates(s,oldIds,canonicalId){
 const replaced=new Set(oldIds);
 for(const row of s.transactions){
  if(row.matchStatus!=='pending'||!row.matchCandidates?.some(id=>replaced.has(id)))continue;
  row.matchCandidates=[...new Set(row.matchCandidates.map(id=>replaced.has(id)?canonicalId:id))].filter(id=>id!==row.id);
  if(!row.matchCandidates.length)row.matchReason='sourceChanged';
 }
}
export function resolveCandidate(s,tid,decision,targetId){
 const next=structuredClone(s),row=next.transactions.find(t=>t.id===tid);if(!row)throw Error('İncelenecek aday bulunamadı.');
 if(decision==='unlink'&&row.linkedTo){const target=row.linkedTo;row.previousLinkedTo=target;delete row.linkedTo;row.matchStatus='pending';row.matchCandidates=[target];return validate(repairReferences(preferPdfAcrossCut(next)));}
 if(row.matchStatus!=='pending')throw Error('İncelenecek aday bulunamadı.');
 if(decision==='link'){
  const target=next.transactions.find(t=>t.id===targetId);
  if(target&&allocationsFor(next,target))throw Error('Kaynak bağlamadan önce gider bölümlerini kaldır.');
  const aliases=next.transactions.filter(t=>t.linkedTo===targetId);
  const members=[row,...(target?[target]:[]),...aliases,...next.transactions.filter(t=>t.linkedTo===row.id)];
  const pdf=members.find(t=>sourceOf(t)==='pdf'),csv=members.find(t=>sourceOf(t)==='csv');
  if(pdf&&csv&&incompatibleDocumentPayments(pdf,csv)){
   throw Error('PDF ve CSV ödemelerinin tarihleri veya işlem bilgileri uyuşmuyor.');
  }
  if(pdf&&csv&&incompatibleStatementPeriods(pdf,csv)){
   throw Error('Farklı PDF ve CSV ekstre dönemleri tek işleme bağlanamaz.');
  }
  const previouslyConfirmed=target&&effectKind(row)==='cardPayment'&&sameTerms(row,target)&&(row.previousLinkedTo===target.id||target.previousLinkedTo===row.id);
  if(!target||!effective(target)||!row.matchCandidates?.includes(targetId)||
     (![target,...aliases].some(t=>sameEconomic(row,t))&&!previouslyConfirmed))throw Error('Geçerli ve aynı tutarlı eşleşme seç.');
  const periods=new Set(members.filter(t=>sourceOf(t)==='pdf').map(t=>t.period));if(periods.size>1)throw Error('Farklı ekstre dönemleri tek işleme bağlanamaz. Belgeleri kontrol et.');
  const sources=members.map(sourceOf);
  if(new Set(sources).size!==sources.length)throw Error('Bu işleme aynı kaynaktan bir satır zaten bağlı. Ekstredeki ayrı hareketi kontrol et.');
  const canonical=sourceOf(row)==='manual'&&sourceOf(target)!=='manual'?row:target,alias=canonical===row?target:row;
  if(!canonical.installment&&alias.installment)canonical.installment=alias.installment;
  for(const member of next.transactions.filter(t=>t.linkedTo===alias.id))member.linkedTo=canonical.id;
  alias.linkedTo=canonical.id;
  alias.matchStatus='linked';
  delete alias.matchCandidates;delete alias.matchReason;
  if(canonical.matchStatus==='pending')delete canonical.matchStatus;
  delete canonical.matchCandidates;delete canonical.matchReason;
  repointCandidates(next,[alias.id],canonical.id);
 }else if(decision==='distinct'){row.matchStatus='distinct';delete row.linkedTo;}else throw Error('Aynı veya ayrı işlem kararını seç.');delete row.matchCandidates;delete row.matchReason;return validate(next);
}
export function transactionRemovalRows(s,tid){
 const plan=s.transactions.find(t=>t.id===tid)?.installmentPlan;
 return s.transactions.filter(t=>t.id===tid||(plan&&t.installmentPlan===plan));
}
export function removeTransaction(s,tid){
 const removed=new Set(transactionRemovalRows(s,tid).map(t=>t.id));
 const next=structuredClone(s);
 const removedRow=next.transactions.find(row=>row.id===tid);
 if(removedRow&&(removedRow.csvSourceId||removedRow.csvBatchId)&&isCsvReview(removedRow)){
  next.csvDismissals??=[];
  next.csvDismissals.push([csvKeyFor(removedRow),removedRow.csvBatchId??null]);
 }
 next.transactions=next.transactions.filter(t=>!removed.has(t.id));
 if(next.version>=4)for(const id of removed)delete next.expenseAllocations[id];
 return validate(repairReferences(next));
}
function collectAmbiguousStatementPayments(s){
 const byId=new Map(),pendingByCandidate=new Map(),linkedTargets=new Set();
 for(const row of s.transactions){
  byId.set(row.id,row);
  if(row.linkedTo)linkedTargets.add(row.linkedTo);
  if(row.kind==='cardPayment'&&row.statement&&sourceOf(row)==='pdf'&&row.matchStatus==='pending'&&
     !row.matchReason&&!row.previousLinkedTo&&row.matchCandidates?.length===1){
   appendToGroup(pendingByCandidate,row.matchCandidates[0],row);
  }
 }
 if(!pendingByCandidate.size)return;
 for(const bank of s.transactions){
  if(bank.kind!=='payment'||sourceOf(bank)!=='manual'||bank.linkedTo||linkedTargets.has(bank.id))continue;
  const direct=pendingByCandidate.get(bank.id)||[];
  let documents=direct;
  if(bank.matchStatus){
   if(bank.matchStatus!=='pending'||bank.matchReason||bank.matchCandidates?.length!==1)continue;
   // Older imports repointed the other pending PDF rows to this first PDF candidate.
   const first=byId.get(bank.matchCandidates[0]);
   if(!first||first.kind!=='cardPayment'||!first.statement||sourceOf(first)!=='pdf'||first.matchStatus||first.linkedTo)continue;
   documents=[first,...direct,...(pendingByCandidate.get(first.id)||[])];
  }
  if(documents.length<2||!documents.every(row=>row.statement===documents[0].statement&&
     !linkedTargets.has(row.id)&&sameEconomic(row,bank)))continue;
  // The bank has one unresolved decision. Each PDF row is evidence in its own right.
  bank.matchStatus='pending';
  bank.matchCandidates=documents.map(row=>row.id);
  for(const row of documents){
   delete row.matchStatus;delete row.matchCandidates;
  }
 }
}

function preferPdfAcrossCut(s){
 collectAmbiguousStatementPayments(s);
 const afterCut=cardAfterCut(s);
 for(const row of s.transactions.filter(t=>t.matchStatus==='pending'&&sourceOf(t)==='pdf')){
  const latest=s.statements.filter(st=>st.account===row.account&&st.debt!==null).sort((a,b)=>b.cut.localeCompare(a.cut))[0];
  if(!latest)continue;
  const candidates=s.transactions.filter(t=>row.matchCandidates?.includes(t.id)&&effective(t)&&
   (row.kind==='cardPayment'||(row.kind==='expense'&&row.installment&&t.installmentPlan)));
  if(!candidates.some(t=>afterCut(t,latest)!==afterCut(row,latest)))continue;
  for(const t of candidates){
   t.matchStatus='pending';t.matchCandidates=[row.id];
  }
  delete row.matchStatus;delete row.matchCandidates;delete row.matchReason;
  repointCandidates(s,candidates.map(t=>t.id),row.id);
 }
 return s;
}
const legacyMatchKey=t=>JSON.stringify([cardAccount(t),effectKind(t),t.amount]);
export function reviewLegacy(s){
 const next=structuredClone(s),candidates=next.transactions.filter(t=>t.matchStatus!=='distinct');
 const imports=candidates.filter(t=>!t.matchStatus&&!t.linkedTo&&sourceOf(t)!=='manual');
 if(imports.length){
  const byTerms=new Map();
  // Validated aliases share these terms with their targets. Keep ledger order in each group.
  for(const row of candidates)appendToGroup(byTerms,legacyMatchKey(row),row);
  for(const t of imports){
   const requireManual=t.kind!=='cardPayment'&&sourceOf(t)!=='csv';
   markCandidate(t,byTerms.get(legacyMatchKey(t)),{requireManual});
  }
 }
 return repairReferences(preferPdfAcrossCut(next));
}
export function sanitizePdfSources(s){
 const transactions=maskPdfRows(s.transactions,row=>sourceOf(row)==='pdf');
 return transactions.some((row,index)=>row!==s.transactions[index])?{...s,transactions}:s;
}
function qnbCorrectionEligible(p,saved){
 return p.bank==='QNB'&&saved?.bank===p.bank&&saved.cut===p.cut&&
  p.reconciliation?.status==='verified'&&p.reconciliation.difference===0&&
  p.debt!==null&&p.reconciliation.statementDebt===p.debt&&p.reconciliation.expectedDebt===p.debt;
}
function canCorrectQnbPayment(old,row,s,stem,count){
 if(old.kind!=='refund'||row.kind!=='cardPayment'||sourceOf(old)!=='pdf'||count!==1||
    !old.sourceDesc||row.sourceDesc!==old.sourceDesc||!qnbDamagedPayment.test(old.sourceDesc)||
    /\[kart(?::\d+)?\]/i.test(old.sourceDesc)||maskPaymentIdentifiers(old.sourceDesc)!==old.sourceDesc||
    !old.merchantName||old.desc!==old.merchantName||old.category!=='Diğer'||
    old.note||old.reviewed||old.categoryConfirmed||old.installment||old.installmentPlan||old.target||
    old.linkedTo||old.previousLinkedTo||old.matchStatus||old.matchCandidates||old.matchReason)return false;
 let parts;
 try{parts=JSON.parse(stem);}catch{return false;}
 if(!Array.isArray(parts)||parts.length!==6||parts[0]!=='QNB'||parts[1]!==old.period||
    parts[2]!==old.date||typeof parts[3]!=='string'||parts[4]!==-old.amount||parts[5]!=='')return false;
 const payment={...old,kind:'cardPayment'};
 return !s.transactions.some(t=>t.id!==old.id&&(
  t.linkedTo===old.id||t.previousLinkedTo===old.id||t.matchCandidates?.includes(old.id)||
  (sourceOf(t)!=='pdf'&&sameEconomic(t,payment))
 ));
}

function matchPdfReplay(previous,incoming,bank,canCorrect){
 const corrections=new Map();
 if(!previous.length)return {priorRows:new Map(),corrections};
 const needsReview=(source='İşlem kimliği güvenle doğrulanamadı.',date)=>Error(
  'PDF tekrar aktarımı inceleme gerektiriyor. '+source+
  (validDate(date)?' İşlem tarihi: '+date+'.':'')+' Kayıtlı ekstre ile okunan hareketleri karşılaştır.');
 const masked=/\[kart(?::\d{4})?\]/;
 const keyStem=key=>key.replace(/\|[1-9]\d*$/,'');
 const index=rows=>{
  const byKey=new Map(),counts=new Map();
  for(const row of rows){
   const key=row.importKey;
   if(typeof key!=='string'||!key||byKey.has(key))throw needsReview();
   byKey.set(key,row);
   const stem=keyStem(key);
   counts.set(stem,(counts.get(stem)??0)+1);
  }
  return {byKey,counts};
 };
 const original=index(previous),replacement=index(incoming);
 for(const [key,old] of original.byKey){
  const row=replacement.byKey.get(key);
  const stem=keyStem(key);
  const count=original.counts.get(stem);
  if(!row||replacement.counts.get(stem)!==count||(count>1&&pdfIdentityKeyId(key))||
     row.amount!==old.amount||row.date!==old.date||row.period!==old.period||
     (row.installment||'')!==(old.installment||'')||
     (old.sourceDesc!==undefined&&row.sourceDesc!==undefined&&old.sourceDesc!==row.sourceDesc)){
   throw needsReview('Kayıtlı bir hareket yeni PDF’de aynı bilgilerle doğrulanamadı.',old.date);
  }
  if(masked.test(key)&&!(bank==='QNB'&&key.includes('[kart]')&&!/\[kart:\d{4}\]/.test(key)&&count===1&&
     old.sourceDesc===row.sourceDesc&&isUnmaskedQnbLegacyReference(old.sourceDesc))){
   throw needsReview('Maskeli işlem kimliği güvenle doğrulanamadı.',old.date);
  }
  if(row.kind!==old.kind){
   if(!canCorrect?.(old,row,stem,count)||previous.length!==incoming.length){
    throw needsReview('Kayıtlı hareketin türü bu PDF’de okunan türden farklı. Hareketin türünü ve tutarını karşılaştır.',old.date);
   }
   corrections.set(old.id,row.desc);
  }
 }
 // A new masked row has no prior unmasked source with which to prove a safe replay.
 for(const key of replacement.byKey.keys()){
  if(masked.test(key)&&!original.byKey.has(key))throw needsReview();
 }
 return {priorRows:original.byKey,corrections};
}
export function qnbReplayCorrectionCount(s,p,saved){
 if(!qnbCorrectionEligible(p,saved))return 0;
 const previous=s.transactions.filter(row=>row.statement===saved.id);
 try{
  return matchPdfReplay(previous,maskPdfRows(p.rows),'QNB',(old,row,stem,count)=>canCorrectQnbPayment(old,row,s,stem,count)).corrections.size;
 }catch{return 0;}
}
export function importStatement(s,p,account){
 if(p.reconciliation?.status==='mismatch')throw Error('Ekstre toplamları uyuşmuyor; aktarım kaydedilmedi.');
 const a=s.accounts.find(x=>x.id===account);if(!a||a.type!=='card')throw Error('Bir kredi kartı seç.');const next=structuredClone(sanitizePdfSources(s)),key=account+'|'+p.period;
 const incoming=maskPdfRows(p.rows);
 const previous=next.transactions.filter(t=>t.statement===key);
 const saved=next.statements.find(statement=>statement.id===key);
 const canCorrect=qnbCorrectionEligible(p,saved)?(old,row,stem,count)=>canCorrectQnbPayment(old,row,next,stem,count):null;
 const {priorRows,corrections}=matchPdfReplay(previous,incoming,saved?.bank===p.bank?p.bank:null,canCorrect);
 const statement={id:key,account,bank:p.bank,period:p.period,cut:p.cut,due:p.due,debt:p.debt,imported:today(),
  reconciliationStatus:p.reconciliation?.status==='verified'?'verified':'unverified',importedMovementCount:p.rows.length};
 if(corrections.size){
  next.transactions=next.transactions.map(row=>{
   const description=corrections.get(row.id);
   return description?{...row,kind:'cardPayment',desc:description,merchantName:description}:row;
  });
  next.statements=next.statements.map(row=>row===saved?statement:row);
  return validate(next);
 }
 next.transactions=next.transactions.filter(t=>t.statement!==key);
 const candidates=[...next.transactions];
 for(const r of incoming){
  const old=priorRows.get(r.importKey);
  const category=old?.category??(['expense','refund'].includes(r.kind)?activeExpenseCategory(s,r.category):r.category);
  const row={...r,id:old?.id||id(),account,statement:key,source:'pdf',merchantName:r.desc,sourceDesc:r.sourceDesc??r.desc,desc:old&&old.desc!==old.sourceDesc?old.desc:r.desc,category,note:old?.note??'',reviewed:old?.reviewed||false};
  if(old){
   delete row.categoryConfirmed;
   for(const k of ['matchStatus','matchCandidates','matchReason','linkedTo','previousLinkedTo','categoryConfirmed']){
    if(old[k]!==undefined)row[k]=old[k];
   }
  }else markCandidate(row,candidates);
  next.transactions.push(row);
 }
 next.statements=next.statements.filter(x=>x.id!==key);next.statements.push(statement);return validate(repairReferences(preferPdfAcrossCut(next)));
}
export function importCsv(s,rows,account){
 const a=s.accounts.find(a=>a.id===account);
 if(!a||a.type!=='card')throw Error('CSV için bir kredi kartı seç.');
 const next=structuredClone(s),candidates=[...next.transactions];
 const storedBatches=new Map(),incomingBatches=new Map();
 const seenSignatures=new Map(),anonymousSignatures=new Map(),seenIds=new Map(),priorOccurrences=new Map(),incomingOccurrences=new Map();
 const countOccurrence=(counts,key)=>{
  const count=(counts.get(key)??0)+1;
  counts.set(key,count);
  return count;
 };
 const sourceIdKey=row=>JSON.stringify([row.period,row.csvSourceId]);
 const remember=(row,previous=false)=>{
  const signature=csvSignature(row);
  if(!seenSignatures.has(signature))seenSignatures.set(signature,row);
  if(row.csvSourceId){
   const identity=sourceIdKey(row);
   if(!seenIds.has(identity))seenIds.set(identity,row);
   if(previous)countOccurrence(priorOccurrences,csvKeyFor(row));
  }else if(!anonymousSignatures.has(signature))anonymousSignatures.set(signature,row);
 };
 for(const row of candidates){
  if(row.account!==account||sourceOf(row)!=='csv')continue;
  remember(row,true);
  if(!row.csvSourceId)appendToGroup(storedBatches,JSON.stringify([row.period,row.csvBatchId??null]),row);
 }
 for(const receipt of s.csvDismissals??[]){
  const row=readCsvDismissal(receipt);
  if(row.account!==account)continue;
  if(row.csvSourceId){
   countOccurrence(priorOccurrences,receipt[0]);
   const identity=sourceIdKey(row);
   if(!seenIds.has(identity))seenIds.set(identity,row);
  }
  else appendToGroup(storedBatches,JSON.stringify([row.period,row.csvBatchId]),row);
 }
 const incoming=rows.map(r=>{
  const row={id:id(),account,date:r.date,period:r.period,desc:r.desc,merchantName:r.desc,sourceDesc:r.desc,
   amount:Math.abs(r.cents),kind:r.kind==='odeme'?'cardPayment':r.kind==='indirim'?'refund':'expense',category:r.category,note:'',source:'csv'};
  if(r.transactionId!==undefined){
   if(!text(r.transactionId)||!r.transactionId.trim())throw Error('CSV kaynak işlem kimliği geçersiz.');
   row.csvSourceId=r.transactionId.trim();
  }else appendToGroup(incomingBatches,row.period,row);
  return row;
 });
 const storedSignatures=new Set([...storedBatches.values()].map(csvBatchSignature));
 for(const batch of incomingBatches.values()){
  if(storedSignatures.has(csvBatchSignature(batch)))continue;
  const batchId=id();
  for(const row of batch)row.csvBatchId=batchId;
 }
 for(const row of incoming){
  if(!row.csvSourceId&&!row.csvBatchId)continue;
  const signature=csvSignature(row),sameId=row.csvSourceId?seenIds.get(sourceIdKey(row)):undefined;
  row.csvKey=csvKeyFor(row);
  if(row.csvSourceId&&countOccurrence(incomingOccurrences,row.csvKey)<=(priorOccurrences.get(row.csvKey)??0))continue;
  const ambiguous=sameId||(row.csvSourceId?anonymousSignatures:seenSignatures).get(signature);
  if(ambiguous){
   row.matchStatus='pending';
   row.matchReason=sameId?'csvSourceConflict':'csvRepeatedRow';
   row.matchCandidates=ambiguous.id?[ambiguous.id]:[];
  }else markCandidate(row,candidates);
  next.transactions.push(row);
  remember(row);
 }
 return validate(next);
}
function withBalanceObservations(state,observations){
 return validate({...state,version:Math.max(state.version,2),balanceReconciliation:{...state.balanceReconciliation,observations}});
}

export function addBalanceObservation(state,input,{now=new Date().toISOString()}={}){
 if(state.version===1&&Object.hasOwn(state,'balanceReconciliation')){
  throw Error('Eski yedekteki balanceReconciliation alanı korunuyor. Bu cüzdana gözlem eklenemedi.');
 }
 const {accountId,role='observation',observedDate,observedAmountCents,sourceKind,note}=input;
 const row={id:id(),accountId,role,observedDate,observedAmountCents,sourceKind,createdAt:now,updatedAt:now};
 if(note!==undefined)row.note=note;
 validate(state);
 return withBalanceObservations(state,[...(state.balanceReconciliation?.observations??[]),row]);
}

export function updateBalanceObservation(state,observationId,changes,{now=new Date().toISOString()}={}){
 const rows=state.version>=2?state.balanceReconciliation.observations:[];
 const row=rows.find(item=>item.id===observationId);
 if(!row)throw Error('Bakiye gözlemi bulunamadı.');
 if(!observationTimestamp(now)||now<row.updatedAt)throw Error('Bakiye gözleminin düzenleme zamanı geçersiz.');
 if(Object.keys(changes).some(key=>!observationFields.includes(key))){
  throw Error('Gözlemin kimliği, hesabı, amacı veya oluşturulma zamanı değiştirilemez.');
 }
 return withBalanceObservations(state,rows.map(item=>item===row?{...item,...changes,updatedAt:now}:item));
}

export function removeBalanceObservation(state,observationId){
 const rows=state.version>=2?state.balanceReconciliation.observations:[];
 const remaining=rows.filter(item=>item.id!==observationId);
 if(remaining.length===rows.length)throw Error('Bakiye gözlemi bulunamadı.');
 return withBalanceObservations(state,remaining);
}

export const BACKUP_LIMIT=32000000;
export function backupText(s){validate(s);const raw=JSON.stringify(sanitizePdfSources(s));if(new TextEncoder().encode(raw).length>BACKUP_LIMIT)throw Error('Cüzdan yedeği 32 MB sınırını aşıyor. Mevcut kayıtlar korunuyor.');return raw;}
export function readBackup(raw){if(new TextEncoder().encode(raw).length>BACKUP_LIMIT)throw Error('Yedek en fazla 32 MB olabilir.');return sanitizePdfSources(validate(JSON.parse(raw)));}
export function statementPayment(s,account,asOf){
 const r=cardStatus(s,account,{asOf});
 if(!r.latest?.due||r.statementRemaining===0)return null;
 const card=typeof account==='string'?s.accounts.find(a=>a.id===account):account;
 return {id:r.latest.id,type:'statement',account:r.latest.account,name:card.name+' · ekstre',date:r.latest.due,amount:r.statementRemaining,estimated:true};
}
export function upcomingPayments(s,asOf=today()){
 const items=s.subscriptions.map(r=>({id:r.id,type:'subscription',name:r.name,date:r.next,amount:r.amount,estimated:false}));
 for(const account of s.accounts.filter(a=>a.type==='card')){
  const payment=statementPayment(s,account,asOf);
  if(payment)items.push(payment);
 }
 return items.map(r=>({...r,days:Math.round((Date.parse(r.date)-Date.parse(asOf))/86400000)})).sort((a,b)=>a.date.localeCompare(b.date));
}
export function demo(){const s=empty(),a={id:id(),name:'Banka hesabım',type:'bank',opening:2000000},c={id:id(),name:'Deneme kartı',type:'card',opening:0};s.accounts.push(a,c);for(const [desc,amount,category] of [['Market alışverişi',42500,'Market / Gıda'],['Kahve molası',12000,'Dışarıda yeme'],['Akaryakıt',90000,'Akaryakıt']])s.transactions.push({id:id(),account:c.id,date:today(),period:today().slice(0,7),desc,amount,category,kind:'expense',note:''});return s;}
