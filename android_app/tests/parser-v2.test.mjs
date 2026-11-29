import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseStatement} from '../app/src/main/assets/parser.mjs';

// Every bank row and amount in this file is synthetic.
const qnb=(body,headers='')=>`QNB\nHesap Kesim Tarihi: 05/10/2026\n${headers}\n${body}`;

test('QNB exact broken discount marker is a refund and retains its legacy identity',()=>{
 const p=parseStatement(qnb('01/10/2026 SENTETİK MAĞAZA PEN 4.ndirim 75.25'));
 assert.equal(p.rows[0].kind,'refund');
 assert.equal(p.rows[0].amount,7525);
 assert.equal(p.rows[0].sourceDesc,'SENTETİK MAĞAZA PEN 4.ndirim');
 assert.equal(p.rows[0].desc,'SENTETİK MAĞAZA PEŞİN İndirim');
 assert.equal(p.rows[0].importKey,'["QNB","2026-10","2026-10-01","SENTETIK MAGAZA PEN 4.ndirim",7525,""]|1');
});

test('CID payment and peşin markers are cleaned only for display',()=>{
 const p=parseStatement(qnb('01/10/2026 (cid:7)deme - Tesekkr Ederiz +90.00\n02/10/2026 SENTETİK MAĞAZA PE(cid:1)(cid:2)N 12.50 2/6'));
 assert.equal(p.rows[0].kind,'cardPayment');
 assert.equal(p.rows[0].desc,'Ödeme - Teşekkür Ederiz');
 assert.equal(p.rows[0].sourceDesc,'(cid:7)deme - Tesekkr Ederiz');
 assert.equal(p.rows[1].desc,'SENTETİK MAĞAZA PEŞİN');
 assert.equal(p.rows[1].sourceDesc,'SENTETİK MAĞAZA PE(cid:1)(cid:2)N');
 assert.equal(p.rows[1].installment,'2/6');
});

test('known missing Turkish glyphs in payment labels remain payments',()=>{
 const p=parseStatement(qnb('01/10/2026 deme - Tesekkr Ederiz 30.00'));
 assert.equal(p.rows[0].kind,'cardPayment');
 assert.equal(p.rows[0].desc,'Ödeme - Teşekkür Ederiz');
 assert.equal(p.rows[0].sourceDesc,'deme - Tesekkr Ederiz');
});

test('whole refund labels and signed credits reduce debt without guessing merchant substrings',()=>{
 const p=parseStatement(qnb('01/10/2026 SENTETİK MAĞAZA İADE 10.00\n01/10/2026 SENTETİK İPTAL 11.00\n01/10/2026 SENTETİK İNDİRİM 12.00\n01/10/2026 SENTETİK MAĞAZA -13.00\n01/10/2026 SENTETİK MAĞAZA +14.00\n01/10/2026 SENTETİK İNDİRİMCİ 15.00\n01/10/2026 SENTETİK IADEKIRTASIYE 16.00\n01/10/2026 TESEKKUR KAFE 17.00\n01/10/2026 SENTETİK PEN 18.00'));
 assert.deepEqual(p.rows.map(r=>r.kind),['refund','refund','refund','refund','refund','expense','expense','expense','expense']);
 assert.equal(p.rows.at(-1).desc,'SENTETİK PEN');
});

test('QNB reconciliation separates expenses, payments and refunds in cents',()=>{
 const p=parseStatement(qnb('01/10/2026 SENTETİK MARKET 80.00\n02/10/2026 ÖDEME INTERNET +30.00\n03/10/2026 SENTETİK MAĞAZA İADE 5.00','Önceki Dönem Borcu (TL): 100.00\nBu Dönem Borcu TL: 145.00\nSon Ödeme Tarihi: 15/10/2026'));
 assert.deepEqual(p.reconciliation,{status:'verified',previousDebt:10000,statementDebt:14500,expectedDebt:14500,difference:0,missing:[],totals:{expenses:8000,payments:3000,refunds:500},reasons:[]});
 assert.equal(p.debt,14500);
 assert.equal(p.due,'2026-10-15');
 assert.equal(p.warning,'');
});

