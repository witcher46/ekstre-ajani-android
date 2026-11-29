import {addCents,merchantKey,money,validDate} from './core.mjs';
import {maskPaymentIdentifiers,maskPdfRows,replacePaymentIdentifiers} from './privacy.mjs';
import {signPdfIdentity} from './pdf-identity.mjs';
import {qnbDamagedPayment} from './qnb-payment.mjs';
// Keep this normalization unchanged: 0.1.1 import keys depend on its exact output.
export function clean(s){return String(s).replace(/\u00a0/g,' ').replace(/PE(?:\(cid:\d+\)){1,3}N/gi,'PESIN').replace(/\(cid:\d+\)deme/gi,'Odeme').replace(/\(cid:\d+\)ndirim/gi,'Indirim').replace(/\(cid:\d+\)/g,'').replace(/[çğıöşüÇĞİÖŞÜ]/g,c=>({'ç':'c','ğ':'g','ı':'i','ö':'o','ş':'s','ü':'u','Ç':'C','Ğ':'G','İ':'I','Ö':'O','Ş':'S','Ü':'U'})[c]);}
// QNB's PDF fonts reuse control codes across glyphs. Decode only recognized labels.
// Never preprocess the raw source or legacy import keys with these replacements.
const qnbLabels = [
 [/[Öö\u0000\u0003\u0007]nceki\s+D[ö\u0000\u0002\u0006]nem(?=\s+Bakiyeniz\b)/gi,'Önceki Dönem'],
 [/\bD[\u0002\u0006]nem(?=\s+Borcu\b)/gi,'Dönem'],
 [/\bSon\s+[\u0002\u0003\u0007]deme(?=\s+Tarihi\b)/gi,'Son Ödeme'],
 [/\bAsgari\s+\u0007deme(?=\s+Tutar[ıi]\b)/gi,'Asgari Ödeme'],
 [/^([ \t]*Hesap[ \t]+)\u0007zetiniz(?=[ \t]*:?\r?$)/gim,'$1Özetiniz'],
 [/(^|[ \t])\u0004deme(?=\s*-\s*Tesekk\u0000r\s+Ederiz\b)/gim,'$1Ödeme'],
 [/\bTesekk\u0000r(?=\s+Ederiz\b)/gi,'Teşekkür'],
 [/\bEyl\u0006l\b/gi,'Eylül'],
 [/\bA\u0006ustos\b/gi,'Ağustos'],
 [/\bEk\u0006m\b/gi,'Ekim'],
 [/\bPE[\u000e\u0010\u0011]\u0007N\b/gi,'PEŞİN'],
 [/\u0007ndirim\b/gi,'İndirim'],
 [/\bal\u0001v\s+ind\b/gi,'alışv ind'],
];
function normalizeQnbLabels(text){
 for(const [pattern,value] of qnbLabels)text=text.replace(pattern,value);
 return text;
}
const months=['ocak','subat','mart','nisan','mayis','haziran','temmuz','agustos','eylul','ekim','kasim','aralik'];
const trMoney='[+-]?(?:\\d{1,3}(?:\\.\\d{3})+|\\d+),\\d{2}', enMoney='[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)\\.\\d{2}';
function date(d,m,y){m=String(m);if(!/^\d+$/.test(m)){m=({austos:'agustos',eyll:'eylul',ubat:'subat',mays:'mayis'})[m.toLowerCase()]||m.toLowerCase();m=months.indexOf(m)+1;}const s=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;return validDate(s)?s:null;}
const named='(\\d{1,2})\\s+([A-Za-z]+)\\s+(\\d{4})',numeric='(\\d{1,2})[/.](\\d{1,2})[/.](\\d{4})';
function findDate(t,label){for(const pat of [numeric,named]){const m=t.match(new RegExp(label+'\\s*:?\\s*'+pat,'i'));if(m){const d=date(...m.slice(1));if(d)return d;}}return null;}
const categoryRules=[
 ['Faiz / Ücret','FAIZ|KART UCRETI'],
 ['Fatura / İnternet','TTNET|TT NET|TURKCELL|VODAFONE|TELEKOM|FATURA'],
 ['Abonelik','NETFLIX|SPOTIFY|YOUTUBE|DISNEY'],
 ['Oyun / Dijital','STEAM|EPIC GAMES'],
 ['Akaryakıt','OPET|SHELL|PETROL|AKARYAKIT'],
 ['Dışarıda yeme','CAFE|KAHVE|RESTORAN|YEMEK|BURGER|DONER'],
 ['Market / Gıda','MARKET|MIGROS|BIM|A101|CARREFOUR|CARREFOURSA|GIDA'],
 ['Online alışveriş','TRENDYOL|HEPSI|HEPSIBURADA|AMAZON|N11'],
 ['Ulaşım','TAKSI|UBER|OTOBUS|METRO'],
 ['Sağlık','ECZANE|HASTANE'],
 ['Giyim','KOTON|ZARA|DEFACTO'],
 ['Ev / Kira','KIRA|AIDAT|IKEA'],
 ['Eğitim','KITAP|OKUL|KURS'],
].map(([category,words])=>[category,new RegExp('(?:^| )(?:'+words+')(?: |$)')]);
const merchantAliasRules=[
 ['Dışarıda yeme',/(?:^| )(?:KOMAGENE|KAFE|KAFESI|KAHVESI|COFFEE)(?: |$)/],
 ['Sağlık',/(?:^| )ECZANESI(?: |$)/],
 ['Market / Gıda',/(?:^| )(?:SEKERLEME|KURUYEMIS|SOK)(?: |$)/],
 ['Eğitim',/(?:^| )KIRTASIYE(?: |$)/],
];
const productRules=[
 ['Abonelik',/(?:^| )GOOGLE(?: PLAY)?(?: GOOGLE)? ONE(?: |$)/],
 ['Eğitim',/(?:^| )GOOGLE(?: PLAY)?(?: GOOGLE)? (?:DUOLINGO|UDEMY)(?: |$)/],
];
const googlePlay=/(?:^| )GOOGLE PLAY(?: |$)/;
const nonMerchantAliasContext=/(?:^| )(?:ODEME|ODEMESI|TRANSFER|TRANSFERI|HAVALE|HAVALESI|EFT|FAST|NAKIT AVANS|TAHSILAT|KOMISYON|UCRET|UCRETI|IBAN|REF|REFERANS|ISLEM NO|POS NO|KART NO|SIPARIS KODU|MAKINESI|VERGI|CEZA)(?: |$)/;

