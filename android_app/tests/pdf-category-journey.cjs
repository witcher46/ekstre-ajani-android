const assert=require('node:assert/strict');
const openRoute=require('./journey-navigation.cjs');

const qnb=[
  'QNB', 'Hesap Kesim Tarihi: 05/11/2026', 'Onceki Donem Hesap Ozeti Borcu: 0.00',
  'Donem Borcu: 67.00',
  '01/11/2026 POS/KOMAGENE SENTETIK 10.00',
  '02/11/2026 YEMEN KAHVESI 20.00',
  '03/11/2026 SENTETIK ECZANESI 30.00',
  '03/11/2026 ORNEK ECZANESI 8.00',
  '03/11/2026 KOMAGENE MARKET 4.00',
  '04/11/2026 EFT KOMAGENE 5.00',
  '04/11/2026 ODEME KOMAGENE 10.00',
].join('\n');
const yapi=[
  'YAPI VE KREDİ', 'Hesap Özeti Tarihi: 05.12.2026', 'Önceki Hesap Özeti Borcu (TL): 0,00',
  'Hesap Özeti Borcu (TL): 40,00', 'İşlem Tarihi Açıklama Harcama (TL) Worldpuan',
  '01.12.2026 SENTETİK ECZANESİ 10,00 0,00',
  '02.12.2026 YEMEN KAHVESİ SENTETİK 20,00 0,00',
  '03.12.2026 KOMAGENE 5678 BURSA 3,00 0,00',
  '04.12.2026 SENTETİK KAFE 7,00 0,00',
].join('\n');

const legacy=[
  'QNB', 'Hesap Kesim Tarihi: 05/09/2026', 'Onceki Donem Hesap Ozeti Borcu: 0.00',
  'Donem Borcu: 38.00',
  '01/09/2026 KOMAGENE ESKI SENTETIK 11.00',
  '01/09/2026 SENTETIK ESKI ECZANESI 9.00',
  '02/09/2026 SENTETIK INCELENMIS KAFE 8.00',
  '03/09/2026 YEMEN KAHVESI ESKI 6.00',
  '04/09/2026 ECZANESI MARKET 4.00',
].join('\n');

