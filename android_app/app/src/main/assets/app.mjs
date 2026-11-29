import {sha256} from './sha256.mjs';
import * as C from './core.mjs';
import * as W from './wallet.mjs';
import * as V from './views.mjs';
import {parseStatementWithIdentity,pdfMerchantAliasCategory,canRememberPdfMerchant} from './parser.mjs';
import {loadPdfIdentityKey} from './pdf-identity.mjs';
import {parseStatementCsv} from './csv.mjs';
import {createDialog} from './ui/dialog.mjs';
import {escapeHtml as esc,options,field,select} from './ui/form-controls.mjs';
import {expenseAllocationFields,attachExpenseAllocationFields} from './ui/expense-allocations.mjs';
import {NAV_ITEMS,activeBottomPage,renderBottomNavigation,renderMoreNavigation,uiIcon} from './ui/navigation.mjs';
import {renderReviewCenter,reviewDecisionRecords} from './ui/review-center.mjs';
import {compareBalanceObservation} from './balance-reconciliation.mjs';
import {prepareBalanceApproval,readBalanceApprovalSnapshot,saveBalanceApproval} from './balance-approval-flow.mjs';
import {addReviewedBalanceRecord,balanceObservationFields,readBalanceAnchor,readBalanceCoverage,renderBalanceReview} from './ui/balance-review.mjs';
import {balanceApprovalHistory} from './balance-approval-history.mjs';
import {readBalanceApprovalEvidence} from './balance-approval-storage.mjs';
import {renderBalanceApprovalHistory} from './ui/balance-history.mjs';
import {renderSavingsGoals,savingsGoalFields} from './ui/savings-goals.mjs';
import {dueItems,notificationPlan,readSnoozes} from './reminders.mjs';
import {renderReminders} from './ui/reminders.mjs';
import {settingsView,categoriesView,recoveryView,replacementDetails,backupFailureHeading,restoreReadFailureMessage,unreadableRestoreFile} from './ui/settings.mjs';
const $=id=>document.getElementById(id);
const plainMoney=C.formatMoney;
const fmt=n=>`<span class="money">${plainMoney(n)}</span>`,key='ekstre-android-v1';
const kinds={expense:'Harcama',income:'Gelir',refund:'İade',cardPayment:'Ekstre kart ödemesi',payment:'Hesaptan kart ödemesi',transfer:'Transfer'};
const history=[];
let importDraft;
let pdfRequest=null,importFailure=null;
let actionTrigger=null,csvOpener=null;
let backupFileOpener=null,backupFailure=null;
let state=W.normalizeWallet(C.empty()),detailId=null,expenseCategory=null,page='home',period=C.today().slice(0,7),periodMode='calendar',query='',kindFilter='',accountFilter='',listLimit=150,pending=null,toastTimer,loadFailed=false;
const accountHistoryLimits=new Map();
const accountHistoryKey=id=>JSON.stringify([detailId,id,id==='account-month-history'?period:null]);
const accountHistoryLimit=id=>accountHistoryLimits.get(accountHistoryKey(id));
let balanceDraft={},balanceReviewToken=null;
let walletToken='';
let balanceHistoryView={},balanceHistoryArchive=null,balanceHistoryLimit=20;
window.hideBalanceApprovalDetails=()=>{
 if(!balanceHistoryView.reveal)return;
 balanceHistoryView.reveal=false;
 render();
};
document.addEventListener('visibilitychange',()=>{
 if(document.visibilityState==='hidden')window.hideBalanceApprovalDetails();
});
const reportFilters={months:6,accountId:'',reveal:false};
const isReportPage=route=>route==='reports'||route==='reportCategory';
const fixedTabs=NAV_ITEMS.map(([id])=>id);
const changesFixedTab=(from,to)=>from!==to&&fixedTabs.includes(from)&&fixedTabs.includes(to);
function notice(message,{error=false,tone=error?'error':'status'}={}){
 const live=$(error?'error-announcement':'status-announcement');
 live.textContent=message;
 $('toast').textContent=message;
 $('toast').dataset.tone=tone;
 $('toast').classList.add('visible');
 clearTimeout(toastTimer);
 toastTimer=setTimeout(()=>$('toast').classList.remove('visible'),7000);
}
const errorNotice=message=>notice(message,{error:true});
const displayedWallet=wallet=>W.normalizeWallet(C.reviewLegacy(wallet));
function readSlot(slot){
 if(window.Android){
  // WebView returns undefined for a Java null String (missing SQLite row).
  if(typeof Android.snapshotSlot==='function')return Android.snapshotSlot(slot)??null;
  // Older test/preview bridges can read the primary but cannot authorize recovery.
  if(slot===1)return Android.load()||null;
  return null;
 }
 return localStorage.getItem([null,key,key+'-previous',key+'-recovery'][slot]);
}
function verifiedCopy(raw){
 if(raw===null)return null;
 try{
  const wallet=displayedWallet(C.readBackup(raw));
  return {raw,wallet};
 }catch{return null;}
}
const tokenOf=raw=>raw===null?'':sha256(raw);
function initialWallet(){
 const raw=readSlot(1);
 if(raw===null&&readSlot(3)===null&&readSlot(2)===null)return {raw,wallet:W.normalizeWallet(C.empty())};
 const copy=verifiedCopy(raw);
 if(!copy)throw Error('Güncel cüzdan doğrulanamadı.');
 return copy;
}
const reminderStorageKey=key+'-reminders';
const hasReminderBridge=()=>typeof window.Android?.replaceReminderSchedule==='function';
let reminderSyncFailed=false;
const reminderSettings=()=>hasReminderBridge()?Android.reminderStatus():'unavailable';
const remindersEnabled=()=>['on','blocked'].includes(reminderSettings());
const reminderSnoozes=()=>hasReminderBridge()?Android.reminderSnoozes():localStorage.getItem(reminderStorageKey)??'{}';
function saveReminderSettings(before,next){
 if(!hasReminderBridge()){
  localStorage.setItem(reminderStorageKey,next);return true;
 }
 const plan=remindersEnabled()?notificationPlan(state,readSnoozes(next)):[];
 return Android.replaceReminderSchedule(walletToken,before,next,JSON.stringify(plan));
}
function syncReminders(){
 if(!hasReminderBridge()||loadFailed)return;
 try{
  if(!remindersEnabled()){reminderSyncFailed=false;return;}
  const raw=reminderSnoozes();
  reminderSyncFailed=!saveReminderSettings(raw,raw);
 }catch{reminderSyncFailed=true;}
}
function setWallet(wallet,token){state=wallet;walletToken=token;syncReminders();}
try{const {raw,wallet}=initialWallet();setWallet(wallet,tokenOf(raw));}
catch{loadFailed=true;errorNotice('Kayıtlar okunamadı. Kurtarma seçeneklerini incele.');}
function commit(next){
 if(loadFailed)throw Error('Kayıtlar okunamadığı için yazma kapalı.');
 next=W.normalizeWallet(next);
 const raw=C.backupText(next);
 if(window.Android){
  if(!Android.save(raw,walletToken)){
   if(tokenOf(readSlot(1))!==walletToken){
    const message='Cüzdan başka bir işlemde değişti. Bu değişiklik kaydedilmedi.';
    if(confirm(message+' Kaydedilmemiş düzenlemeleri bırakıp güncel cüzdanı açmak ister misin?'))window.location.reload();
    throw Error(message);
   }
   throw Error('Kayıt kaydedilemedi. Değişiklik uygulanmadı.');
  }
 }else localStorage.setItem(key,raw);
 setWallet(next,tokenOf(raw));render();
}
const copyLabel=slot=>slot===3?'Geri yükleme öncesi kopya':'Son kayıt öncesi kopya';
function finishReplacement(wallet,raw){
 loadFailed=false;backupFailure=null;setWallet(wallet,tokenOf(raw));
 pending=null;pdfRequest=null;history.length=0;detailId=null;
 balanceDraft={};balanceReviewToken=null;balanceHistoryArchive=null;balanceHistoryView={};
 page='home';render();focusMain();
}
function previewRecovery(slot){
 const current=readSlot(1),selected=verifiedCopy(readSlot(slot));
 if(!selected)throw Error('Seçilen kurtarma kopyası doğrulanamadı.');
 const w=selected.wallet;
 const details=replacementDetails({label:copyLabel(slot),wallet:w,netWorth:fmt(W.overview(w,period).netWorth)});
 settingsDialog('Kurtarma kopyasını incele',details,()=>{
  const keepCurrent=!!verifiedCopy(current);
  if(window.Android){
   if(!Android.recoverSnapshot(slot,tokenOf(selected.raw),tokenOf(current),keepCurrent))
    throw Error('Kurtarma kaydedilemedi. Kopyaları tekrar incele.');
  }else{
   if(current!==readSlot(1)||selected.raw!==readSlot(slot))throw Error('Cüzdan değişti. Tekrar incele.');
   if(keepCurrent)localStorage.setItem(slot===3?key+'-previous':key+'-recovery',current);
   localStorage.setItem(key,selected.raw);
  }
  closeModal();
  finishReplacement(w,selected.raw);notice('Cüzdan kurtarıldı.');
 },'Cüzdanı değiştir',{variant:'backup-replace'});
}
function restoreExternal(next,opener){
 const wallet=displayedWallet(next),content=C.backupText(wallet);
 const current=readSlot(1);
 let slot=0,source=null;
 for(const id of [1,3,2]){
  const raw=id===1?current:readSlot(id);
  if(verifiedCopy(raw)){slot=id;source=raw;break;}
 }
 const details=replacementDetails({wallet});
 settingsDialog('JSON yedeğini incele',details,()=>{
  if(window.Android){
   if(!Android.restoreChecked(tokenOf(current),slot,tokenOf(source),content))
    throw Error('Geri yükleme kaydedilemedi. Mevcut kopyalar korunuyor.');
  }else{
   if(current!==readSlot(1)||(slot&&source!==readSlot(slot)))throw Error('Cüzdan değişti. Tekrar incele.');
   if(slot===1||slot===2)localStorage.setItem(key+'-recovery',source);
   localStorage.setItem(key,content);
  }
  closeModal();
  finishReplacement(wallet,content);notice('Yedek geri yüklendi.');
 },'Cüzdanı değiştir',{variant:'backup-replace',opener});
}
function validatedExport(){
 if(loadFailed)throw Error('Dışa aktarma kapalı. Önce cüzdanı kurtar.');
 try{return C.backupText(initialWallet().wallet);}
 catch{
  loadFailed=true;render();
  throw Error('Güncel kayıt doğrulanamadı. Dışa aktarma kapalı. Kurtarma seçeneklerini incele.');
 }
}
const copy=()=>structuredClone(state),accountName=id=>state.accounts.find(a=>a.id===id)?.name||'Hesap';
const accountOptions=(filter=()=>true,selected)=>options(state.accounts.filter(filter).map(a=>[a.id,a.name]),selected);
const categoryOptions=(kind,selected)=>options([...new Set([...(kind==='income'?state.incomeCategories:state.categories),...(selected?[selected]:[])])].map(c=>[c,c]),selected);
const cats=selected=>categoryOptions('expense',selected);
function focusMain(){
 $('main').querySelector('h1')?.focus({preventScroll:true});
}
function focusTarget(element){
 if(!element||element===document.body)return null;
 if(element.id)return {element,selector:'#'+CSS.escape(element.id)};
 const key=Object.keys(element.dataset||{})[0];
 if(!key)return {element};
 const attr=key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
 const scope=element.closest('nav')?'#nav':'#main';
 const rowId=element.dataset.transactionId;
 const selector=`${scope} [data-${attr}="${CSS.escape(element.dataset[key])}"]${rowId?`[data-transaction-id="${CSS.escape(rowId)}"]`:''}`;
 return {element,selector,index:[...document.querySelectorAll(selector)].indexOf(element),fallback:rowId?`${scope} [data-edit="${CSS.escape(rowId)}"]`:null};
}
function restoreFocus(target,{returning=false}={}){
 const current=target?.element?.isConnected?target.element:
  target?.selector?document.querySelectorAll(target.selector)[Math.max(0,target.index??0)]:null;
 const fallback=target?.fallback?document.querySelector(target.fallback):null;
 const opener=current||fallback;
 if(!opener){focusMain();return;}
 if(returning){
  for(let section=opener.closest('details');section;section=section.parentElement.closest('details')){
   if(section.id==='settings-expense-disclosure'&&!section.open){
    section.querySelector('summary').focus({preventScroll:true});
    return;
   }
   if(!section.querySelector(':scope > summary')?.contains(opener))section.open=true;
  }
 }
 opener.focus({preventScroll:returning});
}
const {open:modal,openSheet,close:closeModal,showError:showDialogError}=createDialog($('modal'),{
 captureOpener:()=>focusTarget(actionTrigger||document.activeElement),
 restoreFocus,
 guardBackdropClick:guardRepeatedActivation,
});
function transactionDialog(title,fields,save,label,{manualEntry=false,savedMessage,backdrop}={}){
 if(savedMessage&&$('toast').dataset.tone==='success'){
  $('toast').classList.remove('visible');
  $('status-announcement').textContent='';
 }
 modal(title,fields,save,label,undefined,{
  variant:'transaction',
  dismissLabel:save?'Vazgeç':undefined,
  manualEntry:manualEntry&&tabMotion.matches,
  afterSave:savedMessage?()=>notice(savedMessage,{tone:'success'}):undefined,
  backdrop,
 });
}
const planDialog=(title,fields,save,label,destructive=false)=>modal(title,fields,save,label,undefined,{
 variant:destructive?'plan-removal':'plan',
 dismissLabel:'Vazgeç',
});
const settingsDialog=(title,fields,save,label,{variant='settings',opener}={})=>
 modal(title,fields,save,label,opener,{variant,dismissLabel:'Vazgeç'});
