import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {verify} from './tpex-cache.mjs';
const day='2026-12-17',now=Date.parse(day+'T07:30:00Z');
const header='資料日期,代號,名稱,收盤,漲跌,開盤,最高,最低,成交股數,成交金額,成交筆數,最後買價,最後賣價,發行股數,次日漲停價,次日跌停價';
function data(date='1151217') {
  const json=Array.from({length:900},(_,i)=>({
    Date:date,SecuritiesCompanyCode:i===0?'6488':i===1?'00411A':String(7000+i),CompanyName:'測試'+i,
    Open:i===2?'----':'531',Close:i===2?'----':'533'
  }));
  const csv=[header,...json.map(r=>[r.Date,r.SecuritiesCompanyCode,r.CompanyName,r.Close,'2',r.Open,...Array(10).fill('0')].map(s=>'"'+s+'"').join(','))].join('\r\n');
  return {json,csv};
}
test('producer requires full, matching official CSV + JSON data, current market close, no extraneous fields',()=>{
  const {json,csv}=data();
  const out=verify(json,csv,now),prior=data('1151216');
  assert.equal(out.day,day); assert.equal(out.count,900);
  assert.deepEqual(out.quotes['00411A'],[531,533,'測試1']);
  assert.deepEqual(out.quotes['7002'],[0,0,'測試2']);
  assert.equal(out.digest,crypto.createHash('sha256').update(JSON.stringify(out.quotes)).digest('hex'));
  assert.equal(verify(prior.json,prior.csv,now),null);
  assert.equal(verify(json,csv,Date.parse(day+'T05:59:00Z')),null);
  assert.throws(()=>verify(json,csv.replace('"531"','"530"'),now));
  assert.throws(()=>verify(json,csv.replace('"1151217"','"1151216"'),now));
  assert.throws(()=>verify(json.slice(0,700),csv,now));
  assert.throws(()=>verify(json,csv.slice(0,-4),now));
  assert.throws(()=>verify(json.map(r=>({...r,Open:'n/a'})),csv,now));
  assert.throws(()=>verify(json.map(r=>({...r,SecuritiesCompanyCode:'6488'})),csv,now));
});
