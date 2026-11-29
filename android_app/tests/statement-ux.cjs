const openRoute=require('./journey-navigation.cjs');
const checkPdfCategories=require('./pdf-category-journey.cjs');
const checkQnbImportReview=require('./qnb-import-review-journey.cjs');
const {selectSummaryMonth}=openRoute;
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const assets = path.resolve(__dirname,'../app/src/main/assets');
const output = path.resolve(__dirname,'../test-output/statement-ux');
const fixture = require('./fixtures/android-0.2.0.json');
const statement = [
  'QNB', 'Hesap Kesim Tarihi: 05/11/2026', 'Son Odeme Tarihi: 20/11/2026',
  'Onceki Donem Hesap Ozeti Borcu: 100.00', 'Donem Borcu: 1000.00',
  '01/11/2026 SENTETIK MARKET 1200.00', '02/11/2026 SENTETIK KAHVE 300.00',
  '03/11/2026 ODEME 500.00', '04/11/2026 SENTETIK MARKET IADE -100.00',
].join('\n');

function makeWallet() {
  const wallet = structuredClone(fixture);
  wallet.accounts[0].name = 'Günlük kredi kartı';
  wallet.merchantCategoryRules=[{id:'synthetic-category-rule',merchant:'SENTETIK MARKET',category:'Diğer'}];
  wallet.accounts.push({id:'cash',type:'cash',name:'Nakit',opening:0});
  const row = {account:'synthetic-bank',date:'2026-10-02',period:'2026-10',source:'manual',category:'Market / Gıda'};
  wallet.transactions.push(
    {...row,id:'market',kind:'expense',desc:'Sentetik market',amount:30000},
    {...row,id:'refund',kind:'refund',desc:'Sentetik iade',amount:5000},
    {...row,id:'salary',kind:'income',desc:'Sentetik gelir',category:'Maaş',amount:100000},
    {...row,id:'transfer',kind:'transfer',target:'cash',desc:'Sentetik transfer',amount:20000},
    {...row,id:'candidate',kind:'expense',desc:'İnceleme bekleyen kayıt',amount:30000,
      matchStatus:'pending',matchCandidates:['market']},
  );
  return wallet;
}

async function capture(page,locator,name){
  const overlays=page.locator('#toast, body > nav');
  const previous=await overlays.evaluateAll(elements=>elements.map(el=>{
    const visibility=el.style.visibility;
    el.style.visibility='hidden';
    return visibility;
  }));
  try{
    await locator.screenshot({path:path.join(output,name)});
  } finally{
    await overlays.evaluateAll((elements,previous)=>elements.forEach((el,i)=>el.style.visibility=previous[i]),previous);
  }
}

async function scaleText(locator,scale){
  await locator.evaluate((root,factor)=>{
    const elements=[root,...root.querySelectorAll('*')];
    const sizes=elements.map(el=>parseFloat(getComputedStyle(el).fontSize));
    elements.forEach((el,i)=>el.style.fontSize=factor===1?'':(sizes[i]*factor)+'px');
  },scale);
}

async function checkLayout(page,selector){
  let count=0;
  for(const width of [320,360,390,412]){
    await page.setViewportSize({width,height:844});
    for(const scale of [1,1.5,2]){
      const issues=await page.locator(selector).evaluate((root,scale)=>{
        const elements=[root,...root.querySelectorAll('*')];
        const original=elements.map(e=>[e,e.style.fontSize,parseFloat(getComputedStyle(e).fontSize)]);
        for(const [e,,size] of original)e.style.fontSize=(size*scale)+'px';
        const failures=[];
        for(const el of root.querySelectorAll('button,select,summary,article,dt,dd,.money,.import-category-choice,.acknowledge')){
          const r=el.getBoundingClientRect();
          if(!r.width||!r.height)continue;
          if(r.left<0||r.right>innerWidth+1||el.scrollWidth>el.clientWidth+1)failures.push(el.textContent.trim().slice(0,75));
          if(el.matches('button,select,summary,.import-category-choice,.acknowledge')&&(r.height<(root.matches('.expense-breakdown')?44:48)||r.width<44))failures.push('touch target '+el.textContent.trim());
        }
        for(const group of root.querySelectorAll('.preview-card-controls,.preview-actions,.statement-totals,.expense-category-values')){
          const children=[...group.children].map(e=>e.getBoundingClientRect());
          for(const [i,a] of children.entries())for(const b of children.slice(i+1)){
            if(a.left<b.right-1&&a.right>b.left+1&&a.top<b.bottom-1&&a.bottom>b.top+1)failures.push(group.className);
          }
        }
        for(const [e,size] of original)e.style.fontSize=size;
        return failures;
      },scale);
      assert.deepEqual(issues,[],selector+' '+width+'px '+scale);
      count++;
    }
  }
  return count;
}