test('Yapı Kredi numeric row dates and explicit statement header variants reconcile',()=>{
 const p=parseStatement('YAPI VE KREDİ\nHesap Özeti Tarihi : 05.10.2026\nSon Ödeme Tarihi : 15.10.2026\nÖnceki Hesap Özeti Borcu (TL): 0,00\nHesap Özeti Borcu (TL): 42,50\n01.10.2026 SENTETİK MAĞAZA 2/6 42,50 10');
 assert.equal(p.bank,'Yapı Kredi');
 assert.equal(p.cut,'2026-10-05');
 assert.equal(p.due,'2026-10-15');
 assert.equal(p.rows[0].installment,'2/6');
 assert.equal(p.rows[0].desc,'SENTETİK MAĞAZA');
 assert.equal(p.rows[0].sourceDesc,'SENTETİK MAĞAZA 2/6');
 assert.equal(p.reconciliation.status,'verified');
 assert.equal(p.reconciliation.expectedDebt,4250);
});

test('missing debt headers identify precisely why reconciliation is unverified',()=>{
 for(const [headers,missing,reason] of [
  ['Dönem Borcu: 20.00',['previousDebt'],/Önceki.*bulunamadı/],
  ['Önceki Dönem Hesap Özeti Borcu: 0.00',['statementDebt'],/Dönem borcu.*bulunamadı/],
  ['Önceki Dönem Hesap Özeti Borcu: okunamıyor\nDönem Borcu: 20.00',['previousDebt'],/Önceki.*okunamadı/],
  ['', ['previousDebt','statementDebt'],/Önceki/]
 ]){
  const p=parseStatement(qnb('01/10/2026 SENTETİK MARKET 20.00',headers));
  assert.equal(p.reconciliation.status,'unverified');
  assert.deepEqual(p.reconciliation.missing,missing);
  assert.equal(p.reconciliation.difference,null);
  assert.ok(p.reconciliation.reasons.some(s=>reason.test(s)));
  assert.match(p.warning,/doğrulanamadı/);
 }
});

test('a missing due date is explained without invalidating a verified debt calculation',()=>{
 const p=parseStatement(qnb('01/10/2026 SENTETİK MARKET 20.00','Önceki Dönem Hesap Özeti Borcu: 0.00\nDönem Borcu: 20.00'));
 assert.equal(p.reconciliation.status,'verified');
 assert.deepEqual(p.reconciliation.missing,[]);
 assert.equal(p.due,null);
 assert.ok(p.reconciliation.reasons.some(s=>/Son ödeme tarihi.*bulunamadı/.test(s)));
});

test('a zero previous balance is known and a contradictory total is a mismatch preview',()=>{
 const p=parseStatement(qnb('01/10/2026 SENTETİK MARKET 20.00','Önceki Dönem Hesap Özeti Borcu: 0.00\nDönem Borcu: 21.00'));
 assert.equal(p.reconciliation.status,'mismatch');
 assert.equal(p.reconciliation.previousDebt,0);
 assert.equal(p.reconciliation.statementDebt,2100);
 assert.equal(p.reconciliation.expectedDebt,2000);
 assert.equal(p.reconciliation.difference,100);
 assert.deepEqual(p.reconciliation.missing,[]);
 assert.match(p.warning,/uyuşmuyor/);
 assert.ok(p.reconciliation.reasons.some(s=>/uyuşmuyor/.test(s)));
 assert.equal(p.rows.length,1);
});

test('raw Unicode description and occurrence suffix preserve the original import keys',()=>{
 const p=parseStatement(qnb('01/10/2026 ŞENTETİK ÇİÇEK PE(cid:1)N 13.50\n01/10/2026 ŞENTETİK ÇİÇEK PE(cid:1)N 13.50'));
 assert.deepEqual(p.rows.map(r=>r.importKey),[
  '["QNB","2026-10","2026-10-01","SENTETIK CICEK PESIN",1350,""]|1',
  '["QNB","2026-10","2026-10-01","SENTETIK CICEK PESIN",1350,""]|2'
 ]);
 assert.equal(p.rows[0].sourceDesc,'ŞENTETİK ÇİÇEK PE(cid:1)N');
 assert.equal(p.rows[0].desc,'ŞENTETİK ÇİÇEK PEŞİN');
});

