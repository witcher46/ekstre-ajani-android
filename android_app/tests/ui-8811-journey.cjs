const assert=require('node:assert/strict');
const openRoute=require('./journey-navigation.cjs');

async function checkPanels(page){
  const dialog=page.locator('#modal');
  const more=page.locator('#more');
  const quick=page.locator('#quick-add');
  const read=()=>page.evaluate(()=>localStorage.getItem('ekstre-android-v1'));
  const before=await read();
  const outside=()=>dialog.evaluate(node=>{
    const r=node.getBoundingClientRect();
    const points=[[4,4],[4,innerHeight-4],[innerWidth-4,4]];
    const point=points.find(([x,y])=>x<r.left||x>=r.right||y<r.top||y>=r.bottom);
    if(!point)throw Error('Dialog has no exposed backdrop in the synthetic viewport');
    return {x:point[0],y:point[1]};
  });
  const tapOutside=async()=>{const {x,y}=await outside();await page.touchscreen.tap(x,y);};
  const closed=()=>dialog.waitFor({state:'hidden',timeout:1600});

  const nav=page.locator('#nav [data-page=reports]');
  const r=await nav.boundingBox();
  const underneath={x:r.x+r.width/2,y:r.y+r.height/2};
  await more.tap();
  await dialog.waitFor();
  const boundary=await dialog.boundingBox();
  await page.touchscreen.tap(boundary.x+12,boundary.y+12);
  assert.equal(await dialog.isVisible(),true,'empty area inside the actual panel is not backdrop');
  await page.mouse.move(boundary.x+12,boundary.y+32);
  await page.mouse.down();
  await page.mouse.move(underneath.x,underneath.y,{steps:5});
  await page.mouse.up();
  assert.equal(await dialog.isVisible(),true,'dragging from the panel onto the backdrop does not dismiss');
  const touch=await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[underneath]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:underneath.x-72,y:underneath.y}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.equal(await dialog.isVisible(),true,'a backdrop touch gesture does not dismiss');
  await touch.detach();
  await page.touchscreen.tap(underneath.x,underneath.y);
  await closed();
  assert.equal(await more.evaluate(node=>document.activeElement===node),true);
  assert.equal(await nav.getAttribute('aria-current'),null,'backdrop tap never reaches the report tab beneath');
  await page.touchscreen.tap(underneath.x,underneath.y);
  assert.equal(await nav.getAttribute('aria-current'),null,'a repeated backdrop tap does not activate the revealed tab');

  await more.tap();
  assert.equal(await page.evaluate(()=>window.handleBack()),true);
  await closed();
  assert.equal(await more.evaluate(node=>document.activeElement===node),true);

  await quick.tap();
  await tapOutside();
  await closed();
  assert.equal(await quick.evaluate(node=>document.activeElement===node),true);
  await quick.tap();
  const expense=dialog.getByRole('button',{name:'Gider',exact:true});
  await expense.tap();
  await dialog.getByRole('heading',{name:'Gider ekle'}).waitFor();
  await tapOutside();
  await closed();
  assert.equal(await quick.evaluate(node=>document.activeElement===node),true);

  await quick.tap();
  await expense.tap();
  await dialog.getByLabel('Açıklama',{exact:true}).fill('Sentetik taslak');
  await tapOutside();
  assert.equal(await dialog.getByLabel('Açıklama',{exact:true}).inputValue(),'Sentetik taslak');
  assert.equal(await page.evaluate(()=>window.handleBack()),true);
  await closed();

  await quick.tap();
  await dialog.getByRole('button',{name:/Kart Borcu Ödemesi/i}).tap();
  await dialog.getByRole('heading',{name:/Kart ödemesi kaydet/i}).waitFor();
  await tapOutside();
  assert.equal(await dialog.isVisible(),true,'financial payment forms require intentional dismissal');
  await page.evaluate(()=>window.handleBack());
  await closed();

  const backup=JSON.parse(before);
  await page.locator('#settings').tap();
  await page.locator('#backup-file').setInputFiles({
    name:'synthetic-wallet.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup)),
  });
  await dialog.getByRole('heading',{name:'JSON yedeğini incele'}).waitFor();
  await tapOutside();
  assert.equal(await dialog.isVisible(),true,'backup overwrite keeps its explicit confirmation gate');
  assert.equal(await read(),before);
  await page.evaluate(()=>window.handleBack());
  console.log('Safe backdrop dismissal, drag, double tap, Back, focus and protected forms passed');
}