async function checkLegacyCategories(page,readWallet,openPdf,save){
  await page.evaluate(async text=>{
    const C=await import('/core.mjs');
    const {parseStatement}=await import('/parser.mjs');
    const key='ekstre-android-v1';
    let wallet=JSON.parse(localStorage.getItem(key));
    const parsed=parseStatement(text);
    const rows=parsed.rows.map(row=>({...row,category:'Diğer'}));
    wallet=C.importStatement(wallet,{...parsed,rows},'synthetic-card');
    const byDesc=desc=>wallet.transactions.find(row=>row.desc===desc);
    const reviewed=byDesc('SENTETIK INCELENMIS KAFE');
    wallet.transactions=wallet.transactions.map(row=>row===reviewed?{...row,reviewed:true}:row);
    wallet=C.addTransaction(wallet,{
      id:'synthetic-manual-split',account:'synthetic-card',date:'2026-09-15',
      desc:'KOMAGENE BOLUNMUS',kind:'expense',category:'Diğer',amount:700,
    },{allocations:[{category:'Giyim',amount:300},{category:'Market / Gıda',amount:400}]});
    wallet=C.setTransactionCategory(wallet,byDesc('YEMEN KAHVESI ESKI').id,'Eğitim');
    localStorage.setItem(key,JSON.stringify(wallet));
  },legacy);
  const before=await readWallet();
  const candidate=before.transactions.find(row=>row.desc==='KOMAGENE ESKI SENTETIK');
  const keep=before.transactions.find(row=>row.desc==='SENTETIK ESKI ECZANESI');
  const inspect=async()=>{
    await openRoute(page,'import');
    await page.getByRole('button',{name:/Detayı aç · QNB · 2026-09/}).click();
    await page.getByRole('heading',{name:'QNB · 2026-09',exact:true}).waitFor();
  };
  await page.reload();
  await inspect();
  const advice=page.getByRole('button',{name:/^Öneriyi uygula:/});
  assert.deepEqual(await advice.evaluateAll(buttons=>buttons.map(b=>b.dataset.transactionId).sort()),[candidate.id,keep.id].sort());
  assert.deepEqual(await readWallet(),before,'opening previously imported records does not write');

  const accept=page.getByRole('button',{name:'Öneriyi uygula: '+candidate.desc,exact:true});
  await page.setViewportSize({width:320,height:720});
  await page.locator('html').evaluate(html=>html.style.fontSize='200%');
  assert.equal(await accept.evaluate(button=>{
    const bounds=button.getBoundingClientRect();
    return bounds.height>=48&&bounds.left>=0&&bounds.right<=document.documentElement.clientWidth+1;
  }),true,'review action fits narrow large text');
  await accept.focus();
  await page.keyboard.press('Enter');
  assert.equal(await accept.count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.edit),candidate.id);
  const afterAccept={...before,transactions:before.transactions.map(row=>row.id===candidate.id?
    {...row,category:'Dışarıda yeme',categoryConfirmed:true}:row)};
  assert.deepEqual(await readWallet(),afterAccept,'applying changes only the one category and marks the choice');

  const choose=page.getByRole('button',{name:'Başka kategori seç: '+keep.desc,exact:true});
  await choose.click();
  const dialog=page.getByRole('dialog',{name:'Kategori seç'});
  assert.equal(await dialog.getByLabel('Kategori').inputValue(),'Diğer');
  await page.keyboard.press('Escape');
  assert.deepEqual(await readWallet(),afterAccept,'cancel leaves the wallet intact');
  await choose.click();
  await dialog.getByRole('button',{name:'Kaydet',exact:true}).click();
  const afterKeep={...afterAccept,transactions:afterAccept.transactions.map(row=>
    row.id===keep.id?{...row,categoryConfirmed:true}:row)};
  assert.deepEqual(await readWallet(),afterKeep);
  await page.reload();
  await inspect();
  assert.equal(await advice.count(),0);
  await openPdf(legacy);
  await save();
  const replayed=await readWallet();
  const ordered=wallet=>({...wallet,transactions:[...wallet.transactions].sort((a,b)=>a.id.localeCompare(b.id))});
  assert.deepEqual(ordered(replayed),ordered(afterKeep),'replay keeps IDs, amounts, notes, allocations and explicit categories');

  const totals=await page.evaluate(async({before,after})=>{
    const C=await import('/core.mjs');
    return [before,after].map(wallet=>{
      const {net,spent,refunds}=C.summary(wallet,'2026-09');
      return [net,spent,refunds,wallet.accounts.map(account=>C.balance(wallet,account))];
    });
  },{before,after:await readWallet()});
  assert.deepEqual(totals[1],totals[0]);
  console.log('Older PDF category suggestions are opt-in and preserve replay keys, allocations and ledger totals');
}