function matchedCategories(rules,name){
 return rules.filter(([,pattern])=>pattern.test(name)).map(([category])=>category);
}
function aliasMerchantKey(desc){
 // Unknown PDF glyphs are token boundaries. Leave legacy cleanup and replay keys alone.
 return merchantKey(String(desc??'').replace(/\(cid:\d+\)|[\p{Cc}\p{Cf}]/gu,' '));
}
export function canRememberPdfMerchant(desc){
 const name=aliasMerchantKey(desc);
 return /\p{L}/u.test(name)&&!nonMerchantAliasContext.test(name)&&
  !/^(?:GOOGLE(?: PLAY)?|POS(?: SATIS)?|SANAL POS|ISYERI|KARTLI ALISVERIS|ALISVERIS|SATIS|HARCAMA)$/.test(name);
}
function classifyMerchant(desc){
 const legacyName=merchantKey(clean(desc)),name=aliasMerchantKey(desc);
 const blocked=nonMerchantAliasContext.test(name);
 const products=blocked?[]:matchedCategories(productRules,name);
 const legacy=matchedCategories(categoryRules,legacyName);
 // An identified product supersedes the generic Google Play bucket, never another merchant signal.
 if(!products.length&&googlePlay.test(legacyName)&&!legacy.includes('Oyun / Dijital'))legacy.push('Oyun / Dijital');
 const aliases=blocked?[]:matchedCategories(merchantAliasRules,name);
 const matches=new Set([...legacy,...products,...aliases]);
 const category=matches.size===1?matches.values().next().value:'Diğer';
 return {category,alias:category!=='Diğer'&&!legacy.includes(category)?category:null};
}
export function pdfMerchantAliasCategory(desc){return classifyMerchant(desc).alias;}
export function categorize(desc){return classifyMerchant(desc).category;}