window.handleBack=()=>{
 if(closeModal())return true;
 const previous=history.pop();
 if(!previous)return false;
 const tabEntry=changesFixedTab(page,previous.page);
 ({page,detailId,query,expenseCategory}=previous);
 if(previous.reportContext){
  period=previous.reportContext.period;
  Object.assign(reportFilters,previous.reportContext.filters);
 }
 resetBalanceReview(page,detailId);
 render({tabEntry});restoreFocus(previous.opener,{returning:true});window.scrollTo(0,previous.scroll);
 return true;
};
function showBackupFailure(message,opener=focusTarget(document.activeElement),action='backup'){
 backupFailure=message?{message,action}:null;
 const inline=(loadFailed||page==='settings')&&!$('modal').open;
 if(inline){
  render();
  restoreFocus(opener,{returning:!message});
 }
 if(!message){
  $('error-announcement').textContent='';
 }else if(inline){
  clearTimeout(toastTimer);
  $('toast').classList.remove('visible');
  $('error-announcement').textContent=backupFailureHeading(action)+'. '+message;
 }else errorNotice(message);
}
window.nativeError=showBackupFailure;window.nativeNotice=message=>notice(message);
function invalidatePdfPreview(){
 pdfRequest=null;
 if(pending){pending=null;render();}
}
function showImportFailure(format,message){
 importFailure={format,message};
 if(page==='import'){
  render();
  document.querySelector('[data-action="retryImport"]')?.focus();
 }
 errorNotice(message);
}
function clearImportFailure(){
 if(!importFailure)return;
 importFailure=null;
 if(page==='import')render();
}
window.onPdfError=(message,request)=>{
 if(!pdfRequest||request!==pdfRequest)return;
 invalidatePdfPreview();
 showImportFailure('pdf',message);
};
window.onPdfText=async (text,request)=>{
 if(request===undefined){
  invalidatePdfPreview();
  request=pdfRequest=C.id();
 }else if(request!==pdfRequest)return;
 try{
  const parsed=await parseStatementWithIdentity(text,async()=>{
   try{return await loadPdfIdentityKey();}catch{throw Error('PDF işlem kimliği için yerel anahtar açılamadı. Aktarımı yeniden dene.');}
  });
  if(request!==pdfRequest)return;
  pdfRequest=null;
  importFailure=null;
  pending=parsed;
  importDraft={account:'',acknowledged:false,suggestions:new Map()};
  go('import');$('statement-preview-title')?.focus();
  notice(parsed.reconciliation.status==='mismatch'?'PDF okundu. Tutar farkı nedeniyle aktarım kapalı.':
   parsed.reconciliation.status==='unverified'?'PDF okundu. Kaydetmeden önce okunan hareketleri kontrol et.':
   'PDF okundu. Kartı seçip önizlemeyi onayla.');
 }catch(e){window.onPdfError(e.message,request);}
};
function backFallback(){
 if(page==='reportCategory')return {page:'reports',title:'Raporlar'};
 if(page==='incomePlans'||page==='savingsGoals'||page==='reminders')return {page:'plan',title:'Planlama'};
 return page==='statement'||page==='review'
  ? {page:'import',title:'Ekstreler'} : {page:'wallet',title:'Cüzdan'};
}
function backDestinationTitle(){
 const previous=history.at(-1);
 if(previous?.page==='account')return state.accounts.find(a=>a.id===previous.detailId)?.name??'Hesap bulunamadı';
 if(previous?.page==='statement')return V.statementTitle(state.statements.find(st=>st.id===previous.detailId));
 return previous?.title||backFallback().title;
}
function go(next,id=null,category=null,{recordHistory=true}={}){
 const tabEntry=changesFixedTab(page,next);
 const walletEntry=page==='wallet'&&next==='account';
 if(next!==page||id!==detailId||category!==expenseCategory){
  if(recordHistory)history.push({
   page,detailId,query,expenseCategory,title:$('main').querySelector('h1')?.textContent.trim(),
   reportContext:isReportPage(page)?{period,filters:{...reportFilters}}:null,
   scroll:window.scrollY,opener:focusTarget(actionTrigger||document.activeElement),
  });
  resetBalanceReview(next,id);
 }
 page=next;detailId=id;expenseCategory=category;query='';
 render({tabEntry,walletEntry});window.scrollTo(0,0);focusMain();
}
const empty=(message,title='Buradan başlayalım')=>`<div class="empty"><b>${title}</b><p>${message}</p></div>`;
function reviewablePdfExpense(row){
 return row?.kind==='expense'&&C.sourceOf(row)==='pdf'&&row.category==='Diğer'&&
  !row.reviewed&&row.categoryConfirmed!==true&&!row.linkedTo&&row.matchStatus!=='pending'&&!C.allocationsFor(state,row);
}
function activePdfAlias(category){
 if(category==='Abonelik'&&!state.categories.includes(category))return state.categories.includes('Oyun / Dijital')?'Oyun / Dijital':null;
 return state.categories.includes(category)?category:null;
}
function expenseCategorySuggestion(row,lookup){
 if(!row||row.linkedTo||C.allocationsFor(state,row)||!['expense','refund'].includes(row.kind))return null;
 const pdfFallback=C.sourceOf(row)==='pdf'&&row.category==='Diğer';
 if(pdfFallback&&(row.reviewed||row.categoryConfirmed===true))return null;
 const sourceName=row.merchantName??row.sourceDesc;
 const suggestion=(lookup??C.indexCategorySuggestions(state,{includeConflicts:true}))(sourceName??row.desc);
 if(suggestion)return suggestion.category&&suggestion.category!==row.category?suggestion:null;
 if(!sourceName||!reviewablePdfExpense(row))return null;
 const category=activePdfAlias(pdfMerchantAliasCategory(sourceName));
 return category?{category,source:'pdf-alias'}:null;
}
const categorySuggestionReasons={
 'pdf-alias':'Banka açıklamasına göre önerildi. Yalnızca seçtiğin hareketin kategorisi değişir.',
 exact:'Bu satıcı için kaydettiğin kategori kuralı eşleşti.',
 parent:'Bu satıcı için kaydettiğin genel kategori kuralı eşleşti.',
 sibling:'Başka bir numaralı şube için kaydettiğin kategori kuralı bu kategoriyi öneriyor.',
 'parent-and-sibling':'Satıcının genel kategori kuralı ile başka bir numaralı şube için kaydettiğin kural aynı kategoriyi öneriyor.',
};
function categorySuggestionRow(row,edit,index,lookup,reviewPdfFallback){
 const suggestion=expenseCategorySuggestion(row,lookup);
 if(!suggestion){
  if(!reviewPdfFallback||!reviewablePdfExpense(row))return edit;
  return `<div class="transaction-with-suggestion">${edit}<div class="transaction-category-suggestion"><div class="actions">
   <button type="button" data-action="chooseTransactionCategory" data-transaction-id="${esc(row.id)}" aria-label="Kategori seç: ${esc(row.desc)}">Kategori seç</button>
  </div></div></div>`;
 }
 const reason=categorySuggestionReasons[suggestion.source];
 const descriptionId=`transaction-category-advice-${index}`;
 return `<div class="transaction-with-suggestion">${edit}
 <div class="transaction-category-suggestion">
  <p id="${descriptionId}">Mevcut kategori: <strong>${esc(row.category||'Kategorisiz')}</strong><br>Önerilen kategori: <strong>${esc(suggestion.category)}</strong><br>${reason}</p>
  <div class="actions">
   <button type="button" data-action="applyCategorySuggestion" data-transaction-id="${esc(row.id)}" data-suggested-category="${esc(suggestion.category)}" aria-label="Öneriyi uygula: ${esc(row.desc)}" aria-describedby="${descriptionId}">Öneriyi uygula</button>
   <button type="button" data-action="chooseTransactionCategory" data-transaction-id="${esc(row.id)}" aria-label="Başka kategori seç: ${esc(row.desc)}" aria-describedby="${descriptionId}">Başka kategori seç</button>
  </div>
 </div></div>`;
}
let touchPress,touchFeedback;
document.addEventListener('pointerdown',event=>{
 touchPress=event.pointerType==='touch'?{x:event.clientX,y:event.clientY}:null;
 if(!touchPress||!event.isPrimary)return;
 const control=event.target.closest('button,a[href],summary');
 if(!control?.closest('#header-actions,#main,#nav,#modal')||control.matches(':disabled,[aria-disabled="true"]'))return;
 touchFeedback?.control.removeAttribute('data-touch-pressed');
 touchFeedback={control,pointerId:event.pointerId};
 control.setAttribute('data-touch-pressed','');
},{capture:true,passive:true});
function releaseTouchFeedback(event){
 if(touchFeedback?.pointerId!==event.pointerId)return;
 touchFeedback.control.removeAttribute('data-touch-pressed');
 touchFeedback=null;
}
for(const type of ['pointerup','pointercancel','lostpointercapture']){
 document.addEventListener(type,releaseTouchFeedback,{capture:true,passive:true});
}
function guardRepeatedActivation(event,includeNearby=true){
 if(!event.detail)return;
 const fromTouch=event.pointerType==='touch';
 const origin=fromTouch&&touchPress||{x:event.clientX,y:event.clientY};
 let lastPress=event.timeStamp;
 const ignoreRepeat=repeat=>{
  // Chrome can adjust synthesized click coordinates to the new target after a rerender.
  const point=fromTouch&&touchPress||{x:repeat.clientX,y:repeat.clientY};
  const near=Math.hypot(point.x-origin.x,point.y-origin.y)<=6;
  const repeats=repeat.detail>1||(includeNearby&&repeat.detail===1&&near&&repeat.timeStamp-lastPress<450);
  if(!repeats){
   document.removeEventListener('mousedown',ignoreRepeat,true);
   document.removeEventListener('click',ignoreRepeat,true);
   return;
  }
  lastPress=repeat.timeStamp;
  repeat.preventDefault();
  repeat.stopImmediatePropagation();
 };
 document.addEventListener('mousedown',ignoreRepeat,true);
 document.addEventListener('click',ignoreRepeat,true);
}
function installedVersionLabel(){
 if(!window.Android)return 'Tarayıcı önizlemesi';
 try{
  const version=window.Android.versionName?.();
  if(typeof version==='string'&&version.trim())return `Android sürümü ${version}`;
 }catch{}
 return 'Android sürüm bilgisi kullanılamıyor';
}
function transactionList(rows,{suggestCategories=false,reviewPdfFallback=false,limit=listLimit,statementSource=false}={}){
 const lookup=suggestCategories&&!loadFailed&&rows.length&&C.indexCategorySuggestions(state,{includeConflicts:true});
 return rows.length?rows.slice(0,limit).map((t,index)=>{
  const categoryText=t.allocationView?t.category:C.allocationsFor(state,t)?'Bölünmüş gider':t.category;
  const edit=`<button class="row transaction" type="button" data-edit="${esc(t.id)}"><span class="left"><strong>${esc(t.desc)}</strong><small>${esc(t.date)} · ${esc(accountName(t.account))}<br>${esc(categoryText)} · ${esc(kinds[t.kind])}${t.installment?' · '+esc(t.installment):''}${t.matchStatus==='pending'?(t.kind==='payment'?'<br>Banka hareketi kaydedildi; ikinci kart etkisi incelemede':'<br>Olası eşleşme · henüz toplama eklenmedi'):t.linkedTo?'<br>Aynı işleme bağlı · ikinci kez sayılmıyor':''}</small></span><span class="amount">${fmt(t.amount)}${t.reviewed?'<small>İncelendi</small>':''}</span></button>`;
  const content=lookup&&(!statementSource||t.category==='Diğer')?categorySuggestionRow(t,edit,index,lookup,reviewPdfFallback):edit;
  return statementSource?`<article class="saved-statement-row">${content}${V.statementSource(t.sourceDesc)}</article>`:content;
 }).join(''):empty('Henüz işlem yok. Hesap ekleyebilir veya bir ekstre aktarabilirsin.');
}
function transactionResults(rows,filteredExpenses){
 const searchTerm=query.toLocaleLowerCase('tr');
 const scoped=filteredExpenses?
  rows.filter(t=>t.kind==='expense'&&t.amount>0).map(t=>C.expenseCategoryRow(state,t,expenseCategory)).filter(Boolean):
  rows.filter(t=>(!kindFilter||t.kind===kindFilter)&&(!accountFilter||t.account===accountFilter||t.target===accountFilter));
 const list=scoped.filter(t=>{
  const categories=t.allocationView?[t.category]:C.expenseCategoryAmounts(state,t).map(part=>part.category);
  return [t.desc,t.category,t.note,...categories].join(' ').toLocaleLowerCase('tr').includes(searchTerm);
 }).sort((a,b)=>b.date.localeCompare(a.date));
 const results=list.length||!state.transactions.length?transactionList(list,{suggestCategories:true}):rows.length?
  empty('Aramayı veya filtreleri değiştirerek tekrar dene.','Eşleşen işlem bulunamadı'):
  empty('Başka bir dönem veya kapsam seç.','Bu kapsamda işlem yok');
 return {results,count:list.length,visible:Math.min(listLimit,list.length)};
}
const transactionCount=({count,visible})=>count===visible?`${count} işlem`:`${count} işlem · ${visible} gösteriliyor`;
const transactionMore='<button id="transaction-show-more" type="button" data-action="more" aria-controls="transactions-list">Daha fazla göster</button>';
function transactionsView(rows,filteredExpenses,periodControl,modeControl){
 const result=transactionResults(rows,filteredExpenses);
 const periodField='<div><label for="period">Dönem</label>'+periodControl+'</div>';
 return `<div class="transactions-surface">
  <h1>İşlemler</h1>
  <div class="transaction-actions">
   <button class="primary" type="button" data-action="addTransaction">${uiIcon('plus')} İşlem ekle</button>
   <button type="button" data-page="review">İnceleme Merkezi ${uiIcon('next')}</button>
  </div>
  <section class="transaction-filters" aria-label="İşlem filtreleri">
   <label for="search">İşlemlerde ara</label>
   <input id="search" class="search" type="search" placeholder="Açıklama, kategori veya not" value="${esc(query)}">
   <div class="transaction-filter-grid">
    ${periodField}
    ${filteredExpenses?`<div class="transaction-category-filter"><strong>Gider kategorisi · ${esc(expenseCategory||'Kategorisiz')}</strong>
     <button type="button" data-action="clearExpenseCategory">Filtreyi temizle</button></div>`:`
     <div>${modeControl}</div>
     <div>${select('kind-filter','İşlem türü',options([['','Tüm türler'],...Object.entries(kinds)],kindFilter))}</div>
     <div>${select('account-filter','Hesap / kart',options([['','Tüm hesaplar'],...state.accounts.map(a=>[a.id,a.name])],accountFilter))}</div>`}
   </div>
  </section>
  <p id="transaction-count" role="status">${transactionCount(result)}</p>
  <div class="panel" id="transactions-list">${result.results}</div>
  ${result.count>result.visible?transactionMore:''}
 </div>`;
}
function importCategoryOption(merchant,current,index,selectedCategory,category){
 return category&&category!==current?`<label class="import-category-choice"><input type="checkbox" data-category-suggestion="${index}" value="${esc(category)}" ${category===selectedCategory?'checked':''}> <span>${esc(merchant)} · Öneriyi seç: ${esc(category)}</span></label>`:'';
}
const pdfCategoryLookup=()=>C.indexCategorySuggestions(state,{includeConflicts:true,includeAutomation:true});
function pdfImportCategory(row,lookup,selected){
 if(row.kind==='cardPayment')return {category:row.category};
 const rule=lookup(row.desc);
 const fallback=C.activeExpenseCategory(state,'Diğer');
 const alias=pdfMerchantAliasCategory(row.desc);
 const defaultCategory=C.activeExpenseCategory(state,activePdfAlias(alias)??row.category);
 const allowed=state.categories.includes(rule?.category);
 const automatic=allowed&&rule.autoApplyPdf&&row.kind==='expense'&&canRememberPdfMerchant(row.desc);
 const explicit=allowed&&Boolean(selected&&rule.category===selected);
 // Older rules remain opt-in. Conflicting rules leave the row unresolved.
 const deferToRule=rule?.source==='conflict'||(rule&&rule.category!==defaultCategory&&alias===row.category);
 const category=automatic||explicit?rule.category:deferToRule?fallback:defaultCategory;
 return {category,defaultCategory,ruleCategory:allowed&&!automatic?rule.category:undefined,automatic,explicit};
}
function clearMotionEntry({target,animationName}){
 if(animationName==='tab-content-in'||animationName==='tab-indicator-in')target.classList.remove('tab-entry');
 if(animationName==='wallet-detail-in')target.classList.remove('wallet-entry');
 if(animationName==='report-month-in')target.classList.remove('report-month-entry');
}
document.addEventListener('animationend',clearMotionEntry);
document.addEventListener('animationcancel',clearMotionEntry);
const tabMotion=matchMedia('(prefers-reduced-motion:no-preference)');
function clearReducedMotionEntries({matches}){
 if(matches)return;
 // A marker can precede CSS animation creation, so reduction may emit no animationcancel.
 document.querySelectorAll('#main > :is(.tab-entry,.wallet-entry),#nav .nav-icon.tab-entry,#fields.manual-form-entry,.report-month-entry')
  .forEach(node=>node.classList.remove('tab-entry','wallet-entry','manual-form-entry','report-month-entry'));
}
if(tabMotion.addEventListener)tabMotion.addEventListener('change',clearReducedMotionEntries);
else tabMotion.addListener?.(clearReducedMotionEntries);
function selectPeriod(value,{fromChart=false}={}){
 if(!value)return;
 if(!C.validDate(value+'-01')){
  $('period').value=period;
  errorNotice('Geçerli bir takvim ayı seç.');
  return;
 }
 if(fromChart&&value===period)return;
 const highlightMonth=isReportPage(page)&&value!==period&&tabMotion.matches;
 const scrollLeft=$('main').querySelector('.report-chart-scroll')?.scrollLeft;
 period=value;render();
 const chart=$('main').querySelector('.report-chart-scroll');
 if(chart&&scrollLeft!==undefined)chart.scrollLeft=scrollLeft;
 const control=fromChart?chart?.querySelector('[data-select-report-month="'+value+'"]'):$('period');
 control?.focus({preventScroll:true});
 if(highlightMonth)chart?.querySelector('[aria-current="date"] time')?.classList.add('report-month-entry');
}
function render({tabEntry=false,walletEntry=false}={}){
 $('nav').innerHTML=renderBottomNavigation(page);
 document.body.dataset.surface=loadFailed?'recovery':activeBottomPage(page);
 if(loadFailed){
  const copies=[];
  for(const slot of [3,2]){
   try{if(verifiedCopy(readSlot(slot)))copies.push({slot,label:copyLabel(slot)});}catch{/* Keep other readable slots available. */}
  }
  $('main').innerHTML=recoveryView({copies,backupFailure});
  return;
 }
 const filteredExpenses=page==='transactions'&&expenseCategory!==null;
 const mode=!filteredExpenses&&['transactions','reports'].includes(page)?periodMode:'calendar';
 const periodLabel=isReportPage(page)?'Seçili ay':page==='plan'?'Bütçe ve taksit ayı':'Takvim ayı / ekstre dönemi';
 const rows=C.rowsForPeriod(state,period,mode),periodControl=`<input class="period" id="period" aria-label="${periodLabel}" type="month" max="9999-12" value="${period}">`;
 const modeControl=select('view-mode','Kapsam',options([['calendar','Takvim ayı · işlem tarihine göre'],['statement','Ekstre dönemi · yalnız kartlar']],periodMode));
 let html='';
 const backTitle=backDestinationTitle();
 const ctx={state,period,periodMode,fmt,esc,transactionList,periodControl,dateStatus,importCategoryOption,listLimit,importDraft,reportFilters,accountHistoryLimit,backTitle};
 if(page==='home'){html=V.homeView(ctx);
 }else if(page==='wallet'){html=V.walletView(ctx);
 }else if(page==='account'){html=V.accountView(ctx,detailId);
 }else if(page==='balanceReview'){html=renderBalanceReview(state,detailId,balanceDraft,balanceReviewToken!==null,backTitle);
 }else if(page==='balanceApprovalHistory'||page==='balanceApprovalDetail'){
  html=renderBalanceApprovalHistory({...balanceHistoryView,selectedId:page==='balanceApprovalDetail'?detailId:null,backTitle});
 }else if(page==='incomePlans'){html=V.incomePlansView(ctx);
 }else if(page==='savingsGoals'){html=renderSavingsGoals(ctx);
 }else if(page==='reminders'){
  const asOf=C.today();
  html=renderReminders({items:dueItems(state,asOf),snoozes:readSnoozes(reminderSnoozes()),
   today:asOf,status:reminderSettings(),syncFailed:reminderSyncFailed,esc,fmt,dateStatus,backTitle});
 }else if(page==='transactions'){
  html=transactionsView(rows,filteredExpenses,periodControl,modeControl);
 }else if(page==='plan'){
  html=V.planView(ctx,C.summary(state,period,mode),rows);
 }else if(page==='reports'){
  html=V.reportsView({...ctx,cycleMovementsOpen:$('report-cycle-movements')?.open});
 }else if(page==='reportCategory'){html=V.reportCategoryView(ctx,detailId);
 }else if(page==='import'){
  if(pending){
   const lookup=pdfCategoryLookup();
   ctx.pdfCategory=(row,index)=>pdfImportCategory(row,lookup,importDraft.suggestions.get(index));
  }
  html=V.importView(ctx,pending,importFailure);
 }else if(page==='statement'){html=V.statementView(ctx,detailId);
 }else if(page==='categories'){
  html=categoriesView({backTitle,categorySections:categorySettings()});
 }else if(page==='review'){
 html=renderReviewCenter(state,backTitle);
 }else{
  html=settingsView({backTitle,version:installedVersionLabel(),categorySections:categorySettings({disclosure:true}),backupFailure});
 }
 $('main').innerHTML=html;
 if(tabEntry&&tabMotion.matches){
  $('main').firstElementChild?.classList.add('tab-entry');
  $('nav').querySelector('[aria-current="page"] .nav-icon')?.classList.add('tab-entry');
 }
 if(walletEntry&&tabMotion.matches)$('main').querySelector(':scope > .wallet-detail')?.classList.add('wallet-entry');
 $('main').querySelector('h1')?.setAttribute('tabindex','-1');
 for(const [id,key] of [['view-mode','mode'],['kind-filter','kind'],['account-filter','account']])$('f-'+id)?.addEventListener('change',e=>{if(key==='mode')periodMode=e.target.value;else if(key==='kind')kindFilter=e.target.value;else accountFilter=e.target.value;render();$('f-'+id)?.focus({preventScroll:true});});
 for(const [id,update] of [
  ['f-report-range',value=>{reportFilters.months=Number(value);}],
  ['f-report-account',value=>{reportFilters.accountId=value;}],
 ])$(id)?.addEventListener('change',e=>{update(e.target.value);render();$(id)?.focus({preventScroll:true});});
 requestAnimationFrame(fitLayout);
 $('period')?.addEventListener('change',e=>selectPeriod(e.target.value));
 $('search')?.addEventListener('input',e=>{
  query=e.target.value;
  const result=transactionResults(rows,filteredExpenses);
  const count=$('transaction-count'),label=transactionCount(result);
  if(count.textContent!==label)count.textContent=label;
  const list=$('transactions-list'),more=$('transaction-show-more');
  list.innerHTML=result.results;
  if(result.count===result.visible)more?.remove();
  else if(!more)list.insertAdjacentHTML('afterend',transactionMore);
 });
}
function accountForm(existing,{fromImport=false}={}){modal(existing?'Hesabı düzenle':fromImport?'Kredi kartı ekle':'Hesap / kart ekle',field('name','Hesap adı',existing?.name||'','text','required maxlength="80"')+select('type','Hesap türü',options(fromImport?[['card','Kredi kartı']]:[['bank','Banka'],['cash','Nakit'],['card','Kredi kartı']],fromImport?'card':existing?.type||'bank'))+field('opening','Başlangıç bakiyesi / kart borcu (TL)',(existing?.opening||0)/100,'text','inputmode="decimal" required')+'<p class="notice">Ekstre aktaracaksan başlangıç borcuna aynı işlemleri ikinci kez ekleme.</p>',f=>{const next=copy(),a={id:existing?.id||C.id(),name:f.get('name').trim(),type:f.get('type'),opening:C.money(f.get('opening'))};if(existing){if(existing.type!==a.type&&state.transactions.some(t=>t.account===a.id||t.target===a.id))throw Error('Hareketi olan hesabın türü değiştirilemez.');Object.assign(next.accounts.find(x=>x.id===a.id),a);}else next.accounts.push(a);
 commit(next);
 if(fromImport&&$('import-account')){
  $('import-account').value=a.id;
  rememberImportAccount($('import-account'));
 }
 });}