async function checkQnbDebtAndLearning(page,initialWallet){
  const walletKey='ekstre-android-v1';
  const load=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),walletKey);
  const current=[
    'QNB','Hesap Kesim Tarihi: 05/11/2026','Önceki Dönem Bakiyeniz: 100.00',
    'Asgari Ödeme Tutarı (TL)   Dönem Borcu (TL)   Toplam Kart Borcu (TL)',
    '200,00   1.234,50   2.678,90','03/11/2026 ZURMAVIL SENTETIK 1134.50',
  ].join('\n');
  await page.evaluate(async({wallet,key,current})=>{
    const C=await import('/core.mjs');
    const {parseStatement}=await import('/parser.mjs');
    wallet.transactions=[];
    wallet.statements=[];
    wallet.merchantCategoryRules=[];
    const old=parseStatement('QNB\nHesap Kesim Tarihi: 05/10/2026\nOnceki Donem Borcu: 0.00\nDonem Borcu: 15.00\n01/10/2026 ORNEK SEKERLEME 15.00');
    const seeded=C.importStatement(wallet,{...old,rows:old.rows.map(row=>({...row,category:'Diğer'}))},'synthetic-card');
    const parsed=parseStatement(current);
    const historical={...parsed,debt:null,reconciliation:{...parsed.reconciliation,status:'unverified'}};
    localStorage.setItem(key,JSON.stringify(C.importStatement(seeded,historical,'synthetic-card')));
  },{wallet:initialWallet,key:walletKey,current});
  await page.reload();
  await openRoute(page,'wallet');
  await page.locator('[data-card-view="synthetic-card"]').click();
  assert.match(await page.locator('[data-stat=cardStatementDebt]').innerText(),/Bilinmiyor/);
  assert.match(await page.locator('.card-statement-summary').innerText(),/Orijinal PDF’yi aynı karta yeniden aktar/);
  const prior=await load();
  await openRoute(page,'import');
  const preview=page.getByRole('region',{name:'Aktarım önizlemesi'});
  const show=async text=>{
    await page.evaluate(text=>window.onPdfText(text),text);
    await preview.waitFor();
  };
  const save=async()=>{
    await preview.getByRole('button',{name:'Onayla ve kaydet'}).click();
    await preview.waitFor({state:'detached'});
  };
  await show(current);
  assert.equal(await preview.getByText('Toplamlar doğrulandı',{exact:true}).count(),1,'QNB summary must verify before saving');
  await save();
  const refreshed=await load();
  assert.equal(refreshed.statements.find(row=>row.period==='2026-11').debt,123450);
  assert.deepEqual(refreshed.transactions,prior.transactions,'refresh preserves existing movement IDs and immutable keys');
  await page.getByRole('button',{name:/Detayı aç · QNB · 2026-11/}).click();
  assert.match(await page.locator('.statement-overview').innerText(),/Dönem borcu\s*₺1\.234,50/);
  await page.getByRole('button',{name:'Kredi kartını aç'}).click();
  assert.match(await page.locator('[data-stat=cardStatementDebt]').innerText(),/1\.234,50/);

  const openOther=async month=>{
    await openRoute(page,'reports');
    await page.getByLabel('Seçili ay',{exact:true}).fill(month);
    await page.locator('[data-report-category="Diğer"]').click();
    await page.getByRole('heading',{name:'Diğer',exact:true}).waitFor();
  };
  await openOther('2026-10');
  await page.setViewportSize({width:320,height:720});
  await page.locator('html').evaluate(html=>html.style.fontSize='200%');
  const before=await load();
  const suggestion=page.getByRole('button',{name:'Öneriyi uygula: ORNEK SEKERLEME'});
  assert.equal(await suggestion.evaluate(button=>{
    const r=button.getBoundingClientRect();
    return r.height>=48&&r.left>=0&&r.right<=document.documentElement.clientWidth+1;
  }),true);
  await suggestion.focus();
  await page.keyboard.press('Enter');
  const changed=await load();
  assert.deepEqual(changed,{...before,transactions:before.transactions.map(row=>row.desc==='ORNEK SEKERLEME'?
    {...row,category:'Market / Gıda',categoryConfirmed:true}:row)});

  await openOther('2026-11');
  const chosen=page.getByRole('button',{name:'Kategori seç: ZURMAVIL SENTETIK',exact:true});
  await chosen.click();
  const dialog=page.getByRole('dialog',{name:'Kategori seç'});
  const memory=dialog.getByRole('checkbox',{name:'Bu satıcıyı hatırla'});
  assert.equal(await memory.isChecked(),false);
  await dialog.getByLabel('Kategori',{exact:true}).selectOption('Giyim');
  await memory.check();
  await page.keyboard.press('Escape');
  assert.deepEqual(await load(),changed);
  await chosen.click();
  await dialog.getByLabel('Kategori',{exact:true}).selectOption('Giyim');
  await memory.check();
  await dialog.getByRole('button',{name:'Kaydet',exact:true}).click();
  const remembered=await load();
  const rule=remembered.merchantCategoryRules.find(rule=>rule.merchant==='ZURMAVIL SENTETIK');
  assert.equal(rule?.autoApplyPdf,true);
  assert.equal(rule.category,'Giyim');
  const preserved=await page.evaluate(async wallet=>{
    const C=await import('/core.mjs');
    return C.readBackup(C.backupText(wallet)).merchantCategoryRules;
  },remembered);
  assert.deepEqual(preserved,remembered.merchantCategoryRules);
  await page.reload();
  await openRoute(page,'import');
  await show([
    'QNB','Hesap Kesim Tarihi: 05/12/2026','Önceki Dönem Bakiyeniz: 1234.50',
    'Dönem Borcu: 1255.00','03/12/2026 Zurmavil / Sentetik 20.50',
  ].join('\n'));
  assert.match(await preview.locator('.statement-movement-row small').innerText(),/Giyim/);
  assert.equal(await preview.locator('[data-category-suggestion]').count(),0);
  await save();
  assert.equal((await load()).transactions.find(row=>row.period==='2026-12').category,'Giyim');

  const latest=await load();
  const target=latest.transactions.find(row=>row.period==='2026-11');
  await openRoute(page,'reports');
  await page.getByLabel('Seçili ay',{exact:true}).fill('2026-11');
  await page.locator('[data-report-category="Giyim"]').click();
  await page.locator('#report-category-transactions [data-edit="'+target.id+'"]').click();
  const edit=page.getByRole('dialog',{name:'İşlem ayrıntısı'});
  await edit.getByLabel('Kategori',{exact:true}).selectOption('Diğer');
  await edit.getByRole('button',{name:'Kaydet',exact:true}).click();
  await openOther('2026-11');
  assert.equal(await chosen.count(),0,'explicit Diğer is not offered for automatic review');
  await openRoute(page,'import');
  await show(current);
  await save();
  assert.equal((await load()).transactions.find(row=>row.id===target.id).category,'Diğer');
  assert.equal((await load()).transactions.length,latest.transactions.length);
  await openRoute(page,'categories');
  await page.locator('[data-merchant-rule="'+rule.id+'"]').click();
  const ruleForm=page.getByRole('dialog',{name:'Satıcı kuralını düzenle'});
  await ruleForm.getByLabel('Yeni PDF harcamalarında otomatik uygula').uncheck();
  await ruleForm.getByRole('button',{name:'Kaydet',exact:true}).click();
  assert.equal((await load()).merchantCategoryRules[0].autoApplyPdf,undefined);
  await page.evaluate(async key=>{
    const C=await import('/core.mjs');
    const wallet=JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key,JSON.stringify(C.removeExpenseCategory(wallet,'Abonelik',{removeRules:true})));
  },walletKey);
  await page.reload();
  await openRoute(page,'import');
  await show([
    'YAPI VE KREDİ','Hesap Özeti Tarihi: 05.01.2027','Önceki Hesap Özeti Borcu (TL): 0,00','Hesap Özeti Borcu (TL): 81,00',
    '01.01.2027 ZURMAVIL SENTETIK 20,00 0,00','02.01.2027 GOOGLE * GOOGLE ONE 15,00 0,00',
    '03.01.2027 GOOGLE DUOLINGO LEARN 22,00 0,00','04.01.2027 ÖRNEK KURUYEMİŞ 24,00 0,00',
  ].join('\n'));
  assert.deepEqual((await preview.locator('.import-row-category').allTextContents()).map(label=>label.slice(3)),[
    'Diğer','Oyun / Dijital','Eğitim','Market / Gıda',
  ]);
  await save();
  const next=(await load()).transactions.filter(row=>row.period==='2027-01');
  assert.deepEqual(next.map(row=>row.category),['Diğer','Oyun / Dijital','Eğitim','Market / Gıda']);
  assert.equal((await load()).subscriptions.length,prior.subscriptions.length);
  console.log('QNB refresh recovered only labelled debt; report review learned, replayed and disabled a fictional merchant rule');
}