test('malformed dated rows reject the whole statement instead of disappearing or rounding',()=>{
 for(const row of ['02/10/2026','02/10/2026 SENTETİK 12.345','02/10/2026 SENTETİK 12.3','30/02/2026 SENTETİK 10.00']){
  assert.throws(()=>parseStatement(qnb(`01/10/2026 SENTETİK MARKET 20.00\n${row}`)),/kısmi kayıt yapılmadı/);
 }
});

test('wrapped raw bank descriptions retain their original text',()=>{
 const p=parseStatement(qnb('01/10/2026 SENTETİK ÇİÇEK\nŞUBE PE(cid:1)N 13.50'));
 assert.equal(p.rows[0].sourceDesc,'SENTETİK ÇİÇEK\nŞUBE PE(cid:1)N');
 assert.equal(p.rows[0].desc,'SENTETİK ÇİÇEK ŞUBE PEŞİN');
 assert.equal(p.rows[0].importKey,'["QNB","2026-10","2026-10-01","SENTETIK CICEK SUBE PESIN",1350,""]|1');
});


test('QNB rejects USD-only debt and movements before producing a TRY preview',()=>{
 const headers='Önceki Dönem Borcu: 0.00 USD\nDönem Borcu: 100.00 USD';
 assert.throws(()=>parseStatement(qnb('01/10/2026 SENTETİK MARKET 100.00 USD',headers)),/para birimi/i);
});

test('QNB rejects ambiguous movement and debt currency even when the numbers reconcile',()=>{
 const row='01/10/2026 SENTETİK MARKET 100.00';
 const headers='Önceki Dönem Borcu: 0.00\nDönem Borcu: 100.00';
 const currencyCases=[
  qnb(row+' EUR',headers),
  qnb(row.replace('100.00','100.00USD'),headers),
  qnb(row+' $35.00 TL',headers),
  qnb(row+' 3500.00',headers),
  qnb(row,headers.replace('100.00','100.00 3500.00')),
  qnb(row,'Currency: USD\n'+headers),
  qnb(row,'Ekstre Para Birimi: TRY / USD\n'+headers),
  qnb(row+' USD 3500.00',headers),
  qnb(row+' TL USD',headers),
  qnb(row+' TRY 3500.00 TL',headers),
  qnb(row,headers.replace('100.00','100.00 GBP')),
  qnb(row,headers.replace('100.00','100.00\nUSD')),
  qnb(row,'Ekstre Para Birimi: USD\n'+headers),
  qnb(row,headers+'\nİşlem Tarihi Açıklama Tutar (USD) Tutar (TL)'),
  qnb(row+'\nUSD',headers),
 ];
 for(const text of currencyCases)assert.throws(()=>parseStatement(text),/para birimi/i,text);
});

test('QNB verifies only the explicitly labeled TRY amounts in mixed-currency fields',()=>{
 const headers='Önceki Dönem Borcu (TL): 0.00\nDönem Borcu: 100.00 USD / TL karşılığı: 3,500.00';
 for(const body of ['100.00 USD 3,500.00 TL','USD 100.00 / TRY 3,500.00','3,500.00 TRY / USD 100.00','100.00 USD (TL karşılığı: 3,500.00)']){
  const p=parseStatement(qnb('01/10/2026 SENTETİK MARKET '+body,headers));
  assert.equal(p.rows[0].amount,350000);
  assert.equal(p.debt,350000);
  assert.equal(p.reconciliation.status,'verified');
  assert.equal(p.reconciliation.difference,0);
 }
});

