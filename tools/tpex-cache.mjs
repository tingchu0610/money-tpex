// No app code, credentials or portfolio input. Only publish the same full-market
// close found in both of TPEx's public daily feeds. Node 22+.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const feeds = [
  'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes',
  'https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php?l=zh-tw&se=EW&o=data'
];
const header = '資料日期,代號,名稱,收盤,漲跌,開盤,最高,最低,成交股數,成交金額,成交筆數,最後買價,最後賣價,發行股數,次日漲停價,次日跌停價';

function csvRows(text) {
  const [line,...rows] = text.trim().split(/\r?\n/);
  assert.equal(line,header,'Unexpected TPEx CSV header');
  return rows.map(row=>{
    const cells = row.match(/"(?:[^"]|"")*"/g);
    assert(cells && cells.length===16 && cells.join(',')===row,'Invalid TPEx CSV row');
    const [Date,SecuritiesCompanyCode,CompanyName,Close,,Open]=cells.map(s=>s.slice(1,-1).replaceAll('""','"'));
    return {Date,SecuritiesCompanyCode,CompanyName,Close,Open};
  });
}
function price(s) {
  if (s==='----') return 0;
  assert(/^\d{1,6}(?:\.\d{1,6})?$/.test(s) && Number(s)>0,'Invalid price');
  return Number(s);
}
function compact(rows) {
  assert(Array.isArray(rows) && rows.length>=800 && rows.length<=5000,'Unexpected TPEx market size');
  const date=rows[0].Date, quotes={};
  assert(/^\d{7}$/.test(date),'Expected ROC date');
  const day=String(Number(date.slice(0,3))+1911)+'-'+date.slice(3,5)+'-'+date.slice(5);
  const ms=Date.parse(day+'T00:00:00Z');
  assert(Number.isFinite(ms)&&new Date(ms).toISOString().startsWith(day)&&![0,6].includes(new Date(ms).getUTCDay()),'Invalid trading date');
  let traded=0;
  for (const row of rows) {
    const code=row.SecuritiesCompanyCode, name=row.CompanyName.trim();
    assert(row.Date===date && typeof code==='string' && /^\d{4}[0-9A-Z]{0,2}$/.test(code) && !quotes[code],'Invalid or duplicate symbol/date');
    assert(name && name.length<=30 && !/[<>\x00-\x1f]/.test(name),'Invalid security name');
    const o=price(row.Open),c=price(row.Close);
    assert(Boolean(o)===Boolean(c),'Incomplete opening/closing pair');
    if (c) traded++;
    quotes[code]=[o,c,name];
  }
  assert(traded>=rows.length*.7,'Insufficient traded symbols');
  return {day,quotes};
}
export function verify(json,csv,now=Date.now()) {
  const {day,quotes}=compact(json);
  assert.deepEqual(compact(csvRows(csv)),{day,quotes},'TPEx daily feeds disagree');
  const here=new Date(now+8*3600_000).toISOString();
  assert(day<=here.slice(0,10),'Future date');
  // Before publication, the previous weekday is still the expected session.
  // Never re-label a prior day's data with the time of the retry.
  const target=new Date(here.slice(0,10)+'T12:00:00Z');
  if(here.slice(11,16)<'14:00')target.setUTCDate(target.getUTCDate()-1);
  while([0,6].includes(target.getUTCDay()))target.setUTCDate(target.getUTCDate()-1);
  if(day!==target.toISOString().slice(0,10))return null;
  const digest=createHash('sha256').update(JSON.stringify(quotes)).digest('hex');
  return {v:1,market:'TWO',day,source:'TPEx',dataset:'https://data.gov.tw/dataset/11371',
    license:'https://data.gov.tw/license',credit:day.slice(0,4)+' 年證券櫃檯買賣中心上櫃股票收盤行情，依政府資料開放授權條款第 1 版利用。僅保留代號、名稱、開盤及收盤價，未成交以 0 表示。',
    count:json.length,digest,quotes};
}
const exec=promisify(execFile);
// A successful HTTP status does not guarantee that the whole body arrived.
export async function get(url,index,run=exec,request=fetch,pause=delay) {
  const kind=index?'CSV':'OpenAPI',accept=index?'text/csv, */*':'application/json';
  for (const [attempt,wait] of [0,2500,8000,15000].entries()) {
    if (wait) await pause(wait);
    const seconds=[25,30,40,45][attempt];
    const via=attempt===1?'fetch':'curl';
    let status=0;
    try {
      let text;
      if (via==='curl') {
        // Use the runner's HTTPS client without user config, redirects or credentials.
        const {stdout}=await run('curl',['--disable','--ipv4','--http1.1','--proto','=https',
          '--silent','--show-error','--connect-timeout','15','--max-time',String(seconds),
          '--header','Accept: '+accept,'--write-out','%{http_code}',url],
          {encoding:'utf8',maxBuffer:4_000_000,timeout:seconds*1000+2000});
        status=Number(stdout.slice(-3));
        text=stdout.slice(0,-3);
      } else {
        const r=await request(url,{headers:{Accept:accept},redirect:'error',signal:AbortSignal.timeout(seconds*1000)});
        status=r.status;
        text=await r.text();
      }
      assert(status===200,'HTTP '+status);
      assert(text.length>0 && text.length<4_000_000,'Unexpected response size');
      console.log(kind,via,'HTTP 200',text.length,'characters');
      return text;
    } catch(e) {
      const cause=status&&status!==200?'HTTP '+status:String(e.cause?.code||e.code||e.name);
      console.warn(kind,via,'attempt',attempt+1,cause);
      if (status && status!==200 && status<500 && status!==408)break;
    }
  }
  throw Error(kind+' unavailable');
}
// GitHub may delay or drop scheduled runs, and the two feeds change a few minutes apart.
// One run after the close keeps checking until both show today's session, so a single
// trigger is enough. From 17:00, matching feeds that still show an earlier day mean a holiday.
export async function collect(read,{now=Date.now,pause=delay,wait=600_000,limit=9_000_000}={}) {
  const start=now();
  for (;;) {
    let failure=null;
    try {
      const [raw,csv]=await read();
      const result=verify(JSON.parse(raw),csv,now());
      if (result) return result;
      console.log('No matching close for today yet. Retaining the last verified date.');
    } catch(e) {
      failure=Error('TPEx cache validation failed: '+String(e.message).slice(0,120));
      console.warn(failure.message);
    }
    const here=new Date(now()+8*3600_000),clock=here.toISOString().slice(11,16);
    const open=![0,6].includes(here.getUTCDay()) && clock>='14:00' && (clock<'17:00' || failure);
    if (!open || now()-start+wait>limit) {
      if (failure) throw failure;
      return null;
    }
    await pause(wait);
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result=await collect(()=>Promise.all(feeds.map((url,index)=>get(url,index))));
    if (result) {
      await writeFile('tpex.json',JSON.stringify(result)+'\n',{flag:'wx'});
      console.log('Verified TPEx',result.day,result.count,result.digest);
    }
  } catch(e) {
    console.error(e.message);
    process.exitCode=1;
  }
}