function displayDescription(s){
 return s.replace(/\u00a0/g,' ')
  .replace(/\bPE(?:\(cid:\d+\)){1,3}N\b/gi,'PEŞİN')
  .replace(/\bPEN\s+(?=\d+\.\s*ndirim\b)/gi,'PEŞİN ')
  .replace(/\b\d+\.\s*ndirim\b/gi,'İndirim')
  .replace(/\(cid:\d+\)deme\b/gi,'Ödeme')
  .replace(/\(cid:\d+\)ndirim\b/gi,'İndirim')
  .replace(/^deme(?=\s*-\s*Tesekk[üu]?r\s+Ederiz\b)/i,'Ödeme')
  .replace(/\bTesekk[üu]?r\s+Ederiz\b/gi,'Teşekkür Ederiz')
  .replace(/\(cid:\d+\)/g,'').replace(/\s+/g,' ').trim();
}
// Keep the pre-existing redaction in the import key for legacy replays.
function legacyRedactDescription(s){return s.replace(/^\d{8}\s+/,'').replace(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g,'[kart]').slice(0,500)||'İşlem';}
function legacyDescription(s,inst){
 if(inst)s=s.replace(inst,'').replace(/\.?\s*Taksit/i,'').trim();
 return legacyRedactDescription(s.replace(/\b\d+\.\s*(?=Indirim)/gi,'').replace(new RegExp('\\s+'+enMoney+'\\s+al\\w*v\\s+ind\\b','gi'),' Indirim'));
}
const rowPatterns=[numeric,named].map(p=>new RegExp('^'+p+'(?:\\s+(.*))?$'));
const rowMatch=line=>rowPatterns.map(p=>line.match(p)).find(Boolean);
const numericDateStart=/^(?:\d{4}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{1,2}|\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*(?:\d{4}|\d{2}))(?!\d|[.,]\d)/;
function matchMovementStart(line){
 const match=rowMatch(line);
 if(!match&&numericDateStart.test(line))throw Error('Ekstrede tanınmayan işlem tarihi biçimi var; kısmi kayıt yapılmadı.');
 return match;
}
const previousLabels='O?nceki\\s+D[o]?nem\\s+Hesap\\s+O?zeti\\s+Borcu(?:nuz)?|O?nceki\\s+D[o]?nem\\s+Borcu(?:nuz)?|O?nceki\\s+Hesap\\s+O?zeti\\s+Borcu(?:nuz)?|O?nceki\\s+Ekstre\\s+Borcu(?:nuz)?';
const qnbCarryover='Onceki\\s+Donem\\s+Bakiyeniz';
const debtLabels='(?:(?:Bu|Toplam)\\s+)?D[o]?nem\\s+Borcu(?:nuz)?|Hesap\\s+O?zeti\\s+Borcu(?:nuz)?|Ekstre\\s+Borcu(?:nuz)?';
const cutLabel='(?:Hesap Kesim Tarihi|Hesap O?zeti Tarihi|Ekstre Kesim Tarihi)';
const dueLabel='Son\\s+O?deme Tarihi';
// Use the same ISO codes on older WebViews, independent of the device's locale data.
const currencyCodes=`
 AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD
 CAD CDF CHF CLP CNY COP CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD
 GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT
 LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD
 OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD SSP STN
 SVC SYP SZL THB TJS TMT TND TOP TRL TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XAG XAU XCD XCG
 XDR XOF XPD XPF XPT XSU XTS XXX YER ZAR ZMW ZWG ZWL
`.trim().replace(/\s+/g,'|');
const foreignCurrency=String.raw`(?:(?<![A-Z])(?:${currencyCodes}|DOLAR(?:I)?|DOLLARS?|EUROS?|AVRO|D[OÖ]V[Iİı]Z)(?![A-Z])|(?!₺)\p{Sc})`;
const tryCurrency=String.raw`(?:(?<![A-Z])(?:TL|TRY)(?![A-Z])|₺)`;
const currency=String.raw`(?:${tryCurrency}|${foreignCurrency})`;
const unit=String.raw`(?:\(\s*${currency}\s*\)|${currency})(?:\s+KAR[SŞ][Iİı]L[Iİı][GĞ][Iİı])?`;
const decimalAmount=String.raw`(?<![\d.,])(?:${enMoney}|${trMoney})(?![\d.,])`;
const annotatedNumber=String.raw`(?:${decimalAmount}|(?<![\d.,/])[+-]?\d+(?![\d.,/]))`;
const foreignPattern=new RegExp(foreignCurrency,'iu');
const currencyPattern=new RegExp(currency,'iu');
const tryUnitPattern=new RegExp(tryCurrency,'iu');
const tryPattern=new RegExp(String.raw`^\(?\s*${tryCurrency}`,'iu');
const decimalPattern=new RegExp(decimalAmount);
const currencyHeading=/^(?:(?:EKSTRE|HESAP)\s+)?(?:PARA\s+BIRIMI|DOVIZ\s+CINSI|CURRENCY)\b/i;
const broadCurrencyHeading=/\b(?:TUTAR|ISLEM\s+TARIHI|HESAP\s+OZETI|EKSTRE)\b/i;
const columnHeading=/^ISLEM\s+TARIHI[\s|/]+ACIKLAMA\b/i;
const declaredCurrency=new RegExp(String.raw`\b(?:HESAP\s+OZETI|EKSTRE|TUTAR(?:LAR)?I?)\s+${unit}\s+CINSINDEN(?:DIR)?\b`,'iu');
const summaryCurrencyHeading=new RegExp(String.raw`^(?:${unit}\s+)?(?:HESAP\s+OZETI|EKSTRE)(?:\s*:?\s*${unit}(?:\s*[/|]\s*${unit})*)?$`,'iu');
const amountHeading=new RegExp(String.raw`\bTUTAR(?:I|\s*/\s*TAKSIT)?\b\s*:?\s*(?:\(\s*${currency}\s*\)|${annotatedNumber}|${currency}(?=\s*(?:[/:|]|$)|\s+(?:TUTAR|KALAN|WORLD\s*PUAN)\b|[\s:]*${annotatedNumber}))`,'iu');
const currencyError=()=>Error('Ekstre tutarının para birimi belirsiz veya TRY karşılığı okunamadı; kısmi kayıt yapılmadı.');