test('QNB amount annotations preserve the raw description, installment and legacy identity',()=>{
 const headers='Önceki Dönem Borcu (TL): 0.00\nDönem Borcu (TL): 100.00';
 const description='SENTETİK  ÇİÇEK PE(cid:1)N';
 const variants=[
  '100.00 01/03','100.00 TL 01/03','TL 100.00 01/03',
  '100.00 USD / TL karşılığı: 100.00 01/03','TL 100.00 / USD 100.00 01/03',
  '100.00 USD (TL karşılığı: 100.00) 01/03',
  '(USD 100.00 / TL 100.00) 01/03',
 ];
 for(const variant of variants){
  const p=parseStatement(qnb('01/10/2026 '+description+' '+variant,headers));
  const {amount,kind,desc,sourceDesc,installment,importKey}=p.rows[0];
  assert.deepEqual({amount,kind,desc,sourceDesc,installment,importKey},{
   amount:10000,kind:'expense',desc:'SENTETİK ÇİÇEK PEŞİN',sourceDesc:description,installment:'01/03',
   importKey:'["QNB","2026-10","2026-10-01","SENTETIK CICEK PESIN",10000,"01/03"]|1',
  },variant);
 }
});

test('QNB classifies annotated card payments and refunds by their description and selected TRY sign',()=>{
 const headers='Önceki Dönem Borcu (TL): 100.00\nDönem Borcu (TL): 75.00';
 const p=parseStatement(qnb('01/10/2026 ÖDEME İNTERNET TL 20.00 / USD 100.00\n02/10/2026 SENTETİK MARKET 100.00 USD / TL karşılığı: -5.00',headers));
 assert.deepEqual(p.rows.map(({desc,kind,amount})=>[desc,kind,amount]),[
  ['ÖDEME İNTERNET','cardPayment',2000],['SENTETİK MARKET','refund',500],
 ]);
 assert.equal(p.reconciliation.status,'verified');
});

test('Yapı Kredi keeps the installment before a labeled amount block',()=>{
 const p=parseStatement('YAPI VE KREDİ\nHesap Özeti Tarihi: 05.10.2026\nÖnceki Hesap Özeti Borcu (TL): 0,00\nHesap Özeti Borcu (TL): 100,00\n01.10.2026 SENTETİK MAĞAZA 01/03 TL 100,00');
 const row=p.rows[0];
 assert.deepEqual([row.desc,row.sourceDesc,row.installment,row.amount],['SENTETİK MAĞAZA','SENTETİK MAĞAZA 01/03','01/03',10000]);
});

test('QNB debt reads an explicitly labelled TRY column in PDFBox reading order', () => {
  const lines=[
    'QNB SENTETIK', 'Hesap Kesim Tarihi: 05/11/2026',
    'Önceki Dönem Bakiyeniz: 100.00',
    'Asgari Ödeme Tutarı (TL)   Dönem Borcu (TL)   Toplam Kart Borcu (TL)',
    '200,00   1.234,50   2.678,90',
    '03/11/2026 SENTETIK MAGAZA 1134.50',
  ];
  const parsed=parseStatement(lines.join('\n'));
  assert.equal(parsed.debt,123450);
  assert.equal(parsed.reconciliation.status,'verified');
});

test('QNB reads only the explicitly mapped official debt, preserving unknown or rejecting ambiguous currency',()=>{
  const text=(labels,values,extra='')=>[
    'QNB','Hesap Kesim Tarihi: 05/11/2026','Önceki Dönem Bakiyeniz: 100.00',labels,values,extra,
    '03/11/2026 SENTETIK MAGAZA 20.00',
  ].join('\n');
  const first='Dönem Borcu (TL) Asgari Ödeme Tutarı (TL) Toplam Kart Borcu (TL)';
  assert.equal(parseStatement(text(first,'120,00 20,00 500,00')).debt,12000);
  assert.equal(parseStatement(text(first,'120,00 20,00')).debt,null);
  assert.equal(parseStatement(text(first,'120,00 20,00 500,00','Dönem Borcu: 121.00')).debt,null);
  assert.equal(parseStatement(text('Dönem Borcu: 120.00','Dönem Borcu: 121.00')).debt,null);
  assert.equal(parseStatement(text('Dönem Borcu: 120.00','Dönem Borcu: 120.00')).debt,12000);
  assert.equal(parseStatement(text('Kalan Dönem Borcu (TL) Asgari Ödeme Tutarı (TL)','70,00 20,00')).debt,null);
  assert.equal(parseStatement(text('Dönem','Borcu (TL): 0,00')).debt,0);
  assert.throws(()=>parseStatement(text(first,'120,00 20,00 USD 500,00')),/para birimi/i);
  assert.equal(parseStatement(text(first,'121,00 20,00 500,00')).reconciliation.status,'mismatch');
});