function savingsGoalForm(goal){
 planDialog(goal?'Birikim hedefini düzenle':'Birikim hedefi ekle',savingsGoalFields(state,goal),f=>{
  commit(C.saveSavingsGoal(state,{
   id:goal?.id??C.id(),
   name:f.get('goal-name').trim(),
   account:f.get('goal-account'),
   target:C.money(f.get('goal-target'),{wide:true}),
   due:f.get('goal-due'),
   reserved:C.money(f.get('goal-reserved'),{wide:true}),
  }));
  notice('Birikim hedefi kaydedildi.');
 });
}

function confirmSavingsGoalRemoval(id){
 const goal=C.savingsGoals(state).find(row=>row.id===id);
 if(!goal)return;
 planDialog('Birikim hedefi silinsin mi?', `<p class="plan-dialog-note"><strong>${esc(goal.name)}</strong><br>Silme işlemi yalnızca hedef kaydını kaldırır. Hesap hareketleri korunur.</p>`,()=>{
  commit(C.removeSavingsGoal(state,id));
  notice('Birikim hedefi silindi.');
 },'Hedefi sil',true);
}

function categorySettings({disclosure=false}={}){
 const heading=disclosure?'h3':'h2',panel=disclosure?'settings-category-section':'panel';
 const expense=expenseCategoriesPanel(disclosure);
 const income=`<section class="${panel}" aria-labelledby="settings-income-categories">
  <${heading} id="settings-income-categories">Gelir kategorileri</${heading}>
  <ul class="settings-tags">${state.incomeCategories.map(name=>'<li>'+esc(name)+'</li>').join('')}</ul>
  <button type="button" data-action="incomeCategory" aria-haspopup="dialog" aria-controls="modal">+ Gelir kategorisi</button>
 </section>`;
 const merchant=merchantRulesPanel(panel,heading);
 return expense+(disclosure?income+merchant:merchant+income);
}
function merchantRulesPanel(panel,heading){
 const rules=state.merchantCategoryRules||[];
 return `<section class="${panel}" aria-labelledby="settings-rules"><${heading} id="settings-rules">Satıcı kategori kuralları</${heading}>
  <p>Otomatik kurallar eşleşen yeni PDF harcamalarında kullanılır. Diğer kuralları aktarımda seçebilirsin.</p>
  <button type="button" data-action="merchantRule" aria-haspopup="dialog" aria-controls="modal">+ Satıcı kuralı</button>
  ${rules.map(rule=>`<div class="settings-record"><div><strong>${esc(rule.merchant)}</strong><small>${rule.autoApplyPdf===true?'PDF’de otomatik':'Öneri'} · ${esc(rule.category)}</small></div>
    <button type="button" data-merchant-rule="${esc(rule.id)}" aria-haspopup="dialog" aria-controls="modal">Kuralı düzenle</button></div>`).join('')||'<p class="empty-note">Henüz kaydedilmiş satıcı kuralı yok.</p>'}
 </section>`;
}
function expenseCategoriesPanel(disclosure){
 const rows=state.categories.map(name=>`<div class="settings-record expense-category-setting"><span>${esc(name)}</span><button type="button" data-expense-category-edit="${esc(name)}" aria-label="${esc(name+' kategorisini düzenle')}" aria-haspopup="dialog" aria-controls="modal">Düzenle</button></div>`).join('');
 const content=`<button type="button" data-action="category" aria-haspopup="dialog" aria-controls="modal">+ Kategori ekle</button>${rows}`;
 if(disclosure){
  const open=$('settings-expense-disclosure')?.open;
  return `<details class="settings-disclosure" id="settings-expense-disclosure"${open?' open':''}>
   <summary class="settings-row">Gider kategorileri ${uiIcon('next')}</summary>
   <div class="settings-disclosure-content">${content}</div>
  </details>`;
 }
 return `<section class="panel" aria-labelledby="settings-expense-categories"><h2 id="settings-expense-categories">Gider kategorileri</h2>
  ${content}
 </section>`;
}
function expenseCategoryForm(category){
 const linked=state.merchantCategoryRules?.filter(rule=>rule.category===category).length??0;
 settingsDialog('Gider kategorisini düzenle',
  field('name','Kategori adı',category,'text','required maxlength="200"')+
  (linked?`<p>Bu kategoriye bağlı ${linked} satıcı kuralı yeni adı kullanır.</p>`:'')+
  `<button type="button" class="danger" data-expense-category-remove="${esc(category)}">Kategoriyi sil</button>`,
  f=>commit(C.renameExpenseCategory(state,category,f.get('name'))));
}
function confirmExpenseCategoryRemoval(category){
 const linked=state.merchantCategoryRules?.filter(rule=>rule.category===category).length??0;
 const targets=state.categories.filter(name=>name!==category);
 if(!targets.length)throw Error('En az bir gider kategorisi kalmalı.');
 const rules=linked?`<fieldset class="category-rule-choices"><legend>Bu kategoriye bağlı ${linked} satıcı kuralı var</legend>
  <label class="category-rule-choice"><input type="radio" name="rule-choice" value="move" required> Başka kategoriye taşı</label>
  ${select('destination','Hedef gider kategorisi',options([['','Kategori seç'],...targets.map(name=>[name,name])],''))}
  <label class="category-rule-choice"><input type="radio" name="rule-choice" value="remove" required> İlgili kuralları kaldır</label>
 </fieldset>`:'';
 settingsDialog('Kategoriyi sil',`<p class="settings-warning"><strong>${esc(category)}</strong> gider kategorisi listeden kaldırılacak. Mevcut işlem, bütçe ve abonelik etiketleri korunacak.</p>${rules}<button type="button" data-action="cancelCategoryRemoval">İptal</button>`,f=>{
  const ruleChoice=f.get('rule-choice');
  commit(C.removeExpenseCategory(state,category,{
   moveRulesTo:ruleChoice==='move'?f.get('destination'):undefined,
   removeRules:ruleChoice==='remove',
  }));
 },'Kategoriyi sil',{variant:'settings-removal'});
}
function confirmTransactionRemoval(id){
 const rows=C.transactionRemovalRows(state,id);
 if(!rows.length)return;
 const message=rows[0].installmentPlan
  ?`Bu kayda bağlı taksit planının tamamı silinecek. ${rows.length} taksit, toplam ${plainMoney(rows.reduce((sum,row)=>C.addCents(sum,row.amount),0))}. Planı silmek istiyor musun?`
  :'İşlemi silmek istiyor musun?';
 if(!confirm(message))return;
 try{
  commit(C.removeTransaction(state,id));
  closeModal();
 }catch(error){showDialogError(error.message);}
}
function confirmReviewDecision(id,decision){
 const row=state.transactions.find(item=>item.id===id);
 if(!row)return;
 const linking=decision==='link';
 const candidateId=linking?$('match-'+id).value:undefined;
 const candidate=state.transactions.find(item=>item.id===candidateId);
 const consequence=linking
  ?'İki kaynak aynı işleme bağlanır. Tutar ikinci kez sayılmaz.'
  :'Bu hareket kendi türüne göre finansal toplamlara dahil edilir.';
 modal(linking?'Kaynakları aynı işleme bağla':'Ayrı işlem olarak say',
  `<p class="review-decision-note">${consequence}</p>`+reviewDecisionRecords(state,row,candidate),
  ()=>commit(C.resolveCandidate(state,id,decision,candidateId)),
  linking?'Kaynakları bağla':'Ayrı olarak say',undefined,{variant:'review-decision',dismissLabel:'Vazgeç'});
}
function merchantRuleForm(rule){
 settingsDialog(rule?'Satıcı kuralını düzenle':'Satıcı kuralı ekle',
  field('merchant','Satıcı adı',rule?.merchant??'','text','required maxlength="500"')+
  select('category','Önerilecek kategori',cats(rule?.category))+
  `<label class="transaction-reviewed"><input name="auto-apply-pdf" type="checkbox" ${rule?.autoApplyPdf===true?'checked':''}><span>Yeni PDF harcamalarında otomatik uygula</span></label>`+
  (rule?`<button type="button" class="danger" data-remove-rule="${esc(rule.id)}">Kuralı sil</button>`:''),
  f=>commit(C.saveMerchantRule(state,f.get('merchant'),f.get('category'),rule?.id,{autoApplyPdf:f.get('auto-apply-pdf')==='on'})));
}
function confirmMerchantRuleRemoval(id){
 const rule=state.merchantCategoryRules.find(row=>row.id===id);
 if(!rule)return;
 settingsDialog('Bu satıcı kuralı silinsin mi?',
  `<p class="settings-warning"><strong>${esc(rule.merchant)}</strong> için kategori önerisi kaldırılacak. Kaydedilmiş hareketler korunur.</p>`,
  ()=>commit(C.removeMerchantRule(state,id)), 'Kuralı sil',{variant:'settings-removal'});
}
function rejectFutureCardPaymentDate(date){
 if(date>C.today())throw Error('Gerçek kart ödeme tarihi gelecekte olamaz. Bugünün veya daha önceki bir tarihi seç.');
}
const transactionSection=(title,fields)=>`<section class="transaction-section"><h3>${title}</h3>${fields}</section>`;
function transactionSummary(row){
 const account=esc(accountName(row.account));
 const destination=row.target?` → ${esc(accountName(row.target))}`:'';
 return `<div class="transaction-summary">
  <small>${esc(kinds[row.kind])} · <time datetime="${esc(row.date)}">${esc(row.date)}</time></small>
  <strong>${esc(row.desc)}</strong>
  <b>${fmt(row.amount)}</b>
  <small>${account}${destination}${row.installment?' · Taksit '+esc(row.installment):''}</small>
 </div>`;
}
function transactionForm(existing,preset='expense'){
 if(!state.accounts.length){notice('Önce hesap veya kart ekle.');accountForm();return;}
 if(existing?.linkedTo){const canonical=state.transactions.find(t=>t.id===existing.linkedTo);if(canonical)return transactionForm(canonical);}
 const locked=!!(existing?.statement||existing?.csvKey||existing?.installmentPlan),isEdit=!!existing;
 const initialAllocations=existing&&C.allocationsFor(state,existing),fixed=locked||!!initialAllocations;
 const canAllocate=existing?C.canAllocateExpense(state,existing):true;
 let allocationFields;
 const merchant=desc=>existing?.merchantName??existing?.sourceDesc??desc;
 const sourceInfo=existing?.installmentPlan?
  '<p class="transaction-help">Taksit planına bağlı. Açıklama, kategori ve not düzenlenebilir.</p>':
  locked?`<p class="transaction-help">Kaynak: ${esc(C.sourceOf(existing))} · Ekstre dönemi: ${esc(existing.period)}<br>Orijinal açıklama: ${esc(existing.sourceDesc??existing.desc)}</p>`:'';
 const entry=transactionSection('Kayıt bilgileri',
  field('desc','Açıklama',existing?.desc||'','text','required maxlength="500"')+
  `<div class="transaction-filter-grid">
   <div>${field('amount','Tutar (TL)',existing?C.decimalMoney(existing.amount):'','text','inputmode="decimal" required')}</div>
   <div>${field('date','Gerçek işlem tarihi',existing?.date||C.today(),'date','required')}</div>
  </div>`);
 const accounts=transactionSection('Tür ve hesap',
  select('kind','İşlem türü',options(Object.entries(kinds).filter(([k])=>k!=='cardPayment'||existing?.kind===k),existing?.kind||preset))+
  select('account','Hesap',accountOptions(()=>true,existing?.account||(page==='account'?detailId:undefined)))+
  '<div id="target-fields"></div>');
 const classification=`<section class="transaction-section" id="transaction-classification">
  <h3>Kategori ve dağılım</h3>
  ${select('category','Kategori',categoryOptions(existing?.kind||preset,existing?.category))}
  <div id="category-suggestion">
   <p id="category-advice" role="status"></p>
   <button id="choose-category" type="button" hidden>Önerilen kategoriyi seç</button>
   <label class="transaction-reviewed"><input name="remember-category" type="checkbox"><span>Bu satıcı için kategori önerisini hatırla</span></label>
  </div>
  <div id="installment-fields"></div>
  ${canAllocate?expenseAllocationFields(state.version<4):''}
 </section>`;
 const notes=transactionSection('Not ve inceleme',
  field('note','Not',existing?.note||'','text','maxlength="2000"')+
  `<label class="transaction-reviewed"><input name="reviewed" type="checkbox" ${existing?.reviewed?'checked':''}><span>İncelendi</span></label>`);
 const remove=existing?`<button type="button" class="danger" data-delete="${esc(existing.id)}">${existing.installmentPlan?'Taksit planını sil':'İşlemi sil'}</button>`:'';
 let categoryChanged=false;
 const savedMessage=!isEdit?'İşlem kaydedildi.':C.sourceOf(existing)==='manual'?'İşlem güncellendi.':undefined;
 transactionDialog(isEdit?'İşlem ayrıntısı':preset==='income'?'Gelir ekle':preset==='transfer'?'Transfer kaydet':'Gider ekle',
  (existing?transactionSummary(existing):'')+sourceInfo+accounts+entry+classification+notes+remove,f=>{
  const kind=fixed?existing.kind:f.get('kind'),t={...existing,id:existing?.id||C.id(),account:fixed?existing.account:f.get('account'),kind,desc:f.get('desc').trim(),amount:existing&&f.get('amount')===C.decimalMoney(existing.amount)?existing.amount:C.money(f.get('amount')),date:f.get('date'),period:existing&&(locked||existing.date===f.get('date'))?existing.period:f.get('date').slice(0,7),category:['payment','transfer','cardPayment'].includes(kind)?kinds[kind]:f.get('category'),note:f.get('note'),reviewed:f.get('reviewed')==='on'};
  if(existing&&C.sourceOf(existing)==='pdf'&&['expense','refund'].includes(kind)&&
    (categoryChanged||t.category!==existing.category||f.get('remember-category')==='on'))t.categoryConfirmed=true;
  if(kind==='payment'&&C.sourceOf(t)==='manual')rejectFutureCardPaymentDate(t.date);
  if(['payment','transfer'].includes(kind))t.target=f.get('target');else delete t.target;
  const count=f.get('installmentCount')?.trim();
  if(!locked){const installment=f.get('installment')?.trim();if(count&&installment)throw Error('Taksit planı veya tek taksit bilgisi gir.');if(kind==='expense'&&installment){const [a,b]=installment.split('/').map(Number);if(!/^\d{1,3}\/\d{1,3}$/.test(installment)||a<1||b<a)throw Error('Taksidi 1/6 gibi yaz; mevcut taksit toplamdan büyük olamaz.');t.installment=installment;}else delete t.installment;}
  if(locked&&(t.amount!==existing.amount||t.account!==existing.account||t.kind!==existing.kind||t.date!==existing.date))throw Error('Aktarılan kaydın tutar, tarih, hesap ve türü korunur. Açıklama, kategori ve notu düzenleyebilirsin.');
  const allocations=allocationFields?.read(f);
  if(count&&allocations)throw Error('Gideri bölmek için taksit sayısını temizle.');
  let next=existing?C.updateTransaction(state,t,{allocations}):count?C.addInstallmentPlan(state,t,Number(count)):C.addTransaction(state,t,{allocations});
  if(!allocations&&['expense','refund'].includes(kind)&&f.get('remember-category')==='on'){
   const pdfName=t.kind==='expense'&&C.sourceOf(t)==='pdf'?(t.merchantName??t.sourceDesc):null;
   const name=pdfName&&canRememberPdfMerchant(pdfName)?pdfName:merchant(t.desc),rule=C.merchantRule(next,name);
   next=C.saveMerchantRule(next,name,t.category,rule?.id,{autoApplyPdf:name===pdfName?true:undefined});
  }
  commit(next);
 },undefined,{manualEntry:!isEdit,savedMessage,backdrop:!isEdit&&['expense','income'].includes(preset)?'pristine':false});
 function updateFields(){
  const kind=$('f-kind').value,current=$('f-account').value,filter=a=>kind==='income'||['payment','transfer'].includes(kind)?a.type!=='card':kind==='cardPayment'?a.type==='card':true;
  $('f-account').innerHTML=accountOptions(filter,current);const account=$('f-account').value;
  $('target-fields').innerHTML=['payment','transfer'].includes(kind)?
   select('target',kind==='payment'?'Ödenecek kredi kartı':'Hedef banka / nakit hesabı',accountOptions(a=>a.id!==account&&(kind==='payment'?a.type==='card':a.type!=='card'),existing?.target))+
   `<p class="transaction-help">${kind==='payment'?'Daha önce yaptığın ödemeyi cüzdana kaydet.':'Hesaplar arasındaki para hareketini kaydet.'}</p>`:'';
  const hide=['payment','transfer','cardPayment'].includes(kind),old=$('f-category').value;
  $('f-category').innerHTML=categoryOptions(kind,old&&((kind==='income'?state.incomeCategories:state.categories).includes(old))?old:existing?.kind===kind?existing.category:undefined);
  $('transaction-classification').hidden=hide;
  const cardExpense=kind==='expense'&&state.accounts.find(a=>a.id===account)?.type==='card',previous=$('f-installment')?.value;
  const count=$('f-installmentCount')?.value;
  $('installment-fields').innerHTML=cardExpense?
   (!isEdit?field('installmentCount','Toplam taksit sayısı (isteğe bağlı)',count??'','text','inputmode="numeric" pattern="[0-9]{1,3}" maxlength="3"')+
    '<p class="notice">Plan için toplam alışveriş tutarını ve ilk taksitin tarihini gir.</p>':'')+
   field('installment','Tek taksit bilgisi (isteğe bağlı; 1/6)',previous??existing?.installment??'','text','maxlength="7"')+
   '<p class="notice">Tek taksit giriyorsan tutar alanına yalnız o taksitin tutarını yaz.</p>':'';
  for(const input of $('installment-fields').querySelectorAll('input')){
   input.addEventListener('input',updateAllocationAvailability);
   input.addEventListener('change',updateAllocationAvailability);
  }
  updateAllocationAvailability();
  if(fixed)for(const name of ['kind','account'])$('f-'+name).disabled=true;
  if(initialAllocations&&$('f-installment'))$('f-installment').disabled=true;
 }
 function updateAllocationAvailability(){
  allocationFields?.setAvailable($('f-kind').value==='expense'&&
   !$('f-installment')?.value.trim()&&!$('f-installmentCount')?.value.trim());
  updateSuggestion();
 }
 function updateSuggestion(){
  const split=allocationFields?.active();
  document.querySelector('label[for=f-category]').textContent=split?'Bölümler kaldırılırsa kullanılacak kategori':'Kategori';
  const applicable=!split&&['expense','refund'].includes($('f-kind').value);
  $('category-suggestion').hidden=!applicable;
  const category=applicable?C.suggestCategory(state,merchant($('f-desc').value)):null;
  const advice=category?'Kayıtlı öneri: '+category:'';
  if($('category-advice').textContent!==advice)$('category-advice').textContent=advice;
  $('choose-category').hidden=!category;
  $('choose-category').onclick=()=>{if(category){categoryChanged=true;$('f-category').value=category;$('f-category').focus();}};
 }
 if(canAllocate){
  allocationFields=attachExpenseAllocationFields($('expense-allocation'),state.categories,initialAllocations,{
   parseAmount:C.money,formatAmount:C.decimalMoney,onChange:updateSuggestion,
  });
 }
 $('f-desc').addEventListener('input',updateSuggestion);
 $('f-category').addEventListener('change',()=>{categoryChanged=true;});
 $('f-kind').onchange=updateFields;$('f-account').onchange=updateFields;updateFields();
 if(fixed){for(const name of ['amount','date','installment'])if($('f-'+name))$('f-'+name).readOnly=true;}
}
function payCardForm(cardId,{sourceId=''}={}){
 const cards=state.accounts.filter(a=>a.type==='card'),sources=state.accounts.filter(a=>a.type!=='card');
 if(!cards.length||!sources.length)throw Error('Kart ödemesi için bir kredi kartı ve kaynak banka / nakit hesabı ekle.');
 const card=cards.find(a=>a.id===cardId)||cards[0],status=W.cardDetail(state,card.id),suggested=status.statementRemaining>0?status.statementRemaining:status.debt;
 const source=sources.find(account=>account.id===sourceId);
 transactionDialog('Kart ödemesi kaydet',
  '<p class="transaction-help">Daha önce yaptığın ödemeyi cüzdana kaydet. Ekstrede aynı ödeme varsa İnceleme Merkezi’nde eşleştir.</p>'+
  transactionSection('Hesaplar',select('target','Ödenecek kredi kartı',options(cards.map(a=>[a.id,a.name]),card.id))+
   select('account','Paranın çıktığı banka / nakit hesabı',options([['','Kaynak hesabı seç'],...sources.map(a=>[a.id,a.name])],source?.id??'')))+
  transactionSection('Ödeme bilgileri',field('amount','Ödenen tutar (TL)',suggested?C.decimalMoney(suggested):'','text','inputmode="decimal" required')+
   field('date','Gerçek ödeme tarihi',C.today(),'date','required')),f=>{
  const date=f.get('date');
  rejectFutureCardPaymentDate(date);
  if(!f.get('account'))throw Error('Kaynak hesabı seç.');
  commit(C.addTransaction(state,{id:C.id(),kind:'payment',account:f.get('account'),target:f.get('target'),amount:C.money(f.get('amount')),date,period:date.slice(0,7),desc:accountName(f.get('target'))+' borç ödemesi',category:'Kart ödemesi',note:''}));
 },'Ödemeyi kaydet',{savedMessage:'Kart ödemesi kaydedildi.'});
 $('f-target').onchange=()=>{const d=W.cardDetail(state,$('f-target').value);$('f-amount').value=C.decimalMoney(d.statementRemaining>0?d.statementRemaining:d.debt);};
}
function attachPaymentForm(tid){const t=state.transactions.find(t=>t.id===tid);if(!t)return;
 transactionDialog('Ekstre ödemesine kaynak bağla',transactionSummary(t)+
  '<p class="transaction-help">Yalnız paranın hangi hesaptan çıktığını biliyorsan bağla. Zaten kaydettiğin banka ödemesi varsa İnceleme Merkezi’nde eşleştir.</p>'+
  transactionSection('Ödeme kaynağı',select('account','Kaynak banka / nakit',options([['','Kaynak hesabı seç'],...state.accounts.filter(a=>a.type!=='card').map(a=>[a.id,a.name])],''))+
   field('paidOn','Bankadan paranın çıktığı tarih',t.date,'date','required')),f=>{
  const paidOn=f.get('paidOn');
  rejectFutureCardPaymentDate(paidOn);
  commit(W.attachPaymentSource(state,tid,f.get('account'),{paidOn}));
 },'Kaynağı bağla');
}
function incomePlanForm(){if(!state.accounts.some(a=>a.type!=='card'))throw Error('Önce bir banka veya nakit hesabı ekle.');
 planDialog('Düzenli gelir planla',field('name','Gelir adı','','text','required maxlength="200"')+select('account','Gelirin geleceği hesap',accountOptions(a=>a.type!=='card'))+field('amount','Beklenen tutar (TL)','','text','inputmode="decimal" required')+field('next','Planlanan gelir tarihi',C.today(),'date','required')+select('category','Gelir kategorisi',categoryOptions('income','Maaş'))+'<p class="plan-dialog-note">Plan oluşturmak bakiye veya aylık geliri artırmaz. Para geldiğinde “Gelir alındı” ile gerçek tarihi kaydet.</p>',f=>commit(W.addIncomePlan(state,{name:f.get('name').trim(),account:f.get('account'),amount:C.money(f.get('amount')),next:f.get('next'),category:f.get('category')})));
}
function receiveIncomeForm(id,due){
 const plan=state.incomePlans.find(row=>row.id===id);
 if(!plan)return;
 planDialog('Gelir alındı',`<p class="plan-dialog-note"><strong>${esc(plan.name)}</strong><br>Planlanan tarih: ${esc(due)}<br>Beklenen gelir: ${fmt(plan.amount)}</p>`+
  select('account','Gelirin gerçekten geldiği hesap',accountOptions(a=>a.type!=='card',plan.account))+
  field('receivedOn','Gerçekte alındığı tarih',C.today(),'date','required'),
  f=>commit(W.receiveIncome(state,id,{receivedOn:f.get('receivedOn'),expectedDue:due,account:f.get('account')})),'Geliri kaydet');
}
function confirmIncomePlanRemoval(id){
 const plan=state.incomePlans.find(row=>row.id===id);
 if(!plan)return;
 planDialog('Gelir planı kaldırılsın mı?',`<p class="plan-dialog-note"><strong>${esc(plan.name)}</strong><br>Kaydedilmiş gelirler korunur.</p>`,()=>{
  const next=copy();
  next.incomePlans=next.incomePlans.filter(row=>row.id!==id);
  commit(next);
 },'Planı kaldır',true);
}
function changeSnooze(occurrence,date){
 const before=reminderSnoozes(),snoozes=readSnoozes(before);
 if(!dueItems(state).some(row=>row.occurrence===occurrence))throw Error('Bu vade değişti. Takvimi yeniden aç.');
 if(date) snoozes[occurrence]=date;
 else delete snoozes[occurrence];
 if(!saveReminderSettings(before,JSON.stringify(snoozes)))throw Error('Hatırlatma güncellenemedi. Takvimi yeniden aç.');
 reminderSyncFailed=false;
 render();
 notice(date?'Hatırlatma ertelendi.':'Erteleme kaldırıldı.');
}

