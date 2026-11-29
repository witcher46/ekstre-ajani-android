const assert=require('node:assert/strict');
const openRoute=require('./journey-navigation.cjs');

const qnb=[
  'QNB SENTETIK',
  'Hesap Kesim Tarihi : 05/11/2026',
  'D\x06nem Borcu : 1,220.00 TL',
  'Asgari \x07deme Tutarı : 400.00 TL',
  'Musteri Numarasi Kart Numaraniz 0 Son \x07deme Tarihi 18 Kasım 2026, Ekstre',
  'İşlem Tarihi Açıklama Tutar Taksit ParaPuan',
  '\x07nceki D\x06nem Bakiyeniz 1,200.00 2,500',
  '01/11/2026 SENTETIK DIZI 02 1234 2345 3456 50.00',
  '04/11/2026 \x08deme - Te\x01ekk\x00r Ederiz - -30.00',
  'Hesap \x07zetiniz',
  'Sarmalanmış sentetik özet',
  'D\x06nem Borcu',
  '5.00 10.00 15.00 20.00 50.00 100.00 1,220.00',
  'Bir sonraki hesap kesim tarihiniz 05/12/2026 bir sonraki son \x02deme tarihiniz 18/12/2026',
].join('\n');

module.exports=async function checkQnbImportReview(page,initialWallet){
  const key='ekstre-android-v1',target='qnb-synthetic-card';
  await page.evaluate(({wallet,key,target})=>{
    wallet.transactions=[];
    wallet.statements=[];
    wallet.accounts.push({id:target,type:'card',name:'İkinci sentetik kart',opening:0});
    localStorage.setItem(key,JSON.stringify(wallet));
  },{wallet:initialWallet,key,target});
  await page.reload();
  await openRoute(page,'import');
  const read=()=>page.evaluate(key=>localStorage.getItem(key),key);
  const preview=page.getByRole('region',{name:'Aktarım önizlemesi'});
  const card=preview.getByRole('combobox',{name:'Hedef kredi kartı'});
  const save=preview.getByRole('button',{name:'Onayla ve kaydet'});
  const openPdf=async text=>{
    await page.evaluate(()=>{window.Android={pickPdf:id=>{window.qnbSyntheticRequest=id;}};});
    await page.locator('#statement-pdf').click();
    await page.evaluate(async text=>{
      await window.onPdfText(text,window.qnbSyntheticRequest);
      delete window.Android;
    },text);
    await preview.waitFor();
    await card.selectOption(target);
  };

  await openPdf(qnb);
  assert.match(await preview.locator('#statement-import-target').innerText(),/İkinci sentetik kart.*yeni ekstre/is);
  assert.equal(await preview.getByText('Toplamlar doğrulandı',{exact:true}).count(),1);
  await save.click();
  const initial=JSON.parse(await read());
  const statement=initial.statements[0];
  assert.equal(statement.account,target);
  assert.equal(statement.debt,122000);
  assert.equal(statement.due,'2026-11-18');
  assert.deepEqual(initial.transactions.map(row=>row.kind),['expense','cardPayment']);

  await page.getByRole('button',{name:/Detayı aç · QNB · 2026-11/}).click();
  await page.getByRole('button',{name:/SENTETIK DIZI/}).click();
  const edit=page.getByRole('dialog',{name:'İşlem ayrıntısı'});
  await edit.getByLabel('Kategori',{exact:true}).selectOption('Giyim');
  await edit.getByRole('button',{name:'Kaydet',exact:true}).click();
  await page.evaluate(()=>window.handleBack());
  const edited=JSON.parse(await read());
  await openPdf(qnb);
  assert.match(await preview.locator('#statement-import-target').innerText(),/İkinci sentetik kart.*kayıtlı/is);
  await save.click();
  const replayed=await read();
  const ordered=wallet=>({...wallet,transactions:[...wallet.transactions].sort((a,b)=>a.id.localeCompare(b.id))});
  assert.deepEqual(ordered(JSON.parse(replayed)),ordered(edited),'same-target replay preserves the prior edited snapshot');

  await openPdf(qnb.replace('1,220.00 TL','1,221.00 TL'));
  assert.equal(await save.isDisabled(),true);
  assert.equal(await preview.locator('#acknowledge-import').count(),0);
  assert.match(await preview.getByRole('region',{name:'Ekstre mutabakatı'}).innerText(),/önceki dönem borcu.*brüt harcama.*kart ödemesi.*iade/is);
  assert.equal(await read(),replayed);
  await preview.getByRole('button',{name:'Vazgeç'}).click();

  await openPdf(qnb.replace(/^D\x06nem Borcu : .*\n/m,''));
  const reconciliation=preview.getByRole('region',{name:'Ekstre mutabakatı'});
  assert.equal(await reconciliation.locator('details').evaluate(node=>node.open),true);
  assert.match(await reconciliation.innerText(),/Okunamayan alanlar: Dönem borcu/);
  assert.equal(await save.isDisabled(),true);
  await preview.getByRole('button',{name:'Vazgeç'}).click();
  assert.equal(await read(),replayed);

  await page.evaluate(key=>{
    const wallet=JSON.parse(localStorage.getItem(key));
    const payment=wallet.transactions.find(row=>row.kind==='cardPayment');
    payment.kind='refund';
    payment.category='Diğer';
    localStorage.setItem(key,JSON.stringify(wallet));
  },key);
  await page.reload();
  await openRoute(page,'import');
  const previousVersion=await read();
  await openPdf(qnb);
  assert.match(await preview.locator('#statement-import-target').innerText(),/iade olarak okunmuş 1 hareket.*kart ödemesine/);
  assert.equal(await read(),previousVersion);
  await save.click();
  const repaired=JSON.parse(await read());
  const oldPayment=JSON.parse(previousVersion).transactions.find(row=>row.kind==='refund');
  const newPayment=repaired.transactions.find(row=>row.id===oldPayment.id);
  assert.equal(newPayment.kind,'cardPayment');
  assert.equal(newPayment.category,oldPayment.category);
  assert.equal(newPayment.importKey,oldPayment.importKey);
  assert.equal(repaired.transactions.length,2);

  await page.evaluate(key=>{
    const wallet=JSON.parse(localStorage.getItem(key));
    const payment=wallet.transactions.find(row=>row.kind==='cardPayment');
    payment.kind='refund';
    payment.reviewed=true;
    localStorage.setItem(key,JSON.stringify(wallet));
  },key);
  await page.reload();
  await openRoute(page,'import');
  const reviewed=await read();
  await page.setViewportSize({width:320,height:720});
  await page.locator('html').evaluate(html=>{html.style.fontSize='200%';});
  await openPdf(qnb);
  const compare=preview.getByRole('button',{name:'Kayıtlı ekstreyi aç'});
  assert.equal(await compare.evaluate(button=>{
    const r=button.getBoundingClientRect();
    return r.height>=48&&r.left>=0&&r.right<=document.documentElement.clientWidth+1;
  }),true);
  await save.click();
  const error=preview.locator('#statement-save-error');
  assert.match(await error.innerText(),/türü.*İşlem tarihi: 2026-11-04/);
  assert.equal(await error.evaluate(node=>document.activeElement===node),true);
  assert.equal(await read(),reviewed);
  await preview.getByRole('button',{name:'Kayıtlı ekstreyi aç'}).click();
  await page.getByRole('heading',{name:'QNB · 2026-11',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.handleBack()),true);
  assert.equal(await card.inputValue(),target);
  assert.match(await error.innerText(),/türü/);
  assert.equal(await preview.getByRole('button',{name:'İnceleme Merkezi'}).count(),0);
  assert.equal(await read(),reviewed);
  await card.selectOption('synthetic-card');
  assert.equal(await error.isHidden(),true);
  assert.match(await preview.locator('#statement-import-target').innerText(),/başka bir kartta kayıtlı/);
  assert.equal(await read(),reviewed);
  console.log('QNB picker: first import, same-card replay, barrier reasons, and preserved edited wallet passed');
};