module.exports=async function checkPdfCategories(page,initialWallet){
  if(process.argv.includes('--qnb-debt-learning'))return checkQnbDebtAndLearning(page,initialWallet);
  const readWallet=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('ekstre-android-v1')));
  const preview=page.getByRole('region',{name:'Aktarım önizlemesi'});
  const openPdf=async text=>{
    await page.evaluate(text=>window.onPdfText(text),text);
    await preview.getByText('Toplamlar doğrulandı',{exact:true}).waitFor();
  };
  const save=async()=>{
    await preview.getByRole('button',{name:'Onayla ve kaydet'}).click();
    await preview.waitFor({state:'detached'});
  };
  const visibleCategory=merchant=>preview.locator('.import-row').filter({
    has:page.getByText(merchant,{exact:true}),
  }).locator('.statement-movement-row small').innerText();

  await page.evaluate(async initialWallet=>{
    const C=await import('/core.mjs');
    const key='ekstre-android-v1';
    let wallet=initialWallet;
    wallet.transactions=[];
    wallet.statements=[];
    wallet.merchantCategoryRules=[];
    for(const [name,category] of [['YEMEN KAHVESI SENTETIK','Ulaşım'],['KOMAGENE 1234 ANKARA','Giyim'],
      ['KOMAGENE 5432 İZMİR','Eğitim'],['SENTETIK ECZANESI','Diğer']]){
      wallet=C.saveMerchantRule(wallet,name,category);
    }
    localStorage.setItem(key,JSON.stringify(wallet));
  },initialWallet);
  await page.reload();
  await openRoute(page,'import');

  await openPdf(qnb);
  for(const [merchant,category] of [
    ['POS/KOMAGENE SENTETIK','Dışarıda yeme'],['YEMEN KAHVESI','Dışarıda yeme'],['ORNEK ECZANESI','Sağlık'],
    ['KOMAGENE MARKET','Diğer'],['EFT KOMAGENE','Diğer'],['ODEME KOMAGENE','Kart ödemesi'],
  ]){
    assert.ok((await visibleCategory(merchant)).endsWith(' · '+category),merchant+' should preview '+category);
  }
  await preview.getByLabel(/SENTETIK ECZANESI · Öneriyi seç: Diğer/).check();
  await save();
  const november=(await readWallet()).transactions;
  assert.deepEqual(november.map(({category,amount})=>[category,amount]),[
    ['Dışarıda yeme',1000],['Dışarıda yeme',2000],['Diğer',3000],['Sağlık',800],
    ['Diğer',400],['Diğer',500],['Kart ödemesi',1000],
  ]);

  await openPdf(yapi);
  assert.ok((await visibleCategory('SENTETİK KAFE')).endsWith(' · Dışarıda yeme'));
  assert.ok((await visibleCategory('KOMAGENE 5678 BURSA')).endsWith(' · Diğer'));
  assert.ok((await visibleCategory('YEMEN KAHVESİ SENTETİK')).endsWith(' · Diğer'));
  const custom=preview.getByLabel(/YEMEN KAHVESİ SENTETİK · Öneriyi seç: Ulaşım/);
  assert.equal(await custom.isChecked(),false);
  await custom.check();
  assert.ok((await visibleCategory('YEMEN KAHVESİ SENTETİK')).endsWith(' · Ulaşım'));
  await preview.getByLabel(/SENTETİK ECZANESİ · Öneriyi seç: Diğer/).check();
  await save();
  const december=(await readWallet()).transactions.filter(row=>row.period==='2026-12');
  assert.deepEqual(december.map(({category,amount})=>[category,amount]),[
    ['Diğer',1000],['Ulaşım',2000],['Diğer',300],['Dışarıda yeme',700],
  ]);
  assert.equal(december[0].categoryConfirmed,true);
  assert.equal(november[2].categoryConfirmed,true);

  // Replaying an unchanged statement does not replace its existing categories, keys or rows.
  const beforeReplay=await readWallet();
  await openPdf(yapi);
  await save();
  assert.deepEqual(await readWallet(),beforeReplay);
  console.log('PDF category previews and saved QNB/Yapı Kredi records passed');
  await checkLegacyCategories(page,readWallet,openPdf,save);
  await page.setViewportSize({width:390,height:844});
  await checkQnbDebtAndLearning(page,initialWallet);
};