async function checkChart(page){
  await openRoute(page,'reports');
  const input=page.getByLabel('Seçili ay',{exact:true});
  const account=page.getByLabel('Rapor hesabı',{exact:true});
  const range=page.getByLabel('Rapor aralığı',{exact:true});
  await account.selectOption('synthetic-card');
  await range.selectOption('12');
  const trend=page.getByRole('region',{name:'Aylık değişim'});
  const month=value=>trend.locator('[data-trend-month="'+value+'"]').getByRole('button');
  const scroller=trend.locator('.report-chart-scroll');
  const bringIntoView=control=>control.evaluate(node=>node.scrollIntoView({block:'center',inline:'center'}));
  const touchVisible=async control=>{
    const point=await control.evaluate(node=>{
      const r=node.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      if(!node.contains(document.elementFromPoint(x,y)))throw Error('Chart control is obscured after scrolling');
      return {x,y};
    });
    await page.touchscreen.tap(point.x,point.y);
  };
  const touch=async control=>{await bringIntoView(control);await touchVisible(control);};
  const oct=month('2026-10');
  const octoberLabel=oct.getByText('Eki',{exact:true});
  await bringIntoView(octoberLabel);
  const scrollBefore=await scroller.evaluate(node=>node.scrollLeft);
  await touchVisible(octoberLabel);
  await page.waitForFunction(()=>document.getElementById('period').value==='2026-10');
  assert.equal(await scroller.evaluate(node=>node.scrollLeft),scrollBefore);
  assert.equal(await input.inputValue(),'2026-10');
  assert.equal(await oct.getAttribute('aria-current'),'date');
  assert.equal(await range.inputValue(),'12');
  assert.equal(await account.inputValue(),'synthetic-card');
  await page.getByRole('heading',{name:/Gelir ve gider · Ekim 2026/i}).waitFor();
  const rows=await trend.locator('.report-chart-scroll').evaluate(node=>[node.scrollLeft,node.scrollWidth,node.clientWidth]);
  assert(rows[0]>0&&rows[1]>rows[2],'the graph still has independent horizontal scrolling');
  const empty=month('2026-08');
  const bounds=await empty.boundingBox();
  assert(bounds.width>=48&&bounds.height>=48,'chart months are touch-sized');
  await empty.focus();
  await page.keyboard.press('Enter');
  assert.equal(await input.inputValue(),'2026-08');
  assert.equal(await empty.getAttribute('aria-current'),'date');
  assert.equal(await empty.evaluate(node=>node===document.activeElement),true);
  assert.equal(await trend.locator('[aria-current=date]').count(),1);
  assert.match(await empty.innerText(),/Kayıt yok/);
  await page.getByText('Seçili ayda bu kapsamda gider veya iade kaydı yok.').waitFor();
  await touch(oct.locator('.report-column-positive'));
  await page.waitForFunction(()=>document.getElementById('period').value==='2026-10');
  await touch(page.locator('[data-report-category]').first());
  const category=await page.locator('main h1').textContent();
  await touch(month('2026-08'));
  await page.waitForFunction(()=>document.getElementById('period').value==='2026-08');
  assert.equal(await page.locator('main h1').textContent(),category);
  assert.equal(await input.inputValue(),'2026-08');
  assert.equal(await range.inputValue(),'12');
  assert.equal(await account.inputValue(),'synthetic-card');
  await bringIntoView(scroller);
  await scroller.evaluate(node=>{node.scrollLeft=0;});
  const chart=await scroller.boundingBox();
  const y=chart.y+chart.height/2;
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:chart.x+chart.width*.8,y}]});
  for(const fraction of [.65,.5,.35,.2]){
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:chart.x+chart.width*fraction,y}]});
  }
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await cdp.detach();
  await page.waitForFunction(()=>document.querySelector('.report-chart-scroll').scrollLeft>0);
  assert.equal(await input.inputValue(),'2026-08','swiping horizontally does not select another month');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  console.log('First chart handles month labels, columns, keyboard and preserved report filters');
}

