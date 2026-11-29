import * as C from './core.mjs';
import {paymentRows,periodFigures} from './wallet.mjs';

const amountFields = [
  'income', 'spent', 'refunds', 'netExpense', 'margin', 'cashIn', 'cashOut',
  'cardPayments', 'cardCashPayments', 'cardSpent', 'transfers',
];
const byGrossExpense = (a, b) => C.compareCents(b.spent, a.spent);

function calendarMonths(endMonth, months) {
  if (typeof endMonth !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(endMonth)) {
    throw Error('Geçerli bir rapor ayı seç.');
  }
  if (!Number.isSafeInteger(months) || months < 1) throw Error('Geçerli bir rapor aralığı seç.');
  const [year, month] = endMonth.split('-').map(Number);
  const first = year * 12 + month - 1 - months;
  if (first < 0) throw Error('Geçerli bir rapor aralığı seç.');
  // Include the month immediately before the displayed range for the first delta.
  return Array.from({length: months + 1}, (_, index) => {
    const ordinal = first + index;
    const bucketYear = String(Math.floor(ordinal / 12)).padStart(4, '0');
    const bucketMonth = String(ordinal % 12 + 1).padStart(2, '0');
    return `${bucketYear}-${bucketMonth}`;
  });
}

export function advancedReports(state, endMonth, {months = 6, accountId = ''} = {}) {
  const account = state.accounts.find(account => account.id === accountId);
  if (accountId && !account) throw Error('Hesap bulunamadı.');

  const [baseline, ...rows] = calendarMonths(endMonth, months).map(month => {
    const figures = periodFigures(state, month, account);
    const amounts = Object.fromEntries(amountFields.map(field => [field, figures[field]]));
    return {
      month,
      ...amounts,
      incomeByCategory: figures.incomeByCategory,
      categoryBreakdown: figures.categoryBreakdown.sort(byGrossExpense),
    };
  });
  const totals = Object.fromEntries(amountFields.map(field => [field, 0]));
  const categoryTotals = new Map();
  let prior = baseline;
  for (const row of rows) {
    row.changes = Object.fromEntries(amountFields.map(field => [field, C.addCents(row[field], -prior[field])]));
    prior = row;
    for (const field of amountFields) totals[field] = C.addCents(totals[field], row[field]);
    for (const {name, spent, refunds} of row.categoryBreakdown) {
      const category = categoryTotals.get(name) ?? {name, spent: 0, refunds: 0};
      category.spent = C.addCents(category.spent, spent);
      category.refunds = C.addCents(category.refunds, refunds);
      categoryTotals.set(name, category);
    }
  }
  const categories = [...categoryTotals.values()]
    .map(category => ({...category, net: C.addCents(category.spent, -category.refunds)}))
    .sort(byGrossExpense);
  const current = rows.at(-1);
  const previous = rows.at(-2) ?? baseline;
  return {months: rows, totals, current, previous, changes: current.changes, categories};
}

export function statementCycle(state,period,accountId) {
  if(!state.accounts.some(account=>account.id===accountId&&account.type==='card'))return null;
  const statements=state.statements.filter(statement=>statement.account===accountId);
  const current=statements.filter(statement=>statement.period===period&&statement.cut.slice(0,7)===period);
  if(current.length!==1)return null;
  const [statement]=current;
  const previous=statements.filter(row=>row.cut<statement.cut&&row.reconciliationStatus!=='mismatch')
    .sort((a,b)=>b.cut.localeCompare(a.cut))[0];
  const previousCut=previous&&C.nextMonth(previous.cut).slice(0,7)===period?previous.cut:null;
  const rows=[];
  let spent=0,refunds=0,unresolved=0;
  if(statement.reconciliationStatus!=='mismatch'){
    const byId=new Map(state.transactions.map(row=>[row.id,row]));
    const seen=new Set();
    for(const source of state.transactions){
      if(source.statement!==statement.id||source.account!==accountId||C.sourceOf(source)!=='pdf'||
         !['expense','refund'].includes(source.kind))continue;
      const row=source.linkedTo?byId.get(source.linkedTo):source;
      if(source.matchStatus==='pending'||!row||!C.effective(row)||row.account!==accountId||
         row.kind!==source.kind||row.amount!==source.amount){
        unresolved++;
        continue;
      }
      if(seen.has(row.id))continue;
      seen.add(row.id);
      // Preserve the bank's source date and installment in this read-only projection.
      rows.push(row===source?row:{...row,date:source.date,installment:source.installment});
      if(source.kind==='expense')spent=C.addCents(spent,source.amount);
      else refunds=C.addCents(refunds,source.amount);
    }
  }
  return {statement,previousCut,rows,spent,refunds,net:C.addCents(spent,-refunds),unresolved};
}

export function reportRows(state, periods, {accountId = '', category} = {}) {
  const months = new Set(periods);
  const calendarRows = [...months].flatMap(period => C.rowsForPeriod(state, period));
  if (category !== undefined) {
    return calendarRows.filter(row => !accountId || row.account === accountId)
      .map(row => C.expenseCategoryRow(state,row,category)).filter(Boolean);
  }
  const account=state.accounts.find(account=>account.id===accountId);
  const bankAccount=account?.type==='card'?undefined:account?.id;
  // The unfiltered cash-flow drilldown includes each leg in the month it was recorded.
  const rows = [
    ...calendarRows.filter(row => row.kind !== 'payment' && row.kind !== 'cardPayment'),
    ...paymentRows(state,C.today(),{bankAccount,includeBankMovements:!accountId})
      .filter(row => months.has(row.date.slice(0,7))),
  ];
  return rows.filter(row => {
    const belongsToAccount = !accountId || row.account === accountId;
    return belongsToAccount || (row.target === accountId && (row.kind === 'transfer' || row.kind === 'payment'));
  });
}