function annotatedTry(field,pattern,isQ,requireTry=false){
 // QNB also uses PEN as a legacy extraction of Peşin before an amount.
 const prefix=isQ?String.raw`(?!PEN\b)${unit}`:unit;
 const pairs=[...field.matchAll(new RegExp(String.raw`(${prefix})[\s:]*(${annotatedNumber})|(${annotatedNumber})\s*(${unit})`,'giu'))];
 const firstDecimal=field.search(decimalPattern);
 if(!pairs.length&&!requireTry&&(firstDecimal<0||!currencyPattern.test(field.slice(firstDecimal))))return null;

 const first=pairs[0];
 if(!first)throw currencyError();
 const beforeFirst=field.slice(0,first.index);
 const unpairedUnit=new RegExp(String.raw`${prefix}[\s()/|:;-]*$`,'iu');
 if(decimalPattern.test(beforeFirst)||unpairedUnit.test(beforeFirst))throw currencyError();
 let end=first.index,selected=null,foreign=false;
 const validAmount=new RegExp('^(?:'+pattern+')$');
 for(const pair of pairs){
  if((pair!==first&&pair.index===end)||!/^[\s()/|;-]*$/.test(field.slice(end,pair.index)))throw currencyError();
  end=pair.index+pair[0].length;
  const [,before,prefixed,suffixed,after]=pair;
  if(!tryPattern.test(before??after)){foreign=true;continue;}
  const value=prefixed??suffixed;
  if(selected||!validAmount.test(value))throw currencyError();
  selected={index:before?end-value.length:pair.index,value};
 }
 const remainder=field.slice(end);
 if(!selected||currencyPattern.test(remainder)||((foreign||requireTry||isQ)&&decimalPattern.test(remainder)))throw currencyError();
 const closing=remainder.match(/^(?:\s*\))+/)?.[0]??'';
 const opening=closing?beforeFirst.match(/\(\s*$/)?.[0]??'':'';
 return {...selected,foreign,start:first.index-opening.length,end:end+closing.length};
}

function headerAmount(t,labels,pattern,isQ,requireTry){
 const matches=t.matchAll(new RegExp(String.raw`(?:^|\n)[ \t]*(?:${labels})\b([^\r\n]*)`,'gi'));
 const first=matches.next().value;
 if(!first)return {value:null,present:false};
 const value=readHeaderValue(t,first,pattern,isQ,requireTry);
 let ambiguous=false;
 if(isQ){
  for(const label of matches){
   if(readHeaderValue(t,label,pattern,isQ,requireTry)!==value)ambiguous=true;
  }
 }
 return {value:ambiguous?null:value,present:true};
}

function readHeaderValue(t,label,pattern,isQ,requireTry){
 let field=label[1].trim().replace(/^:\s*/,'');
 if(!field||new RegExp(String.raw`^${unit}\s*:?$`,'iu').test(field)){
  const continuation=t.slice(label.index+label[0].length).match(/^\r?\n([^\r\n]+)/)?.[1]?.trim();
  if(continuation&&!rowMatch(continuation))field+=' '+continuation;
 }
 const annotated=annotatedTry(field,pattern,isQ,requireTry);
 if(annotated&&field.slice(0,annotated.start).trim())throw currencyError();
 const valueField=field.slice(annotated?.index??0).trimStart();
 const token=valueField.match(new RegExp(String.raw`^(${pattern})(?![\d.,])`));
 if(!annotated&&token&&decimalPattern.test(valueField.slice(token[0].length)))throw currencyError();
 return token?money(token[1]):null;
}

const qnbSummaryNumber=String.raw`(?:${enMoney}|${trMoney})`;
const qnbOfficialLabel=new RegExp('^(?:'+debtLabels+')$','i');
const qnbPreviousLabel=new RegExp('^(?:'+previousLabels+'|'+qnbCarryover+')$','i');
const qnbSummaryLabel=String.raw`${previousLabels}|${qnbCarryover}|${debtLabels}|Asgari\s+O?deme(?:\s+Tutari(?:niz)?)?|Toplam\s+Kart\s+Borcu(?:nuz)?|Kalan\s+(?:Ekstre|D[o]?nem)\s+Borcu(?:nuz)?`;