async function checkStatementCycle(page,scale){
  await page.evaluate(async()=>{
    const C=await import('/core.mjs');
    const {parseStatement}=await import('/parser.mjs');
    const wallet={...C.empty(),accounts:[
      {id:'card',name:'Sentetik kart',type:'card',opening:0},
      {id:'other',name:'Sentetik ikinci kart',type:'card',opening:0},
    ]};
    const pdf=(base,account,cut,lines)=>C.importStatement(base,parseStatement([
      'QNB','Hesap Kesim Tarihi: '+cut,...lines,
    ].join('\n')),account);
    let state=pdf(wallet,'card','07/10/2026',['05/10/2026 SENTETIK DEVRILEN 11.00']);
    state=pdf(state,'card','05/11/2026',[
      '31/10/2026 SENTETIK DONEM BASI 40.00','01/11/2026 SENTETIK ILK GUN 20.00',
      '02/11/2026 SENTETIK IADE -5.00','05/11/2026 SENTETIK SON GUN 10.00',
      '05/11/2026 ODEME TESEKKUR -8.00',
    ]);
    state=pdf(state,'card','09/12/2026',['06/11/2026 SENTETIK SONRA 50.00']);
    state=pdf(state,'other','12/11/2026',['06/11/2026 SENTETIK BASKA 10.00']);
    localStorage.setItem('ekstre-android-v1',C.backupText(state));
  });
  // The fixture is written after first load so it can use the same import path as the app.
  await page.reload();
  await page.evaluate(scale=>{document.documentElement.style.fontSize=scale+'%';},scale);
  await openRoute(page,'reports');
  const account=page.getByLabel('Rapor hesabı',{exact:true});
  await account.selectOption('card');
  const monthly=page.getByRole('region',{name:'Seçili ayın net gideri'});
  assert.match(await monthly.innerText(),/Takvim ayı[\s\S]*₺75,00/);
  const cycle=page.getByRole('region',{name:'Ekstre döngüsü'});
  assert.match(await cycle.innerText(),/2026-10-07[\s\S]*2026-11-05/);
  assert.match(await cycle.innerText(),/₺65,00/);
  await cycle.getByText('Belgeye bağlı hareketler',{exact:false}).click();
  assert.match(await cycle.innerText(),/SENTETIK DONEM BASI[\s\S]*2026-10-31/);
  assert.match(await cycle.innerText(),/SENTETIK ILK GUN[\s\S]*2026-11-01/);
  assert.doesNotMatch(await cycle.innerText(),/SENTETIK SONRA|ODEME TESEKKUR/);
  await account.selectOption('other');
  assert.match(await cycle.innerText(),/2026-11-12/);
  assert.match(await cycle.innerText(),/Döngü başlangıcı bilinmiyor/);
  assert.doesNotMatch(await cycle.innerText(),/2026-10-07|2026-11-05/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  console.log('Report cycle keeps month totals distinct and shows exact cut dates from the selected card');
}

module.exports=async function checkUi8811(browser,serveWallet,only){
  const wallet=require('./fixtures/android-0.2.0.json');
  for(const [name,check,width,scale] of [['panels',checkPanels,390,100],
    ['chart',checkChart,390,100],['chart',checkChart,320,200],
    ['cycle',checkStatementCycle,390,100],['cycle',checkStatementCycle,320,200]]){
    if(only&&name!==only)continue;
    const page=await browser.newPage({viewport:{width,height:844},locale:'tr-TR',hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    try{
      page.setDefaultTimeout(5000);
      await serveWallet(page);
      await page.addInitScript(wallet=>{
        if(!localStorage.getItem('ekstre-android-v1'))localStorage.setItem('ekstre-android-v1',JSON.stringify(wallet));
      },wallet);
      await page.goto('https://wallet.test/');
      await page.evaluate(scale=>{document.documentElement.style.fontSize=scale+'%';},scale);
      await check(page,scale);
    }finally{await page.close();}
  }
};