function snoozeReminder(occurrence){
 const row=dueItems(state).find(item=>item.occurrence===occurrence);
 if(!row)return;
 const date=new Date((row.date>C.today()?row.date:C.today())+'T00:00:00Z');
 date.setUTCDate(date.getUTCDate()+1);
 const earliest=date.toISOString().slice(0,10);
 if(!C.validDate(earliest))throw Error('Bu vade daha ileri bir tarihe ertelenemiyor.');
 planDialog('Hatırlatmayı ertele',`<p class="plan-dialog-note"><strong>${esc(row.name)}</strong><br>Vade: ${esc(row.date)}<br>Yalnızca bildirim zamanı değişir. Ödeme vadesi aynı kalır.</p>`+
  field('reminder-day','Erteleme tarihi',earliest,'date',`required min="${earliest}"`),form=>{
  const day=form.get('reminder-day');
  if(!C.validDate(day)||day<earliest||day<=C.today())throw Error('İleri bir erteleme tarihi seç.');
  changeSnooze(occurrence,day);
 },'Ertele');
}

window.onRemindersChanged=()=>{
 syncReminders();
 if(page==='reminders'&&!$('modal').open){
  const target=focusTarget(document.activeElement);
  render();
  if(target?.selector==='#reminders-enable')$('reminders-disable')?.focus();
  else if(target?.selector==='#reminders-disable')$('reminders-enable')?.focus();
  if(!document.activeElement.closest('#main')&&target)restoreFocus(target);
 }
};
window.showReminders=()=>{if(!loadFailed)go('reminders');};