function qnbSummaryTables(lines,requireTry){
 const labelPattern=new RegExp(String.raw`(${qnbSummaryLabel})\b(?:\s*(${unit}))?\s*:?`,'giu');
 const valuePattern=new RegExp(String.raw`(?<![\d.,])(?:(${unit})\s*)?(${qnbSummaryNumber})(?![\d.,])(?:\s*(${unit}))?`,'giu');
 const separators=/^[\s|]*$/;
 function columns(line,pattern,requireGap=false){
  const cells=[...line.matchAll(pattern)];
  let end=0;
  for(const cell of cells){
   if((requireGap&&end===cell.index&&end>0)||!separators.test(line.slice(end,cell.index)))return [];
   end=cell.index+cell[0].length;
  }
  return separators.test(line.slice(end))?cells:[];
 }
 const plain=[...lines],amounts={statement:[],previous:[]};
 for(let i=0;i+1<lines.length;i++){
  if(matchMovementStart(lines[i].trim().replace(/\s+/g,' ')))break;
  const labels=columns(lines[i],labelPattern);
  if(labels.length<2)continue;
  const kinds=labels.map(([,label])=>qnbOfficialLabel.test(label)?'statement':qnbPreviousLabel.test(label)?'previous':null);
  if(!kinds.includes('statement'))continue;
  const values=columns(lines[i+1],valuePattern,true);
  const matched=labels.length===values.length;
  if(labels.some(cell=>cell[2]&&foreignPattern.test(cell[2]))||
    values.some(cell=>[cell[1],cell[3]].some(unit=>unit&&foreignPattern.test(unit))))throw currencyError();
  for(const [index,kind] of kinds.entries()){
   if(!kind)continue;
   const [,before='',amount,after='']=matched?values[index]:[];
   const currencies=[labels[index][2],before,after].filter(Boolean);
   amounts[kind].push(matched&&(!requireTry||currencies.length)?money(amount):null);
  }
  // A summary cell cannot also be interpreted as an inline header or movement.
  plain[i]='';
  if(matched)plain[++i]='';
 }
 function result(values){
  if(!values.length)return null;
  return {present:true,value:values.every(value=>value===values[0])?values[0]:null};
 }
 return {text:plain.join('\n'),statement:result(amounts.statement),previous:result(amounts.previous)};
}

// The late QNB summary may contain one detached label above unrelated columns.
function qnbHeaderLines(lines){
 let movements=false,footer=false,pointsColumn=false;
 const printedCarryover=new RegExp(String.raw`^([ \t]*${qnbCarryover}[ \t]+(?:${tryCurrency}[ \t]+)?${enMoney}(?:[ \t]+${tryCurrency})?)[ \t]+[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)[ \t]*$`,'iu');
 const bareDebt=new RegExp('^(?:'+debtLabels+')\\s*:?$','i');
 const number=new RegExp('^'+qnbSummaryNumber+'$');
 return lines.map((line,index)=>{
  const current=line.trim();
  movements ||= Boolean(rowMatch(current.replace(/\s+/g,' ')));
  if(!movements){
   pointsColumn ||= /\bTutar\b.*\bParaPuan\b/i.test(current);
   if(pointsColumn&&printedCarryover.test(line))return line.replace(printedCarryover,'$1');
  }
  footer ||= movements&&/^Hesap Ozetiniz\s*:?$/i.test(current);
  if(footer&&bareDebt.test(current)){
   const columns=lines[index+1]?.trim().split(/[ \t]+/)??[];
   if(columns.length>1&&columns.every(value=>number.test(value)))return '';
  }
  return line;
 });
}

function qnbDueDate(lines,cut){
 const labelOnly=new RegExp('^'+dueLabel+'\\s*:?$','i');
 const atCut=new RegExp('^'+cutLabel+'\\s*:?\\s*(?:'+numeric+'|'+named+')(?=\\s|$)','i');
 const dueField=new RegExp('^'+dueLabel+'\\s*:?\\s*(?:'+numeric+'|'+named+')$','i');
 const dueAtEnd=new RegExp('(?:^|[ \\t|])('+dueLabel+'\\s*:?\\s*(?:'+numeric+'|'+named+'))$','i');
 const onlyDate=new RegExp('^(?:'+numeric+'|'+named+')$','i');
 const cardOrCustomerHeader=/\b(?:(?:Musteri|Kart|Kredi Kart)\s+(?:Numarasi|Numaraniz|No(?:nuz)?|Bilgileri(?:niz)?)|Kredi Karti\s+Numarasi)\b/i;
 const commaDue=new RegExp('\\b('+dueLabel+'\\s*:?\\s*(?:'+numeric+'|'+named+')),(?:[ \\t]+[A-Za-z]+(?:\\x06[A-Za-z]+)?)+:?[ \\t]*$','i');
 const dueLabels=new RegExp('\\b'+dueLabel+'\\b','gi');
 const dates=new Set(),continuations=new Set();
 let movements=false;
 for(const [index,line] of lines.entries()){
  if(continuations.has(index))continue;
  const field=line.trim();
  movements ||= Boolean(rowMatch(field.replace(/\s+/g,' ')));
  if(/\b(?:Bir Sonraki|Sonraki Donem)\b/i.test(field))continue;
  let candidate;
  if(dueField.test(field)){
   candidate=field;
  }else if(!movements&&labelOnly.test(field)&&onlyDate.test(lines[index+1]?.trim()??'')){
   const paired=field+' '+lines[index+1].trim();
   if(findDate(paired,dueLabel)>=cut){
    candidate=paired;
    continuations.add(index+1);
   }
  }else if(atCut.test(field)&&findDate(field,cutLabel)===cut){
   candidate=field.match(dueAtEnd)?.[1];
  }else if(!movements&&[...field.matchAll(dueLabels)].length===1){
   const match=field.match(commaDue);
   if(match&&cardOrCustomerHeader.test(field.slice(0,match.index)))candidate=match[1];
  }
  if(candidate){
   const due=findDate(candidate,dueLabel);
   if(due&&due>=cut)dates.add(due);
  }
 }
 return {date:dates.size===1?dates.values().next().value:null,continuations};
}

