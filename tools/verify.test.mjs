import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {verify,get,collect} from './tpex-cache.mjs';
test('retry when the response stalls after HTTP 200, stop for access or rate limits',async t=>{
  t.mock.method(console,'warn',()=>{});
  t.mock.method(console,'log',()=>{});
  let calls=0;
  const curl=async()=>{if(++calls===1)throw new Error('timeout');return {stdout:'complete200'}};
  const stalled=async()=>({status:200,text:async()=>{throw new DOMException('timeout','TimeoutError')}});
  const pause=async()=>{};
  assert.equal(await get('https://test.invalid/',0,curl,stalled,pause),'complete');
  assert.equal(calls,2);
  for(const status of [401,403,429]){
    let seen=0;
    await assert.rejects(get('https://test.invalid/',1,async()=>{seen++;return {stdout:String(status)}},stalled,pause));
    assert.equal(seen,1);
  }
});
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
test('recover only the last expected session overnight and over weekends, preserving its date',()=>{
  const wed=data('1151216'),fri=data('1151218');
  const at=(rows,time)=>verify(rows.json,rows.csv,Date.parse(time+'+08:00'))?.day;
  assert.equal(at(wed,'2026-12-17T00:37:00'),'2026-12-16');
  assert.equal(at(wed,'2026-12-17T13:59:59'),'2026-12-16');
  assert.equal(at(wed,'2026-12-17T14:00:00'),undefined);
  for(const t of ['2026-12-19T08:37:00','2026-12-20T16:00:00','2026-12-21T12:37:00'])
    assert.equal(at(fri,t),'2026-12-18');
  assert.equal(at(fri,'2026-12-21T14:01:00'),undefined);
  assert.throws(()=>at(fri,'2026-12-17T23:59:00'));
});
test('one run after the close waits until both feeds show the session',async t=>{
  t.mock.method(console,'warn',()=>{});
  t.mock.method(console,'log',()=>{});
  const old=data('1151216'),today=data(),text=(j,c)=>[JSON.stringify(j.json),c.csv];
  const run=async(start,steps)=>{
    let ms=Date.parse(start+'+08:00'),reads=0,waits=0;
    const read=async()=>{const s=steps[Math.min(reads++,steps.length-1)];if(s instanceof Error)throw s;return s};
    const out=await collect(read,{now:()=>ms,pause:async w=>{waits++;ms+=w}}).catch(e=>e);
    return {day:out?.day,failed:out instanceof Error,reads,waits};
  };
  // 14:26: JSON already shows today, CSV still shows yesterday. Then CSV catches up.
  assert.deepEqual(await run('2026-12-17T14:26:00',[text(today,old),text(old,old),new Error('OpenAPI unavailable'),text(today,today)]),
    {day,failed:false,reads:4,waits:3});
  // A holiday: matching feeds with an earlier day. Stop waiting at 17:00 without an error.
  assert.deepEqual(await run('2026-12-17T16:45:00',[text(old,old)]),{day:undefined,failed:false,reads:3,waits:2});
  assert.deepEqual(await run('2026-12-17T18:37:00',[text(old,old)]),{day:undefined,failed:false,reads:1,waits:0});
  // Feeds that never agree end as a visible failure within the limit and publish nothing.
  const stuck=await run('2026-12-17T14:07:00',[text(today,old)]);
  assert.equal(stuck.failed,true);assert.equal(stuck.day,undefined);assert.ok(stuck.waits<=15);
  // Overnight and before the close there is nothing to wait for.
  assert.deepEqual(await run('2026-12-17T08:37:00',[text(old,old)]),{day:'2026-12-16',failed:false,reads:1,waits:0});
  assert.deepEqual(await run('2026-12-17T08:37:00',[text(today,old)]),{day:undefined,failed:true,reads:1,waits:0});
});