function dateStatus(date){const days=Math.round((new Date(date+'T12:00:00')-new Date(C.today()+'T12:00:00'))/86400000);return `${esc(date)} · ${days<0?'Vadesi geçti':days===0?'Bugün':days<=7?'Yaklaşıyor':'Planlandı'}`;}
function upcoming(){const items=C.upcomingPayments(state).filter(r=>r.days<=7).slice(0,3);return items.length?`<div class="panel"><h2>Yaklaşan / geciken ödemeler</h2>${items.map(r=>`<div class="row"><div><strong>${esc(r.name)}</strong><small>${dateStatus(r.date)}${r.estimated?' · kayıtlı ödemelere göre tahmin':''}</small></div><b>${r.amount===null?'Tutar bilinmiyor':fmt(r.amount)}</b></div>`).join('')}<button data-page="plan">Ödeme planına git</button></div>`:'';}
function subscriptionPayment(id,due){
 const item=state.subscriptions.find(row=>row.id===id);
 if(!item)return;
 planDialog('Abonelik ödemesi',`<p class="plan-dialog-note"><strong>${esc(item.name)}</strong><br>Planlanan vade: ${esc(due)}<br>Ödeme tutarı: ${fmt(item.amount)}</p>`+
  field('paidOn','Gerçek ödeme tarihi',C.today(),'date','required'),
  f=>commit(C.paySubscription(state,id,{paidOn:f.get('paidOn'),expectedDue:due})),'Ödemeyi kaydet');
}
function confirmSubscriptionRemoval(id){
 const item=state.subscriptions.find(row=>row.id===id);
 if(!item)return;
 planDialog('Abonelik silinsin mi?',`<p class="plan-dialog-note"><strong>${esc(item.name)}</strong><br>Kaydedilmiş ödemeler korunur.</p>`,()=>{
  const next=copy();
  next.subscriptions=next.subscriptions.filter(row=>row.id!==id);
  commit(next);
 },'Aboneliği sil',true);
}
function confirmBudgetRemoval(key){
 if(!Object.hasOwn(state.budgets,key))return;
 planDialog('Bütçe kaldırılsın mı?',`<p class="plan-dialog-note"><strong>${esc(key.slice(8))} · ${esc(key.slice(0,7))}</strong><br>Bu ayın bütçe sınırı kaldırılır. Kaydedilmiş giderler korunur.</p>`,()=>{
  const next=copy();
  delete next.budgets[key];
  commit(next);
 },'Bütçeyi kaldır',true);
}
function fitLayout(){
 const nav=$('nav');
 document.documentElement.style.setProperty('--nav-height',nav.getBoundingClientRect().height+'px');
}
const layoutObserver=new ResizeObserver(()=>requestAnimationFrame(fitLayout));layoutObserver.observe($('main'));layoutObserver.observe($('nav'));window.addEventListener('resize',fitLayout);
$('main').addEventListener('focusin',({target})=>{
 if(!target.matches(':focus-visible'))return;
 requestAnimationFrame(()=>{
  if(document.activeElement!==target)return;
  const rect=target.getBoundingClientRect();
  const clearance=parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
  const availableHeight=$('nav').getBoundingClientRect().top-2*clearance;
  // Keep the leading edge visible when the control is taller than the available space.
  if(rect.height>availableHeight&&rect.top<clearance)window.scrollBy(0,rect.top-clearance);
 });
});