function mergedQnbHeader(table,inline){
 if(!table)return inline;
 if(!inline.present)return table;
 return {present:true,value:table.value===inline.value?table.value:null};
}

export function parseStatement(text){return parseStatementRows(text);}

function parseStatementRows(text,privateIdentities){
 if(typeof text!=='string'||text.length>3e6)throw Error('PDF metni çok büyük.');
 const legacy=clean(text),top=legacy.slice(0,2200).toUpperCase();
 const bank=top.includes('QNB')?'QNB':/YAPI KREDI|YAPI VE KREDI|WORLDCARD|WORLDPUAN/.test(top)?'Yapı Kredi':null;
 if(!bank)throw Error('Bu sürüm Yapı Kredi ve QNB kredi kartı ekstrelerini destekler.');
 const isQ=bank==='QNB',t=isQ?clean(normalizeQnbLabels(text)):legacy;
 const pattern=isQ?enMoney:trMoney,moneyPattern='(?<![\\d.,])'+pattern+'(?![\\d.,])',cut=findDate(t,cutLabel);
 if(!cut)throw Error('Kesim tarihi okunamadı; kayıt yapılmadı.');
 const period=cut.slice(0,7),rows=[],occurrences=new Map(),lines=t.split(/\r?\n/),rawLines=text.split(/\r?\n/);
 const legacyLines=legacy.split(/\r?\n/);
 const qnbDue=isQ?qnbDueDate(lines,cut):null;
 const qnbPoints=/^ParaPuan\s+(?:Is|[\x00-\x1f]*)lemleriniz\b/i;
 const yapiPoints=/^World\s*puan\s+(?:Detaylari|Islemleriniz|Hareketleri)\b/i;
 const boundary=isQ?qnbPoints:yapiPoints;
 const rowStop=new RegExp('^(?:'+previousLabels+'|'+qnbCarryover+'|'+debtLabels+'|'+cutLabel+'|'+dueLabel+')\\b','i');
 const limit=lines.findIndex((line,i)=>boundary.test(line.trim())||boundary.test(line.trim()+' '+(lines[i+1]?.trim()??'')));
 const movementEnd=limit<0?lines.length:limit;
 const hasAmount=new RegExp(moneyPattern);
 let broadCurrencyEnd=movementEnd;
 if(!isQ){
  while(broadCurrencyEnd>0&&!rowMatch(lines[broadCurrencyEnd-1].trim().replace(/\s+/g,' ')))broadCurrencyEnd--;
  // The final dated movement can take its amount from the following line.
  if(broadCurrencyEnd>0&&broadCurrencyEnd<movementEnd&&!hasAmount.test(lines[broadCurrencyEnd-1]))broadCurrencyEnd++;
 }
 const onlyCurrency=new RegExp(String.raw`^\s*${foreignCurrency}\s*$`,'iu');
 const foreignContext=lines.slice(0,movementEnd).some((line,i)=>{
  const heading=line.trim();
  if(rowMatch(heading))return false;
  if(currencyHeading.test(heading))return foreignPattern.test(heading)||!tryUnitPattern.test(heading);
  if(!foreignPattern.test(heading))return false;
  if(onlyCurrency.test(heading)||rowStop.test(heading))return true;
  // Yapı Kredi footer prose can contain ISO words such as "yer". Only apply the broad
  // cue after movements when the line also has the shape of a financial heading.
  return broadCurrencyHeading.test(heading)&&(i<broadCurrencyEnd||
   columnHeading.test(heading)||summaryCurrencyHeading.test(heading)||
   amountHeading.test(heading)||declaredCurrency.test(heading));
 });
 let foreignMovement=false,implicitMovement=false;
 for(let i=0;i<movementEnd;i++){
  if(qnbDue?.continuations.has(i))continue;
  const line=lines[i].trim().replace(/\s+/g,' ');
  const nextLine=i+1<movementEnd?lines[i+1].trim():null;
  const m=matchMovementStart(line);if(!m)continue;
  const d=date(...m.slice(1,4));if(!d)throw Error('Ekstrede geçersiz işlem tarihi var; kısmi kayıt yapılmadı.');
  let body=m[4]||'';
  let legacyBody=rowMatch(legacyLines[i].trim().replace(/\s+/g,' '))?.[4]??body;
  let rawBody=rawLines[i].trim().replace(/^\d{1,2}(?:[/.]\d{1,2}[/.]\d{4}|\s+\S+\s+\d{4})(?:\s+|$)/,'');
  if(!hasAmount.test(body)&&body&&nextLine&&!matchMovementStart(nextLine)&&!rowStop.test(nextLine)&&
     !/(?:^|\s)Siparis\s+(?:Kodu|No)\b/i.test(nextLine)){
   body+=' '+nextLine;legacyBody+=' '+legacyLines[i+1].trim();rawBody+='\n'+rawLines[i+1].trim();i++;
  }
  const tokens=[...body.matchAll(new RegExp(moneyPattern,'g'))],rawTokens=[...rawBody.matchAll(new RegExp(moneyPattern,'g'))];
  if(!tokens.length||!rawTokens.length)throw Error('Tarihli bir işlem satırının tutarı okunamadı; kısmi kayıt yapılmadı.');
  const annotated=annotatedTry(body,pattern,isQ,foreignContext);
  if(!annotated&&isQ&&tokens.length>1){
   const between=body.slice(tokens[0].index+tokens[0][0].length,tokens[1].index);
   if(tokens.length!==2||!/^\s+al(?:is)?v\s+ind\s+$/i.test(between))throw currencyError();
  }
  foreignMovement ||= annotated?.foreign===true;
  implicitMovement ||= annotated===null;
  const index=annotated?tokens.findIndex(token=>token.index===annotated.index):isQ?tokens.length-1:0;
  if(index<0||(annotated&&(tokens.length!==rawTokens.length||tokens[index][0]!==rawTokens[index][0])))throw currencyError();
  const token=tokens[index],rawToken=annotated?rawTokens[index]:isQ?rawTokens.at(-1):rawTokens[0];
  const semanticDesc=body.slice(0,annotated?.start??token.index).trim();
  const tail=body.slice(annotated?.end??token.index+token[0].length);
  let rawStart=rawToken.index,legacyStart;
  if(annotated){
   // Use the same currency rules in each representation and require the same annotation.
   const rawAmount=annotatedTry(rawBody,pattern,isQ,foreignContext);
   const legacyAmount=annotatedTry(legacyBody,pattern,isQ,foreignContext);
   if(rawAmount?.index!==rawToken.index||legacyAmount?.value!==token[0]||
      rawAmount.foreign!==annotated.foreign||legacyAmount.foreign!==annotated.foreign)throw currencyError();
   rawStart=rawAmount.start;
   legacyStart=legacyAmount.start;
  }else{
   const legacyTokens=[...legacyBody.matchAll(new RegExp(moneyPattern,'g'))];
   legacyStart=(isQ?legacyTokens.at(-1):legacyTokens[0])?.index??token.index;
  }
  const oldDesc=legacyBody.slice(0,legacyStart).trim();
  const sourceDesc=maskPaymentIdentifiers(rawBody.slice(0,rawStart).trim());
  const afterAmount=tail.match(/^\s*(\d{1,3}\/\d{1,3})(?:\s|$)/)?.[1];
  const beforeAmount=semanticDesc.match(/\b(\d{1,3}\/\d{1,3})\s*(?:Taksit)?$/i);
  const explicitBefore=beforeAmount&&!/\b(?:REF(?:ERANS)?|SIPARIS(?:\s+KODU)?|NO)\s*[:#-]?\s*$/i.test(semanticDesc.slice(0,beforeAmount.index));
  let inst=afterAmount||(!isQ&&explicitBefore?beforeAmount[1]:'');
  if(inst){const [a,b]=inst.split('/').map(Number);if(!(a>=1&&a<=b&&b<=120))inst='';}
  let desc=displayDescription(isQ?normalizeQnbLabels(sourceDesc):sourceDesc);
  if(inst)desc=desc.replace(inst,'').replace(/\.?\s*Taksit/i,'').trim();
  desc=maskPaymentIdentifiers(desc.replace(/\b\d+\.\s*(?=İndirim)/gi,'').replace(new RegExp('\\s+'+enMoney+'\\s+al(?:is)?v\\s+ind\\b','gi'),' İndirim')).replace(/^\d{8}\s+/,'').slice(0,500)||'İşlem';
  const n=money(token[0]),semantic=clean(desc).toUpperCase();
  const legacyKind=/^ODEME\b|^TESEKKU?R\s+EDERIZ\b/.test(semantic)?'cardPayment':
   n<0||token[0].startsWith('+')||/\b(?:INDIRIM|IADE|IPTAL)\b|\bAL(?:IS)?V\s+IND\b/.test(semantic)?'refund':'expense';
  const damagedPayment=isQ&&qnbDamagedPayment.test(sourceDesc);
  const kind=damagedPayment?'cardPayment':legacyKind;
  if(damagedPayment)desc=sourceDesc.replace(qnbDamagedPayment,'Ödeme - Teşekkür Ederiz').slice(0,500);
  const key=JSON.stringify([bank,period,d,legacyDescription(oldDesc,inst),n,inst]),count=(occurrences.get(key)||0)+1;occurrences.set(key,count);
  if(privateIdentities){
   // Canonicalize separators in place and keep each identifier in its original position.
   const untagged=oldDesc.replaceAll('\0','\uFFFD');
   const privateDesc=replacePaymentIdentifiers(untagged,digits=>'\0a'+digits+'z\0');
   if(privateDesc!==untagged)privateIdentities.set(rows.length,[bank,period,d,legacyKind,n,inst,privateDesc.replace(/\s+/g,' ').trim()]);
  }
  rows.push({date:d,period,desc,sourceDesc,amount:Math.abs(n),kind,category:kind==='cardPayment'?'Kart ödemesi':categorize(desc),installment:inst,importKey:key+'|'+count});
 }
 if(!rows.length)throw Error('İşlem satırları okunamadı. Metin içeren banka PDF’i seç.');
 if(foreignMovement&&implicitMovement)throw currencyError();
 const requireTry=foreignContext||foreignMovement;
 const table=isQ?qnbSummaryTables(qnbHeaderLines(lines),requireTry):null;
 const summaryText=table?.text??t;
 const headerPattern=isQ?qnbSummaryNumber:pattern;
 const previous=mergedQnbHeader(table?.previous,headerAmount(summaryText,isQ?previousLabels+'|'+qnbCarryover:previousLabels,headerPattern,isQ,requireTry));
 const statement=mergedQnbHeader(table?.statement,headerAmount(summaryText,debtLabels,headerPattern,isQ,requireTry));
 const due=isQ?qnbDue.date:findDate(t,dueLabel);
 const totals={expenses:0,payments:0,refunds:0},missing=[],reasons=[];
 for(const r of rows){
  const field=r.kind==='expense'?'expenses':r.kind==='cardPayment'?'payments':'refunds';
  totals[field]=addCents(totals[field],r.amount);
 }
 for(const [field,header,label] of [['previousDebt',previous,'Önceki dönem borcu'],['statementDebt',statement,'Dönem borcu']]){
  if(header.value===null){missing.push(field);reasons.push(label+' '+(header.present?'okunamadı.':'başlığı bulunamadı.'));}
 }
 const expectedDebt=previous.value===null?null:addCents(addCents(addCents(previous.value,totals.expenses),-totals.payments),-totals.refunds),difference=expectedDebt===null||statement.value===null?null:addCents(statement.value,-expectedDebt),status=missing.length?'unverified':difference===0?'verified':'mismatch';
 if(status==='mismatch')reasons.push('İşlemler ekstre borcuyla uyuşmuyor. Kayıt yapılamaz.');
 if(!due)reasons.push('Son ödeme tarihi '+(new RegExp(dueLabel,'i').test(t)?'okunamadı.':'başlığı bulunamadı.'));
 const reconciliation={status,previousDebt:previous.value,statementDebt:statement.value,expectedDebt,difference,missing,totals,reasons};
 return {bank,period,cut,due,debt:statement.value,rows:maskPdfRows(rows),reconciliation,warning:status==='unverified'?'Ekstre toplamı tam doğrulanamadı. '+reasons.join(' '):status==='mismatch'?reasons[0]:''};
}

export async function parseStatementWithIdentity(text,loadKey){
 const identities=new Map(),statement=parseStatementRows(text,identities);
 if(!identities.size)return statement;
 const key=await loadKey();
 const tagged=await Promise.all([...identities].map(async ([index,identity])=>[index,await signPdfIdentity(key,identity)]));
 const occurrences=new Map();
 for(const [index,tag] of tagged){
  const count=(occurrences.get(tag)??0)+1;
  occurrences.set(tag,count);
  statement.rows[index].importKey=tag+'|'+count;
 }
 return statement;
}