test('QNB reads context-specific PDFBox glyphs and ignores an unpaired footer debt column',()=>{
 const text=[
  'QNB SENTETIK',
  'Hesap Kesim Tarihi : 05/11/2026',
  'D\x06nem Borcu : 1,220.00 TL',
  'Asgari \x07deme Tutarı : 400.00 TL',
  'Son \x07deme Tarihi Kart Bilgisi 17/11/2026',
  'İşlem Tarihi Açıklama Tutar Taksit ParaPuan',
  '\x07nceki D\x06nem Bakiyeniz 1,200.00 2,500',
  '01/11/2026 SENTETIK MARKET 50.00',
  '04/11/2026 \x08deme - Te\x01ekk\x00r Ederiz - -30.00',
  'Hesap \x07zetiniz',
  'Sarmalanmış sentetik özet',
  'D\x06nem Borcu',
  '5.00 10.00 15.00 20.00 50.00 100.00 1,220.00',
 ].join('\n');
 const read=parseStatement(text);
 assert.equal(read.reconciliation.previousDebt,120000);
 assert.equal(read.debt,122000);
 assert.equal(read.reconciliation.status,'verified');
 assert.equal(read.due,null);
 assert.deepEqual(read.rows.map(r=>[r.kind,r.amount]),[['expense',5000],['cardPayment',3000]]);
 const plain=parseStatement(text.replace('D\x06nem Borcu :','Dönem Borcu :')
  .replace('\x07nceki D\x06nem Bakiyeniz','Önceki Dönem Bakiyeniz').split('\nHesap \x07zetiniz')[0]);
 assert.deepEqual(read.rows.map(r=>r.importKey),plain.rows.map(r=>r.importKey));

 assert.equal(read.rows[1].importKey,JSON.stringify(['QNB','2026-11','2026-11-04','\x08deme - Te\x01ekk\x00r Ederiz -',-3000,''])+'|1');
 const due=label=>parseStatement(text.replace('Son \x07deme Tarihi Kart Bilgisi 17/11/2026',label)).due;
 assert.equal(parseStatement(text+'\nHesap Kesim Tarihi 05/11/2026  Son \x02deme Tarihi 18/11/2026').due,'2026-11-18');
 assert.equal(due('Son \x07deme Tarihi : 17/11/2026'),'2026-11-17');
 assert.equal(due('Son \x07deme Tarihi\n17 Kasım 2026'),'2026-11-17');
 assert.equal(due('Son \x07deme Tarihi 17/11/2026 Kart Bilgisi'),null);
});

test('QNB reads a first-page labelled due date before a comma without using a next-period date',()=>{
 const head='Musteri Bilgileri Kart Numarasi Sentetik Son \x07deme Tarihi 18 Kasım 2026, Ekstre';
 const read=(line,tail='')=>parseStatement([
  'QNB','Hesap Kesim Tarihi: 05/11/2026','Dönem Borcu: 50.00','Önceki Dönem Bakiyeniz: 0.00',
  line,'01/11/2026 SENTETIK 50.00',tail,
 ].join('\n')).due;
 const next='Bir sonraki hesap kesim tarihiniz 05/12/2026 bir sonraki son \x02deme tarihiniz 18/12/2026';
 assert.equal(read(head,next),'2026-11-18');
 assert.equal(read('Kredi Kartı Numarası : Sentetik Alan Son \x07deme Tarihi: 18 Kasım 2026, Ekstre',next),'2026-11-18');
 assert.equal(read('Kredi Kartı Numarası : Sentetik Alan Son \x07deme Tarihi: 18 Kasım 2026, Sent\x06tik',next),'2026-11-18');
 assert.equal(read('',next),null);
 assert.equal(read('SENTETIK '+head.slice(head.indexOf('Son'))),null);
 assert.equal(read(head.replace('Son','Bir sonraki son')),null);
 assert.equal(read(head.replace('2026,','2026 19 Kasım 2026,')),null);
 assert.equal(read('',head),null);
});