function openMore(){
 if(!$('modal').open)openSheet('Diğer',renderMoreNavigation());
}

function selectMorePage(event){
 if(!$('modal').open)return;
 guardRepeatedActivation(event,event.pointerType==='touch');
 const destination=actionTrigger.dataset.destination;
 closeModal();
 actionTrigger=$('more');
 go(destination);
}

$('close').addEventListener('click',event=>{
 if($('modal').open&&$('more-options'))guardRepeatedActivation(event,event.pointerType==='touch');
},{capture:true});
$('modal').addEventListener('click',event=>{
 if(event.pointerType!=='touch'||$('modal').dataset.variant!=='transaction')return;
 if(event.target.closest('#submit,#close,#quick-add-options button,[data-delete]'))guardRepeatedActivation(event);
},{capture:true});

function openQuickAdd(){
 if($('modal').open)return;
 const choices=[
  ['addTransaction','wallet','Gider'],
  ['addIncome','cash','Gelir'],
  ['transfer','transactions','Transfer'],
  ['quickPayCard','bank','Kart Borcu Ödemesi','Yapılmış bir ödemeyi kaydet'],
 ];
 transactionDialog('Hızlı Ekle',`<div id="quick-add-options">${choices.map(([action,icon,label,description])=>
  `<button class="menu-row" type="button" data-action="${action}"${description?` aria-label="${label}" aria-describedby="quick-payment-help"`:''}>
   <span class="row-icon">${uiIcon(icon)}</span>
   <span><strong>${label}</strong>${description?`<small id="quick-payment-help">${description}</small>`:''}</span>
   ${uiIcon('next')}
  </button>`).join('')}</div>`,null,undefined,{backdrop:'menu'});
}

function hasBalanceStorage(){
 return typeof window.Android?.loadForCompare==='function'&&typeof window.Android?.saveIfUnchanged==='function';
}

function balanceRecordForm(role){
 const account=state.accounts.find(row=>row.id===detailId);
 if(!account||account.type==='card')return;
 modal(role==='anchor'?'Dayanak ekle':'Gözlem ekle',balanceObservationFields(account,role),data=>{
  if(!window.Android){commit(addReviewedBalanceRecord(state,account.id,role,data));return;}
  const snapshot=readBalanceApprovalSnapshot(window.Android);
  if(!snapshot)throw Error('Güncel hesap kaydı okunamadı. Veri tekrar okunmadan kayıt eklenemez.');
  const current=snapshot.state.accounts.find(row=>row.id===account.id);
  if(current?.type!==account.type||current.name!==account.name)throw Error('Hesap değişti. Hesabı yeniden açıp bilgileri kontrol et.');
  const next=addReviewedBalanceRecord(snapshot.state,account.id,role,data);
  const raw=C.backupText(next);
  if(!window.Android.saveIfUnchanged(snapshot.token,raw))throw Error('Kayıt eklenemedi. Hesabı yeniden açıp güncel bilgileri kontrol et.');
  setWallet(displayedWallet(next),tokenOf(raw));
  render();
 });
}

function refreshBalanceWallet(){
 const snapshot=readBalanceApprovalSnapshot(window.Android);
 balanceReviewToken=snapshot?.token??null;
 if(!snapshot)return false;
 setWallet(displayedWallet(snapshot.state),snapshot.token);
 return true;
}