async function run() {
  fs.mkdirSync(output,{recursive:true});
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||undefined});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},locale:'tr-TR'});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://wallet.test/**',route=>{
      const pathname=new URL(route.request().url()).pathname;
      const filename=path.join(assets,pathname==='/'?'index.html':pathname);
      if(!filename.startsWith(assets+path.sep)||!fs.existsSync(filename))return route.abort();
      const mime={'.mjs':'text/javascript','.css':'text/css','.html':'text/html'};
      return route.fulfill({body:fs.readFileSync(filename),contentType:mime[path.extname(filename)]});
    });
    await page.addInitScript(wallet=>{
      if(!localStorage.getItem('ekstre-android-v1'))localStorage.setItem('ekstre-android-v1',JSON.stringify(wallet));
    },makeWallet());
    await page.goto('https://wallet.test/');
    if(process.argv.includes('--qnb-import-review')){
      await checkQnbImportReview(page,makeWallet());
      assert.deepEqual(errors,[]);
      return;
    }
    if(process.argv.includes('--pdf-categories')){
      await checkPdfCategories(page,makeWallet());
      assert.deepEqual(errors,[]);
      return;
    }
    await selectSummaryMonth(page,'2026-10');

    const chart=page.getByRole('region',{name:'Kategori bazlı gider dağılımı'});
    await chart.waitFor();
    const rows=chart.getByRole('button');
    assert.equal(await rows.count(),2);
    assert.match(await rows.nth(0).innerText(),/Market \/ Gıda[\s\S]*300,00[\s\S]*%75/);
    assert.match(await rows.nth(1).innerText(),/Sentetik özel kategori[\s\S]*100,00[\s\S]*%25/);
    assert.match(await page.locator('[data-stat=netExpense]').innerText(),/350,00/);
    let checks=await checkLayout(page,'.expense-breakdown');
    await page.setViewportSize({width:390,height:844});
    await capture(page,chart,'01-ozet-gider-grafigi.png');
    await rows.first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading',{name:'İşlemler'}).waitFor();
    assert.deepEqual(await page.locator('button[data-edit]').evaluateAll(list=>list.map(e=>e.dataset.edit)),['market']);
    await page.evaluate(()=>window.handleBack());
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.expenseCategory),'Market / Gıda');
    await selectSummaryMonth(page,'2026-08');
    await chart.getByText('Seçili ayda gider kaydı yok.').waitFor();

    await page.evaluate(text=>window.onPdfText(text),statement);
    const preview=page.getByRole('region',{name:'Aktarım önizlemesi'});
    await preview.waitFor();
    await preview.getByText('PDF ekstresi', {exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'statement-preview-title');
    const incoming = preview.getByRole('region', {name:'Okunan hareketler'});
    for (const group of ['Harcamalar', 'Ödemeler', 'İadeler ve indirimler']) {
      await incoming.getByRole('heading', {name:new RegExp('^'+group)}).waitFor();
    }
    const cardPicker=preview.getByRole('combobox',{name:'Hedef kredi kartı'});
    await cardPicker.focus();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'import-account');
    checks+=await checkLayout(page,'.statement-preview');
    await page.setViewportSize({width:390,height:844});
    await capture(page,preview,'02-ekstre-onizleme.png');
    await preview.getByText('Toplamlar doğrulandı').click();
    await preview.getByText('Son ödeme tarihi').waitFor();
    await preview.getByText('Toplamlar doğrulandı').click();
    await page.setViewportSize({width:320,height:844});
    const controls=preview.locator('.preview-card-controls');
    await scaleText(preview,2);
    const chosenName=controls.locator('#import-account-display');
    assert.equal(await chosenName.innerText(),'Günlük kredi kartı');
    assert.ok(await chosenName.evaluate(el=>el.clientHeight>parseFloat(getComputedStyle(el).lineHeight)));
    await capture(page,controls,'04-320px-buyuk-yazi.png');
    await capture(page,preview,'05-pdf-320px-200.png');
    await scaleText(preview,1);
    await page.setViewportSize({width:390,height:844});
    await preview.getByRole('button',{name:'+ Kart ekle'}).click();
    assert.equal(await page.locator('#f-type').inputValue(),'card');
    await page.locator('#f-name').fill('Yedek kredi kartı');
    await page.locator('#submit').click();
    assert.equal(await page.locator('#import-account option:checked').innerText(),'Yedek kredi kartı');
    const newCard=await cardPicker.inputValue();
    await cardPicker.selectOption('synthetic-card');
    assert.equal(await page.locator('#import-account-display').innerText(),'Günlük kredi kartı');
    await cardPicker.selectOption(newCard);
    await page.getByRole('region',{name:'Aktarılan ekstreler'}).getByRole('button',{name:/Detayı aç/}).click();
    await page.evaluate(()=>window.handleBack());
    assert.equal(await page.locator('#import-account option:checked').innerText(),'Yedek kredi kartı');
    const beforeRejectedSave=await page.evaluate(()=>{
      const original=Storage.prototype.setItem;
      window.restoreStatementStorage=()=>{Storage.prototype.setItem=original;};
      Storage.prototype.setItem=function(key,...args){
        if(key==='ekstre-android-v1')throw Error('Sentetik kayıt hatası');
        return original.call(this,key,...args);
      };
      return localStorage.getItem('ekstre-android-v1');
    });
    const confirmImport=preview.getByRole('button',{name:'Onayla ve kaydet'});
    await confirmImport.click();
    await preview.getByText('Sentetik kayıt hatası',{exact:true}).waitFor();
    assert.equal(await page.locator('#status-announcement').textContent(),'PDF okundu. Kartı seçip önizlemeyi onayla.');
    assert.equal(await page.evaluate(()=>localStorage.getItem('ekstre-android-v1')),beforeRejectedSave);
    assert.equal(await cardPicker.inputValue(),newCard);
    await page.evaluate(()=>window.restoreStatementStorage());
    await confirmImport.click();
    assert.equal(await page.locator('#status-announcement').textContent(),'Ekstre kaydedildi.');

    const history=page.getByRole('region',{name:'Aktarılan ekstreler'});
    const saved=history.getByRole('article').filter({hasText:'2026-11'});
    await saved.waitFor();
    assert.match(await saved.innerText(),/QNB[\s\S]*2026-11[\s\S]*Yedek kredi kartı/);
    for(const item of ['4 hareket','Doğrulandı','1.500,00','500,00','100,00','1.000,00','Aktarım']){
      assert.ok((await saved.innerText()).includes(item),item);
    }
    const legacy=history.getByRole('article').filter({hasText:'2026-10'});
    assert.match(await legacy.innerText(),/Eski aktarım — doğrulama bilgisi yok/);
    await legacy.getByRole('button',{name:'Detayı aç'}).click();
    await page.getByRole('heading',{name:'QNB · 2026-10'}).waitFor();
    await page.getByText('Eski aktarım — doğrulama bilgisi yok',{exact:true}).waitFor();
    await page.evaluate(()=>window.handleBack());
    assert.match(await legacy.innerText(),/20,00/);
    checks+=await checkLayout(page,'.statement-history');
    await page.setViewportSize({width:390,height:844});
    await capture(page,history,'03-aktarilan-ekstreler.png');

    await saved.getByRole('button',{name:'Detayı aç'}).click();
    await page.getByRole('heading',{name:'QNB · 2026-11'}).waitFor();
    assert.equal(await page.locator('button[data-edit]').count(),4);
    const source=page.locator('#statement-transactions .saved-statement-row').filter({has:page.getByRole('button',{name:/SENTETIK KAHVE/})});
    await source.getByText('Orijinal banka açıklaması',{exact:true}).click();
    await source.getByText('SENTETIK KAHVE',{exact:true}).last().waitFor();
    await capture(page,page.locator('.statement-surface'),'06-ekstre-detay.png');
    checks+=await checkLayout(page,'.statement-surface');
    await page.setViewportSize({width:320,height:844});
    const historicalDetail=page.locator('.statement-surface');
    await scaleText(historicalDetail,2);
    await capture(page,historicalDetail,'11-ekstre-detay-320px-200.png');
    await scaleText(historicalDetail,1);
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>window.handleBack());
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Detayı aç');
    await page.reload();
    await openRoute(page,'import');
    assert.match(await history.getByRole('article').filter({hasText:'2026-11'}).innerText(),/Doğrulandı/);

    await page.evaluate(text=>window.onPdfText(text),statement.replace('Borcu: 1000.00','Borcu: 1001.00'));
    await preview.getByText('Mutabakat farkı var',{exact:false}).first().waitFor();
    assert.equal(await preview.getByRole('button',{name:'Onayla ve kaydet'}).isDisabled(),true);
    assert.equal(await history.getByRole('article').count(),2);
    await preview.getByRole('button',{name:'Vazgeç'}).click();
    await saved.getByRole('button',{name:'Detayı aç'}).click();
    await page.getByRole('button',{name:/SENTETIK KAHVE/}).click();
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'İşlemi sil'}).click();
    await page.getByText('Kayıtlı hareketler aktarımdan sonra değişmiş.').waitFor();
    await page.evaluate(()=>window.handleBack());
    assert.match(await saved.innerText(),/İnceleme gerekiyor/);

    const unverified=statement.replace('Onceki Donem Hesap Ozeti Borcu: 100.00\n','');
    await page.evaluate(text=>window.onPdfText(text),unverified);
    const acknowledgement=preview.locator('#acknowledge-import');
    const suggestion=preview.locator('[data-category-suggestion]').first();
    await preview.getByText(/Bu tutarlar okunan satırlara aittir/).waitFor();
    assert.equal(await confirmImport.isDisabled(),true);
    await acknowledgement.check();
    await suggestion.check();
    await history.getByRole('article').filter({hasText:'2026-10'}).getByRole('button',{name:'Detayı aç'}).click();
    await page.evaluate(()=>window.handleBack());
    assert.equal(await acknowledgement.isChecked(),true);
    assert.equal(await suggestion.isChecked(),true);
    await page.locator('#settings').click();
    await page.locator('summary').and(page.getByText('Gider kategorileri',{exact:true})).click();
    await page.getByRole('button',{name:'Diğer kategorisini düzenle'}).click();
    await page.getByRole('button',{name:'Kategoriyi sil'}).click();
    await page.getByLabel('Başka kategoriye taşı').check();
    await page.getByLabel('Hedef gider kategorisi').selectOption('Ulaşım');
    await page.locator('#submit').click();
    await page.evaluate(()=>window.handleBack());
    const changedSuggestion=preview.getByLabel(/SENTETIK MARKET · Öneriyi seç: Ulaşım/i);
    await changedSuggestion.waitFor();
    assert.equal(await acknowledgement.isChecked(),true);
    assert.equal(await changedSuggestion.isChecked(),false);
    await page.evaluate(() => {
      const key='ekstre-android-v1';
      const wallet=JSON.parse(localStorage.getItem(key));
      const record=wallet.statements.find(s=>s.period==='2026-11');
      record.reconciliationStatus='mismatch';
      localStorage.setItem(key,JSON.stringify(wallet));
    });
    await page.reload();
    await openRoute(page,'import');
    await saved.getByRole('button',{name:'Detayı aç'}).click();
    await page.getByText('Belgedeki ekstre toplamları uyuşmuyor.',{exact:true}).waitFor();
    const snapshot=()=>page.evaluate(()=>['ekstre-android-v1','ekstre-android-v1-recovery'].map(key=>localStorage.getItem(key)));
    const beforePdfErrors=await snapshot();
    const save=preview.getByRole('button',{name:'Onayla ve kaydet'});
    await page.evaluate(text=>window.onPdfText(text),statement);
    assert.equal(await save.isEnabled(),true);
    await page.evaluate(()=>window.onPdfText('BİLİNMEYEN BANKA'));
    assert.equal(await save.count(),0,'A parser error must discard an older preview');
    assert.deepEqual(await snapshot(),beforePdfErrors);

    await page.evaluate(()=>{
      window.pdfRequests=[];
      window.Android={pickPdf:id=>window.pdfRequests.push(id)};
    });
    const choose=()=>page.getByRole('button',{name:'PDF seç',exact:true}).click();
    const token=()=>page.evaluate(()=>window.pdfRequests.at(-1));
    const complete=(text,id)=>page.evaluate(([text,id])=>window.onPdfText(text,id),[text,id]);
    const nativeError=(message,id)=>page.evaluate(([message,id])=>window.onPdfError(message,id),[message,id]);

    const dateFixture=fs.readFileSync(path.join(__dirname,'fixtures/pdf-parser-audit/qnb.synthetic.txt'),'utf8');
    const unsupportedDates=[
      dateFixture.replace('ParaPuan','2026-10-05 SENTETIK ALISVERIS 40.00\n2026-10-05 SENTETIK IADE -40.00\nParaPuan'),
      dateFixture.replace('SENTETIK MARKET 100.00','SENTETIK MARKET\n2026-10-05 SENTETIK BASKA ALISVERIS 100.00'),
    ];
    for(const text of unsupportedDates){
      await choose();
      await complete(text,await token());
      assert.match(await page.locator('#error-announcement').textContent(),/işlem tarihi biçimi/i);
      assert.equal(await preview.count(),0);
      assert.equal(await save.count(),0);
      assert.deepEqual(await snapshot(),beforePdfErrors);
    }

    await choose();
    const first=await token();
    assert.equal(typeof first,'string');
    assert.equal(await save.count(),0);
    await complete(statement,first);
    assert.equal(await save.isEnabled(),true);
    await choose();
    const canceled=await token();
    assert.equal(await save.count(),0,'Choosing a file immediately discards the older preview');
    await nativeError('PDF seçimi iptal edildi.',canceled);
    const retryPdf=page.getByRole('button',{name:'PDF’yi yeniden seç'});
    assert.equal(await retryPdf.evaluate(button=>document.activeElement===button),true);
    await retryPdf.click();
    assert.notEqual(await token(),canceled);
    await complete(statement,canceled);
    assert.equal(await save.count(),0);
    await choose();
    await nativeError('PDF okunamadı.',await token());
    assert.equal(await save.count(),0);
    await page.evaluate(()=>{window.Android.pickPdf=()=>{throw Error('Dosya seçici açılamadı.');};});
    await choose();
    assert.equal(await save.count(),0);
    await page.evaluate(()=>{window.Android.pickPdf=id=>window.pdfRequests.push(id);});

    await choose();
    const earlier=await token();
    await choose();
    const later=await token();
    assert.notEqual(earlier,later);
    await complete(statement,later);
    await nativeError('Eski okuma hatası.',earlier);
    await complete('BİLİNMEYEN BANKA',earlier);
    assert.equal(await save.isEnabled(),true,'Late results must preserve the newer preview');

    // A pending HMAC lookup completes after a newer picker request or fails entirely.
    const privateStatement=statement.replace('SENTETIK MARKET','SENTETIK MARKET 4111 1111 1111 1111');
    await page.evaluate(()=>{
      window.auditOpen=IDBFactory.prototype.open;
      IDBFactory.prototype.open=function(){return (window.auditKeyRequest={});};
    });
    await choose();
    const slow=await token();
    await page.evaluate(([text,id])=>{window.auditSlow=window.onPdfText(text,id);},[privateStatement,slow]);
    await page.waitForFunction(()=>!!window.auditKeyRequest);
    await choose();
    const current=await token();
    await complete(statement,current);
    await page.evaluate(async()=>{
      window.auditKeyRequest.onerror();
      await window.auditSlow;
    });
    assert.equal(await save.isEnabled(),true);
    await choose();
    const keyFailure=await token();
    await page.evaluate(([text,id])=>{window.auditSlow=window.onPdfText(text,id);},[privateStatement,keyFailure]);
    await page.evaluate(async()=>{
      window.auditKeyRequest.onerror();
      await window.auditSlow;
      IDBFactory.prototype.open=window.auditOpen;
    });
    assert.equal(await save.count(),0,'A key failure must leave no savable preview');
    assert.deepEqual(await snapshot(),beforePdfErrors);
    await page.evaluate(()=>{delete window.Android;});
    const originalPdf='QNB\nHesap Kesim Tarihi: 05/12/2026\nOnceki Donem Borcu: 0.00\nDonem Borcu: 50.00\n01/12/2026 SENTETIK KART 4111 1111 1111 1111 50.00';
    await page.evaluate(text=>window.onPdfText(text),originalPdf);
    await save.click();
    const imported=await snapshot();
    const row=JSON.parse(imported[0]).transactions.find(row=>row.period==='2026-12');
    await history.getByRole('article').filter({hasText:'2026-12'}).getByRole('button',{name:'Detayı aç'}).click();
    await page.locator('button[data-edit="'+row.id+'"]').click();
    await page.locator('[name=desc]').fill('Sentetik özel açıklama');
    await page.locator('[name=category]').selectOption('Ulaşım');
    await page.locator('[name=note]').fill('Sentetik not');
    await page.locator('#submit').click();
    const beforeReplay=await snapshot();
    await page.evaluate(text=>window.onPdfText(text),originalPdf.replaceAll('50.00','75.00').replace('4111 1111 1111 1111','**** 1111'));
    await save.click();
    assert.match(await page.locator('#error-announcement').textContent(),/tekrar aktarımı inceleme/);
    assert.deepEqual(await snapshot(),beforeReplay,'The rejected import must not write to either wallet snapshot');

    const usdOnly=['QNB','Hesap Kesim Tarihi: 05/01/2027','Onceki Donem Borcu: 0.00 USD',
      'Donem Borcu: 100.00 USD','01/01/2027 SENTETIK DOVIZ MARKET 100.00 USD'].join('\n');
    const ambiguous=usdOnly.replace('100.00 USD','100.00 USD 3500.00');
    await page.evaluate(()=>{window.Android={pickPdf:id=>window.pdfRequests.push(id)};});
    const beforeCurrencyTests=await snapshot();
    const yapi=fs.readFileSync(path.join(__dirname,'fixtures/pdf-parser-audit/yapi-kredi.synthetic.txt'),'utf8')
      .replace('100,00 0,00','100,00 TL 0,00');
    const yapiWithFooter=line=>yapi.replace('Worldpuan Detayları',line+'\nWorldpuan Detayları');
    const yapiForeignColumns=yapiWithFooter('İşlem Tarihi Açıklama Tutar (USD) Tutar (TL)');
    for(const text of [usdOnly,ambiguous,yapi.replace('100,00 TL','100,00 USD'),yapiForeignColumns]){
      await choose();
      await complete(text,await token());
      assert.match(await page.locator('#error-announcement').textContent(),/para birimi/i);
      assert.equal(await preview.count(),0);
      assert.equal(await save.count(),0);
      assert.deepEqual(await snapshot(),beforeCurrencyTests);
    }

    const equivalent=usdOnly.replace('0.00 USD','0.00 TL')
      .replaceAll('100.00 USD','100.00 USD / TL karsiligi: 3500.00')+' 01/03';
    await choose();
    await complete(equivalent,await token());
    await preview.getByText('Toplamlar doğrulandı',{exact:true}).waitFor();
    await page.evaluate(()=>{delete window.Android;});
    await cardPicker.selectOption('synthetic-card');
    await save.click();
    const afterCurrencyTests=JSON.parse((await snapshot())[0]);
    assert.deepEqual(afterCurrencyTests.transactions.filter(t=>t.period==='2027-01').map(t=>t.amount),[350000]);
    const converted=afterCurrencyTests.statements.find(s=>s.period==='2027-01');
    assert.equal(converted.debt,350000);
    assert.equal(converted.reconciliationStatus,'verified');
    const originalMovement=afterCurrencyTests.transactions.find(t=>t.period==='2027-01');
    assert.equal(originalMovement.installment,'01/03');
    assert.equal(originalMovement.sourceDesc,'SENTETIK DOVIZ MARKET');
    const reversed=equivalent.replace(
      'SENTETIK DOVIZ MARKET 100.00 USD / TL karsiligi: 3500.00',
      'SENTETIK DOVIZ MARKET TL 3500.00 / USD 100.00');
    const plain=equivalent.replaceAll('100.00 USD / TL karsiligi: 3500.00','3500.00');
    for(const text of [reversed,plain]){
      await page.evaluate(text=>window.onPdfText(text),text);
      await preview.getByText('Toplamlar doğrulandı',{exact:true}).waitFor();
      await cardPicker.selectOption('synthetic-card');
      await save.click();
      const movements=JSON.parse((await snapshot())[0]).transactions.filter(t=>t.period==='2027-01');
      assert.deepEqual(movements,[originalMovement]);
      assert.equal(await preview.count(),0);
    }
    await page.evaluate(()=>{window.Android={pickPdf:id=>window.pdfRequests.push(id)};});
    await choose();
    const yapiCommentary=yapiWithFooter('Ekstre açıklaması: USD ve döviz işlemleri hakkında genel bilgi.');
    await complete(yapiCommentary,await token());
    assert.equal(await preview.count(),1,await page.locator('#error-announcement').textContent());
    await preview.getByText('Toplamlar doğrulandı',{exact:true}).waitFor();
    await page.evaluate(()=>{delete window.Android;});
    await cardPicker.selectOption(newCard);
    await save.click();
    assert.equal(await preview.count(),0,await page.locator('#error-announcement').textContent());
    const yapiWallet=JSON.parse((await snapshot())[0]);
    const yapiStatement=yapiWallet.statements.find(s=>s.account===newCard&&s.bank==='Yapı Kredi'&&s.period==='2026-10');
    assert.ok(yapiStatement);
    assert.deepEqual(yapiWallet.transactions.filter(t=>t.statement===yapiStatement.id).map(t=>t.amount),
      [10000,8500,1000,2000]);
    assert.equal(yapiStatement.debt,25500);
    assert.equal(yapiStatement.reconciliationStatus,'verified');

    const csvInput=page.locator('#csv-file');
    const beforeCsv=await snapshot();
    const csvFile=content=>({name:'sentetik-ekstre.csv',mimeType:'text/csv',buffer:Buffer.from(content)});
    await csvInput.setInputFiles(csvFile('uyumsuz CSV'));
    const retryCsv=page.getByRole('button',{name:'CSV’yi yeniden seç'});
    await retryCsv.waitFor();
    assert.equal(await retryCsv.evaluate(button=>document.activeElement===button),true);
    const nextCsv=page.waitForEvent('filechooser');
    await retryCsv.click();
    await (await nextCsv).setFiles(csvFile([
      'bank,kart,period,date,desc,amount_cents,category,tur,transaction_id',
      'QNB,Sentetik kaynak A,2027-03,2027-03-02,SENTETIK CSV HARCAMA,32000,Diğer,harcama,csv-a-1',
      'QNB,Sentetik kaynak A,2027-03,2027-03-03,SENTETIK CSV IADE,-12000,Diğer,indirim,csv-a-2',
      'Yapı Kredi,Sentetik kaynak B,2027-04,2027-04-02,SENTETIK CSV ODEME,4000,Diğer,odeme,csv-b-1',
    ].join('\n')));
    const csv=page.getByRole('dialog',{name:'CSV aktarımı'});
    await csv.waitFor();
    const csvGroups=csv.locator('.csv-source-card');
    const csvGroup=csvGroups.first();
    assert.match(await csvGroup.innerText(),/2027-03[\s\S]*QNB · Sentetik kaynak A[\s\S]*Brüt harcama[\s\S]*320,00[\s\S]*İade \/ indirim[\s\S]*120,00/);
    await csvGroup.getByText('Okunan hareketler · 2',{exact:true}).click();
    await csvGroup.getByText('SENTETIK CSV IADE',{exact:true}).waitFor();
    const csvSecond=csv.getByRole('combobox',{name:'Yapı Kredi · Sentetik kaynak B'});
    await csvSecond.selectOption(newCard);
    assert.equal(await csvGroups.nth(1).locator('.preview-select-value > span').first().textContent(),'Yedek kredi kartı');
    checks+=await checkLayout(page,'.csv-import-preview');
    await page.setViewportSize({width:390,height:844});
    await capture(page,csv,'07-csv-onizleme.png');
    await page.setViewportSize({width:320,height:844});
    await scaleText(csv,2);
    await csvGroup.locator('.preview-select').scrollIntoViewIfNeeded();
    await capture(page,csv,'08-csv-320px-200.png');
    await scaleText(csv,1);
    await page.setViewportSize({width:390,height:844});
    await csv.getByRole('button',{name:'Vazgeç'}).click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'statement-csv');
    assert.deepEqual(await snapshot(),beforeCsv);

    await page.getByRole('button',{name:'İnceleme kutusu'}).click();
    const review=page.locator('.review-center');
    await review.getByRole('heading',{name:'İnceleme Merkezi'}).waitFor();
    checks+=await checkLayout(page,'.review-center');
    await page.setViewportSize({width:390,height:844});
    await capture(page,review,'09-inceleme.png');
    await page.setViewportSize({width:320,height:844});
    await scaleText(review,2);
    await capture(page,review,'10-inceleme-320px-200.png');
    await scaleText(review,1);
    await page.evaluate(()=>window.handleBack());
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.page),'review');
    await checkPdfCategories(page,makeWallet());
    await checkQnbImportReview(page,makeWallet());
    assert.deepEqual(errors,[]);
    console.log('Statement and expense chart journeys passed; '+checks+' responsive checks');
  } finally {
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