function refreshBalanceHistory(next=page,id=detailId){
 let current=null,token='';
 if(window.Android){
  const snapshot=readBalanceApprovalSnapshot(window.Android);
  if(snapshot){current=snapshot.state;token=snapshot.token;}
 }else{
  try{current=C.readBackup(localStorage.getItem(key)||C.backupText(C.empty()));}catch{}
 }
 if(current){
  balanceHistoryArchive=current;
  setWallet(displayedWallet(current),token);
 }
 const archive=balanceHistoryArchive??state;
 const selected=next==='balanceApprovalDetail'&&archive.version>=3?
  archive.balanceReconciliation.approvals.find(approval=>approval.id===id):null;
 const accountId=next==='balanceApprovalHistory'?id:readBalanceApprovalEvidence(selected)?.accountId;
 const account=archive.accounts.find(row=>row.id===accountId);
 const entries=balanceApprovalHistory(archive,accountId,current,{
  limit:balanceHistoryLimit+1,approvalId:next==='balanceApprovalDetail'?id:undefined,
 });
 balanceHistoryView={
  accountId,accountName:account?.name??(balanceHistoryView.accountId===accountId?balanceHistoryView.accountName:undefined)??'Hesap bulunamıyor',
  entries:entries.slice(0,balanceHistoryLimit),hasMore:entries.length>balanceHistoryLimit,
  reveal:false,unavailable:current===null,movementLimit:50,
 };
}

function resetBalanceReview(next,id=detailId){
 balanceDraft={};
 balanceReviewToken=null;
 balanceHistoryView.reveal=false;
 if(next==='balanceReview'&&hasBalanceStorage())refreshBalanceWallet();
 if(next==='balanceApprovalHistory'||next==='balanceApprovalDetail'){
  balanceHistoryLimit=20;
  refreshBalanceHistory(next,id);
 }
}

function reexamineBalanceApproval(approvalId){
 refreshBalanceHistory();
 const entry=balanceHistoryView.entries.find(row=>row.approval.id===approvalId);
 if(entry?.evaluation.canReview&&entry.evaluation.status!=='current'){
  go('balanceReview',entry.evidence.observation.id);
 }else{
  render();focusMain();
 }
}

function showBalanceReviewError(message){
 const error=$('balance-review-error');
 if(!error)return;
 error.textContent=message;
 error.hidden=false;
 error.focus();
}

function showBalanceStep(draft,heading){
 balanceDraft=draft;
 render();
 const target=$(heading)??$('main').querySelector('h1');
 target.tabIndex=-1;
 target.focus();
}

function requireBalanceReview(message){
 showBalanceStep({restart:message},'balance-review-result');
}

function prepareBalanceReview(data){
 const {comparison,options}=balanceDraft;
 if(!comparison||comparison.evidence.movements.some(row=>row.matchStatus==='pending'))return;
 const coverageReview=readBalanceCoverage(comparison,data);
 const result=prepareBalanceApproval(window.Android,detailId,{...options,coverageReview},balanceReviewToken);
 if(result.status==='storage-unavailable'){
  requireBalanceReview('Güncel Android kayıtları okunamadı.');
  return;
 }
 const latest=result.comparison?.evidence;
 if(!latest||JSON.stringify({...latest,coverage:comparison.evidence.coverage})!==JSON.stringify(comparison.evidence)){
  requireBalanceReview('Karşılaştırmaya giren kayıtlar değişti. Yeni kayıtları kaynaklarınla yeniden karşılaştır.');
  return;
 }
 if(result.status==='prepared'){
  showBalanceStep({prepared:result},'balance-result-title');
  return;
 }
 showBalanceReviewError('Kapsam yetersiz. Her kaynak satırının referansını, tarihini ve işaretli tutarını kontrol et.');
}

function submitBalanceReview(event){
 if(page!=='balanceReview')return;
 event.preventDefault();
 const form=event.target;
 if(!form.isConnected)return;
 const data=new FormData(form);
 try{
  if(form.id==='balance-anchor-form'){
   const options=readBalanceAnchor(state,detailId,data);
   const comparison=compareBalanceObservation(state,detailId,options);
   if(comparison.status!=='calculated'){
    showBalanceReviewError(comparison.reason==='closing-mismatch'?
     'Kaynakların ortak gün sonu saat dilimini kontrol et. Örneğin Europe/Istanbul.':
     'Kaynakta yazan tarih ve tutarın seçtiğin dayanakla aynı olduğunu kontrol et.');
    return;
   }
   showBalanceStep({options,comparison},'balance-result-title');
  }else if(form.id==='balance-coverage-form'&&balanceReviewToken!==null){
   prepareBalanceReview(data);
  }else if(form.id==='balance-final-form'&&balanceDraft.prepared&&data.has('balance-confirmed')){
   const prepared=balanceDraft.prepared;
   balanceDraft={};
   $('balance-save').disabled=true;
   const result=saveBalanceApproval(window.Android,prepared,true);
   if(result.status==='saved'){
    setWallet(displayedWallet(result.state),tokenOf(C.backupText(result.state)));
    showBalanceStep({saved:{accountName:prepared.accountName,date:prepared.comparison.evidence.observation.date}},'balance-review-saved');
   }else if(result.status==='clock-behind'){
    showBalanceStep({clockBehind:result.previousApprovedAt},'balance-clock-title');
   }else{
    requireBalanceReview(result.status==='review-required'?
     'Güncel kayıtlar incelemenle uyuşmadı veya yazma sırasında değişti. Yeni kayıtları kaynaklarınla yeniden karşılaştır.':
     'Onay kaydedilemedi. Güncel kayıtları kaynaklarınla yeniden karşılaştır.');
   }
  }
 }catch(error){
  if(form.id==='balance-final-form'&&!balanceDraft.prepared)requireBalanceReview('Onay işlemi tamamlanamadı. Güncel kayıtları kaynaklarınla yeniden karşılaştır.');
  else showBalanceReviewError(error.message);
 }
}

function handleBackClick(){
 if(!window.handleBack())go(backFallback().page,null,null,{recordHistory:false});
}

const actions={
 snoozeReminder:()=>snoozeReminder(actionTrigger.dataset.reminder),
 undoReminderSnooze:()=>{
  const target=focusTarget(actionTrigger);
  changeSnooze(actionTrigger.dataset.reminder);
  restoreFocus(target);
 },
 enableReminders:()=>Android.setRemindersEnabled(true),
 disableReminders:()=>Android.setRemindersEnabled(false),
 reminderSystemSettings:()=>Android.openReminderSettings(),
 applyCategorySuggestion:event=>{
  if(!actionTrigger.isConnected)return;
  const {transactionId,suggestedCategory}=actionTrigger.dataset;
  const row=state.transactions.find(t=>t.id===transactionId);
  if(expenseCategorySuggestion(row)?.category!==suggestedCategory)return;
  const target=focusTarget(actionTrigger.closest('.transaction-with-suggestion').querySelector('[data-edit]'));
  guardRepeatedActivation(event);
  commit(C.setTransactionCategory(state,row.id,suggestedCategory,{confirm:true}));
  restoreFocus(target);
  notice('Kategori güncellendi.');
 },
 chooseTransactionCategory:()=>{
  const row=state.transactions.find(t=>t.id===actionTrigger.dataset.transactionId);
  const canReview=reviewablePdfExpense(row);
  if(!canReview&&!expenseCategorySuggestion(row))return;
  const name=canReview?(row.merchantName??row.sourceDesc):null;
  const remember=name&&canRememberPdfMerchant(name)?
   '<label class="transaction-reviewed"><input name="remember-pdf-merchant" type="checkbox"><span>Bu satıcıyı hatırla</span></label>'+
   '<p class="notice">Bu kategori, eşleşen yeni PDF harcamalarına otomatik uygulanır.</p>':'';
  const choices=(row.category?'':options([['','Kategorisiz']],''))+categoryOptions(row.kind,row.category);
  modal('Kategori seç',`<p>${esc(row.desc)}</p>`+select('category','Kategori',choices)+remember,form=>{
   const category=form.get('category');
   if(!category&&category===row.category)return;
   let next=C.setTransactionCategory(state,row.id,category,{confirm:true});
   if(remember&&form.get('remember-pdf-merchant')==='on'){
    const rule=C.merchantRule(next,name);
    next=C.saveMerchantRule(next,name,category,rule?.id,{autoApplyPdf:true});
   }
   if(next===state)return;
   commit(next);
   notice('Kategori güncellendi.');
  });
 },
 quickAdd:openQuickAdd,
 selectReportMonth:()=>{if(isReportPage(page))selectPeriod(actionTrigger.dataset.selectReportMonth,{fromChart:true});},
 openMore,
 selectMorePage,
 quickPayCard:()=>{
  const account=page==='account'?state.accounts.find(a=>a.id===detailId):undefined;
  if(account?.type==='card')payCardForm(account.id);
  else payCardForm(undefined,{sourceId:account?.id});
 },
 back:handleBackClick,
 balanceBack:handleBackClick,
 balanceHistoryBack:handleBackClick,
 balanceHistoryReveal:()=>{
  balanceHistoryView.reveal=!balanceHistoryView.reveal;
  render();$('balance-history-reveal')?.focus({preventScroll:true});
 },
 balanceHistoryRefresh:()=>{
  refreshBalanceHistory();
  render();$('balance-history-refresh')?.focus({preventScroll:true});
  notice(balanceHistoryView.unavailable?'Güncel kayıtlar okunamadı. Onayların güncelliği değerlendirilemiyor.':'Onayların güncelliği yeniden değerlendirildi.');
 },
 balanceHistoryMore:()=>{
  const visible=balanceHistoryView.entries.length;
  balanceHistoryLimit+=20;
  refreshBalanceHistory();
  render();
  $('main').querySelectorAll('[data-balance-approval]')[visible]?.focus();
 },
 balanceHistoryMoreMovements:()=>{
  const visible=balanceHistoryView.movementLimit;
  balanceHistoryView.movementLimit+=50;
  render();
  const movement=$('main').querySelectorAll('.balance-historical-row')[visible];
  if(movement){movement.tabIndex=-1;movement.focus();}
 },
 balanceAddAnchor:()=>balanceRecordForm('anchor'),
 balanceAddObservation:()=>balanceRecordForm('observation'),
 balanceChangeAnchor:()=>{
  resetBalanceReview('balanceReview');
  showBalanceStep({},'balance-anchor-title');
 },
 balanceRestart:()=>{
  if(!refreshBalanceWallet()){showBalanceReviewError('Android kayıtları okunamadı.');return;}
  showBalanceStep({},'balance-anchor-title');
 },
 clearExpenseCategory:()=>{expenseCategory=null;render();focusMain();},
 addImportCard:()=>accountForm(null,{fromImport:true}),
 moreAccountHistory:()=>{
  const id=actionTrigger.getAttribute('aria-controls');
  const shown=$(id).querySelectorAll('[data-edit]').length;
  accountHistoryLimits.set(accountHistoryKey(id),shown+V.ACCOUNT_HISTORY_PAGE_SIZE);
  render();
  $(id).querySelectorAll('[data-edit]')[shown]?.focus();
 },
 more:()=>{
  const id=actionTrigger.getAttribute('aria-controls');
  const shown=$(id).querySelectorAll('[data-edit]').length;
  listLimit+=150;render();
  $(id).querySelectorAll('[data-edit]')[shown]?.focus();
 },
 toggleReportMovements:()=>{
  reportFilters.reveal=!reportFilters.reveal;
  render();$('report-movements-toggle')?.focus({preventScroll:true});
 },
 recover:()=>previewRecovery(Number(actionTrigger?.dataset.slot||3)),
 merchantRule:()=>merchantRuleForm(),
 cancelCategoryRemoval:closeModal,
 addSavingsGoal:()=>savingsGoalForm(),
 editSavingsGoal:()=>savingsGoalForm(C.savingsGoals(state).find(row=>row.id===actionTrigger.dataset.goalId)),
 removeSavingsGoal:()=>confirmSavingsGoalRemoval(actionTrigger.dataset.goalId),
 addAccount:()=>accountForm(),addTransaction:()=>transactionForm(),addIncome:()=>transactionForm(null,'income'),transfer:()=>transactionForm(null,'transfer'),payCard:()=>payCardForm(),incomePlan:()=>incomePlanForm(),
 incomeCategory:()=>{
  const open=page==='plan'||page==='incomePlans'?planDialog:settingsDialog;
  open('Gelir kategorisi ekle',field('name','Kategori adı','','text','required maxlength="80"'),f=>{
   const next=copy();
   next.incomeCategories.push(f.get('name').trim());
   commit(next);
  });
 },
 demo:()=>{if(readSlot(1)!==null)throw Error('Örnek cüzdan yalnızca henüz kayıt yapılmamış bir cüzdanda açılır. Mevcut verilerin korunuyor.');commit(C.demo());notice('Yapay örnek kayıtlar oluşturuldu.');},
 category:()=>settingsDialog('Kategori ekle',field('name','Kategori adı','','text','required maxlength="80"'),f=>commit(C.addExpenseCategory(state,f.get('name')))),
 budget:()=>planDialog('Aylık bütçe','<p class="plan-dialog-note">Seçtiğin ay ve kategori için harcama sınırı belirle.</p>'+field('period','Dönem',period,'month','required')+select('category','Kategori',options([['Toplam','Toplam'],...state.categories.filter(c=>c!=='Toplam').map(c=>[c,c])],'Toplam'))+field('amount','Bütçe sınırı (TL)','','text','inputmode="decimal" required'),f=>{const next=copy();next.budgets[f.get('period')+'|'+f.get('category')]=C.money(f.get('amount'));commit(next);}),
 subscription:()=>{if(!state.accounts.length)throw Error('Önce hesap ekle.');planDialog('Aylık abonelik','<p class="plan-dialog-note">Sonraki vadeyi planla. Ödeme yapınca gerçek tarihi Ödendi adımından kaydet.</p>'+field('name','Abonelik adı','','text','required maxlength="80"')+field('amount','Tutar (TL)','','text','inputmode="decimal" required')+field('next','Sonraki vade',C.today(),'date','required')+select('account','Ödeme hesabı',accountOptions()),f=>{const next=copy();next.subscriptions.push({id:C.id(),name:f.get('name').trim(),amount:C.money(f.get('amount')),next:f.get('next'),account:f.get('account'),category:C.activeExpenseCategory(state,'Abonelik')});commit(next);});},
 pdf:()=>{
  clearImportFailure();
  invalidatePdfPreview();
  $('statement-pdf')?.focus({preventScroll:true});
  if(!window.Android){showImportFailure('pdf','PDF seçimi Android uygulamasında çalışır. Tarayıcı önizlemesinde CSV kullanabilirsin.');return;}
  const request=pdfRequest=C.id();
  notice('PDF seçildikten sonra cihazda okunacak…');
  try{Android.pickPdf(request);}catch{window.onPdfError('Dosya seçici açılamadı.',request);}
 },
 csv:()=>{
  const opener=$('statement-csv')||actionTrigger||document.activeElement;
  csvOpener=focusTarget(opener);
  clearImportFailure();
  restoreFocus(csvOpener,{returning:true});
  $('csv-file').click();
 },
 retryImport:()=>{if(importFailure)actions[importFailure.format]();},
 restore:()=>{
  const opener=backupFileOpener=focusTarget(actionTrigger);
  if(backupFailure)showBackupFailure('',opener);
  try{$('backup-file').click();}
  catch{
   backupFileOpener=null;
   showBackupFailure('Dosya seçici açılamadı.',opener,'restore');
  }
 },
 backup:()=>{
  if(backupFailure)showBackupFailure('',focusTarget(actionTrigger));
  const raw=validatedExport();if(window.Android)Android.exportBackup(raw);else{const u=URL.createObjectURL(new Blob([raw],{type:'application/json'})),a=document.createElement('a');a.href=u;a.download='ekstre-ajani-yedek.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);}
 },
 confirmImport:()=>{
  if(!pending)return;
  if(pending.reconciliation?.status==='mismatch')throw Error('Ekstre toplamları çelişiyor; kayıt yapılamaz.');
  if(pending.reconciliation?.status!=='verified'&&!$('acknowledge-import')?.checked)throw Error('Toplamları doğrulanamayan ekstreyi kaydetmeden önce uyarıyı onayla.');
  const lookup=pdfCategoryLookup();
  const rows=pending.rows.map((row,index)=>{
   const {category,explicit,automatic}=pdfImportCategory(row,lookup,importDraft.suggestions.get(index));
   return explicit||automatic?{...row,category,categoryConfirmed:true}:{...row,category};
  });
  try{commit(C.importStatement(state,{...pending,rows},$('import-account').value));}
  catch(error){
   const message=$('statement-save-error');
   importDraft.saveError=error.message;
   if(message){message.textContent=error.message;message.hidden=false;message.focus();}
   throw error;
  }
  period=pending.period;pending=null;render();$('statement-history-title')?.focus();notice('Ekstre kaydedildi.');
 },
 cancelImport:()=>{invalidatePdfPreview();document.querySelector('[data-action="pdf"]')?.focus();}
};
document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;actionTrigger=b;try{if('balanceHistory' in b.dataset){go('balanceApprovalHistory',b.dataset.balanceHistory);}else if(b.dataset.balanceApproval){go('balanceApprovalDetail',b.dataset.balanceApproval);}else if(b.dataset.balanceReapprove){reexamineBalanceApproval(b.dataset.balanceReapprove);}else if(b.dataset.balanceReview){go('balanceReview',b.dataset.balanceReview);}else if('reportCategory' in b.dataset){go('reportCategory',b.dataset.reportCategory);}else if('expenseCategory' in b.dataset){go('transactions',null,b.dataset.expenseCategory);}else if(b.dataset.statementView){go('statement',b.dataset.statementView);}else if(b.dataset.cardView||b.dataset.accountView){go('account',b.dataset.cardView||b.dataset.accountView);}else if(b.dataset.payCard)payCardForm(b.dataset.payCard);else if(b.dataset.bindPayment)attachPaymentForm(b.dataset.bindPayment);else if(b.dataset.incomeReceive)receiveIncomeForm(b.dataset.incomeReceive,b.dataset.due);else if(b.dataset.incomeDelete)confirmIncomePlanRemoval(b.dataset.incomeDelete);else if(b.dataset.page)go(b.dataset.page);else if(b.dataset.action)actions[b.dataset.action](e);else if(b.dataset.expenseCategoryEdit)expenseCategoryForm(b.dataset.expenseCategoryEdit);else if(b.dataset.expenseCategoryRemove)confirmExpenseCategoryRemoval(b.dataset.expenseCategoryRemove);else if(b.dataset.merchantRule)merchantRuleForm(state.merchantCategoryRules.find(r=>r.id===b.dataset.merchantRule));else if(b.dataset.removeRule)confirmMerchantRuleRemoval(b.dataset.removeRule);else if(b.dataset.edit)transactionForm(state.transactions.find(t=>t.id===b.dataset.edit));else if(b.dataset.account)accountForm(state.accounts.find(t=>t.id===b.dataset.account));else if(b.dataset.delete)confirmTransactionRemoval(b.dataset.delete);else if(b.dataset.pay)subscriptionPayment(b.dataset.pay,b.dataset.due);else if(b.dataset.unlink){commit(C.resolveCandidate(state,b.dataset.unlink,'unlink'));}else if(b.dataset.link)confirmReviewDecision(b.dataset.link,'link');else if(b.dataset.distinct)confirmReviewDecision(b.dataset.distinct,'distinct');else if(b.dataset.subdelete)confirmSubscriptionRemoval(b.dataset.subdelete);else if(b.dataset.budget)confirmBudgetRemoval(b.dataset.budget);}catch(error){if(b.closest('#quick-add-options'))showDialogError(error.message);else if(b.dataset.action==='backup'||b.dataset.action==='recover')showBackupFailure(error.message,focusTarget(b),b.dataset.action);else errorNotice(error.message);}finally{actionTrigger=null;}});
function updateImportTarget(field){
 field.nextElementSibling.firstElementChild.textContent=field.selectedOptions[0]?.textContent??'';
}
function rememberImportAccount(field){
 importDraft.account=field.value;
 importDraft.saveError='';
 updateImportTarget(field);
 $('statement-import-target').innerHTML=V.pdfImportTarget(state,pending,field.value);
 const error=$('statement-save-error');
 error.textContent='';
 error.hidden=true;
}
$('fields').addEventListener('change',event=>{
 if(event.target.matches('[data-csv-target]'))updateImportTarget(event.target);
});
$('main').addEventListener('submit',submitBalanceReview);
$('main').addEventListener('change',event=>{
 if(event.target.id==='balance-confirmed')$('balance-save').disabled=!event.target.checked;
 if(!pending)return;
 const field=event.target;
 if(field.id==='import-account')rememberImportAccount(field);
 else if(field.id==='acknowledge-import'){
  importDraft.acknowledged=field.checked;
  document.querySelector('[data-action="confirmImport"]').disabled=!field.checked||!$('import-account').value;
 }
 else if('categorySuggestion' in field.dataset){
  const index=Number(field.dataset.categorySuggestion);
  if(field.checked)importDraft.suggestions.set(index,field.value);
  else importDraft.suggestions.delete(index);
  const {category}=pdfImportCategory(pending.rows[index],pdfCategoryLookup(),importDraft.suggestions.get(index));
  field.closest('.import-row').querySelector('.import-row-category').textContent=category?' · '+category:'';
 }
});
$('settings').dataset.page='settings';
$('backup-file').onchange=async e=>{
 const file=e.target.files[0],opener=backupFileOpener||focusTarget(document.activeElement);
 backupFileOpener=null;
 e.target.value='';
 if(!file)return;
 if(file.size>C.BACKUP_LIMIT){
  showBackupFailure('Yedek 32 MB’den büyük olamaz.',opener,'restore');
  return;
 }
 try{
  const raw=await file.text();
  let next;
  try{next=C.readBackup(raw);}
  catch(error){
   showBackupFailure(restoreReadFailureMessage(error),opener,'restore');
   return;
  }
  restoreExternal(next,opener);
 }catch{showBackupFailure(unreadableRestoreFile,opener,'restore');}
};
$('csv-file').onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;try{
 if(file.size>5*1024*1024)throw Error('CSV en fazla 5 MB olabilir.');
 const rows=parseStatementCsv(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())),groups=[...new Set(rows.map(r=>JSON.stringify([r.bank,r.card])))];
 const previewRules=state.merchantCategoryRules,lookup=C.indexCategorySuggestions(state);
 const suggestions=new Map();
 for(const row of rows){
  if(row.kind==='odeme'||suggestions.has(row.desc))continue;
  const category=lookup(row.desc)?.category;
  if(category&&category!==row.category)suggestions.set(row.desc,category);
 }
 const merchants=[...suggestions.keys()];
 const categoryChoices=merchants.map((name,i)=>importCategoryOption(name,null,i,undefined,suggestions.get(name))).join('');
 clearImportFailure();
 modal('CSV aktarımı',V.csvImportPreview({state,esc,fmt},rows,categoryChoices),f=>{
  const targets=groups.map((g,i)=>f.get('card-'+i));if(targets.some(t=>!t)||new Set(targets).size!==targets.length)throw Error('Her kaynak kart için ayrı bir hedef kredi kartı seç.');
  const chosen=new Set(merchants.filter((_,i)=>document.querySelector(`#fields [data-category-suggestion="${i}"]:checked`)));
  const currentLookup=state.merchantCategoryRules===previewRules?lookup:C.indexCategorySuggestions(state);
  const selected=rows.map(r=>r.kind!=='odeme'&&chosen.has(r.desc)?{...r,category:currentLookup(r.desc)?.category??r.category}:r);
  const previousIds=new Set(state.transactions.map(row=>row.id));
  let next=state;
  for(const [i,g]of groups.entries())next=C.importCsv(next,selected.filter(r=>JSON.stringify([r.bank,r.card])===g),targets[i]);
  const added=next.transactions.filter(row=>!previousIds.has(row.id));
  const review=added.filter(row=>row.matchStatus==='pending').length;
  commit(next);period=rows.at(-1).date.slice(0,7);render();
  notice(`CSV aktarımında ${rows.length} satır okundu. ${added.length-review} kaydedildi, ${review} incelemede, ${rows.length-added.length} daha önce işlendi.`);
 },'Kaydet',csvOpener,{variant:'statement-csv',dismissLabel:'Vazgeç'});
}catch(error){showImportFailure('csv',error.message);}};

render();
$('header-actions').hidden=false;
$('nav').hidden=false;
if(!loadFailed&&window.Android?.takeReminderLaunch?.()===true)window.showReminders();
