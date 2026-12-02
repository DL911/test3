(function(root){
'use strict';
const S=root.LotteryRecognitionOdds,E=root.LedgerEngine,L=root.LedgerLearning;
const key=s=>s.trim().replace(/\s+/g,' ').replace(/，/g,',');
const markers=/福彩3D|福彩|3[Dd]|体彩|排列三|排三|福|体|排/g;
const unsafe=/撤|取消|不要|改成|照旧|加单|同上/;
const numericTokens=s=>s.trim().split(/[\s,，.。;；、/]+/).filter(Boolean);
const dateLine=/^\d{4}(?:年\d{1,2}月\d{1,2}日|[-/]\d{1,2}[-/]\d{1,2})\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?$/;
const senderLine=s=>/^[\u4e00-\u9fffA-Za-z_]{1,24}$/.test(s)&&!/福彩|体彩|排列|排三|直选|组选|组三|组六|和值|定位|全包|^福$|^体$|^排$|^直$|^组$/.test(s);
function chatMessages(raw){
  const lines=[];let offset=0;
  for(const line of raw.split('\n')){lines.push({text:line.trim(),offset});offset+=line.length+1}
  const starts=[];
  for(let i=0;i<lines.length;i++)if(dateLine.test(lines[i].text)){
    let previous=i-1;while(previous>=0&&!lines[previous].text)previous--;
    starts.push(previous>=0&&senderLine(lines[previous].text)?lines[previous].offset:lines[i].offset);
  }
  if(starts.length<2)return [raw];
  if(raw.slice(0,starts[0]).trim())starts.unshift(0);
  return starts.map((start,i)=>raw.slice(start,starts[i+1]??raw.length).trim()).filter(Boolean);
}
function metadata(raw){
  const lines=raw.split('\n');let count=0;
  if(dateLine.test(lines[0]?.trim()||''))count=1;
  else if(senderLine(lines[0]?.trim()||'')&&dateLine.test(lines[1]?.trim()||''))count=2;
  const length=lines.slice(0,count).reduce((n,line)=>n+line.length+1,0);
  return {prefix:raw.slice(0,length),body:raw.slice(length)};
}
const moneyPattern='(?:\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千万]+)';
const moneyUnit='(?:元|员|块钱|块|倍)?';
function moneyValue(value){
  if(/^\d+(?:\.\d+)?$/.test(value))return Number(value);
  if(!/^[零〇一二两三四五六七八九十百千万]+$/.test(value))return NaN;
  // Colloquial 一百二 is ambiguous between 102 and 120; require explicit 零/十.
  if(/[百千万][一二两三四五六七八九]$/.test(value))return NaN;
  const digits={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9},units={十:10,百:100,千:1000,万:10000};
  let total=0,section=0,number=0;
  for(const c of value){if(Object.hasOwn(digits,c)){number=digits[c];continue}const unit=units[c];if(unit===10000){total+=(section+number)*unit;section=0;number=0}else{section+=(number||1)*unit;number=0}}
  const result=total+section+number;
  function sectionName(n){let text='',zero=false;for(const [unit,label]of [[1000,'千'],[100,'百'],[10,'十'],[1,'']]){const digit=Math.floor(n/unit)%10;if(digit){if(zero)text+='零';text+='零一二三四五六七八九'[digit]+label;zero=false}else if(text&&n%unit)zero=true}return text}
  const high=Math.floor(result/10000),low=result%10000;
  const canonical=(high?sectionName(high)+'万'+(low?(low<1000?'零':'')+sectionName(low):''):sectionName(low)||'零').replace(/^一十/,'十');
  return canonical===value.replace(/两/g,'二').replace(/〇/g,'零').replace(/^一十/,'十')?result:NaN;
}
function clean(raw){
  const lines=raw.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const date=dateLine;
  if(lines.length>1&&date.test(lines[1])&&/^[\u4e00-\u9fffA-Za-z_]{1,24}$/.test(lines[0]))lines.shift();
  if(lines.length&&date.test(lines[0]))lines.shift();
  return lines.join('\n').replace(/＊/g,'*').replace(/[➕＋]/g,'+').replace(/[…—－]+/g,' ').replace(/二码/g,'两码').replace(/块钱|员/g,'元');
}
function candidate(raw,entries,settings){
  return S.normalizeModelResult({segments:[{raw,question:'',entries}]},raw,{settings}).map(e=>({...e,source:'offline'}));
}
function pending(raw,reason='这段写法暂未收录。请写出明确的号码、玩法和金额，或选择玩法补充。',game='3D'){
  return [{raw,game,play:'',numbers:[],amount:0,pos:'',includeBomb:false,rate:0,status:'pending',reason,source:'offline',suggestedEntries:[]}];
}
function groupPlay(number,kind='group'){
  if(kind==='direct')return 'direct';
  if(kind==='g3')return 'g3_'+number.length;
  if(new Set(number).size===1&&number.length===3)return 'bomb';
  if(new Set(number).size===2&&number.length===3)return 'g3_3';
  return 'g6_'+number.length;
}
function entry(game,play,numbers,amount,pos=''){return {game,play,numbers,amount:Number(amount),pos,includeBomb:false}}
function explicitCandidates(raw,text,settings,game){
  const body=text.replace(markers,'').trim().replace(/^[：:]\s*/,'').replace(/(?<=\d)和(?=\d)/g,' ').replace(/\s+/g,' ').replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff\d])/g,'$1').replace(/(\d)\s+(?=[\u4e00-\u9fff])/g,'$1');
  const position={百:'0',十:'1',个:'2',百十:'01',百个:'02',十个:'12'};
  const property={大:'posbig',小:'possmall',单:'posodd',双:'poseven'};
  let location=body.match(new RegExp('^(百十|百个|十个|百|十|个)(?:位)?([大小单双])\\s*(?:打\\s*)?('+moneyPattern+')\\s*'+moneyUnit+'\\s*$'));
  if(location)return candidate(raw,[entry(game,property[location[2]],[],moneyValue(location[3]),position[location[1]])],settings);
  location=body.match(new RegExp('^((?:(?:百|十|个)(?:位)?[0-9]\\s*[,，、]?\\s*)+)各\\s*(?:打\\s*)?('+moneyPattern+')\\s*'+moneyUnit+'\\s*$'));
  if(location){const bits=[...location[1].matchAll(/(百|十|个)(?:位)?([0-9])/g)];if(bits.length&&location[1].replace(/(百|十|个)(?:位)?[0-9]|[\s,，、]/g,'')==='')return candidate(raw,bits.map(x=>entry(game,'onepos',[x[2]],moneyValue(location[2]),position[x[1]])),settings)}
  const list='([\\d\\s,，.。;；、/\\-=]+?)';
  const stake='('+moneyPattern+')\\s*'+moneyUnit;
  const numbers=value=>value.trim().split(/[\s,，.。;；、/\-=]+/).filter(Boolean);
  const validNumbers=ns=>ns.length>0&&ns.every(n=>/^\d{2,9}$/.test(n));
  const make=(play,ns,value,pos='')=>candidate(raw,ns.map(n=>entry(game,play(n),[n],moneyValue(value),pos)),settings);
  let shorthand=body.match(new RegExp('^([0-9*]{3})\\s+(?:打\\s*)?'+stake+'\\s*$'));
  if(shorthand&&/^(?:\d\d\*|\d\*\d|\*\d\d)$/.test(shorthand[1])){
    const mask=shorthand[1],pos=[...mask].map((c,i)=>c==='*'?'':String(i)).join('');
    return candidate(raw,[entry(game,'twopos',[mask.replace('*','')],moneyValue(shorthand[2]),pos)],settings);
  }
  shorthand=body.match(new RegExp('^(百|十|个)(?:位)?([0-9])\\s*(百|十|个)(?:位)?([0-9])\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(shorthand){
    if(shorthand[1]===shorthand[3])return pending(raw,'两码定位需要两个不同位置，请核对。',game);
    const digits=[[position[shorthand[1]],shorthand[2]],[position[shorthand[3]],shorthand[4]]].sort((a,b)=>Number(a[0])-Number(b[0]));
    return candidate(raw,[entry(game,'twopos',[digits.map(d=>d[1]).join('')],moneyValue(shorthand[5]),digits.map(d=>d[0]).join(''))],settings);
  }
  shorthand=body.match(new RegExp('^(\\d{3})\\s*组六\\s*'+stake+'\\s*组三\\s*'+stake+'\\s*$'));
  if(shorthand){
    if(new Set(shorthand[1]).size!==3)return pending(raw,'明写组选六但号码有重复，请核对。',game);
    return candidate(raw,[entry(game,'g6_3',[shorthand[1]],moneyValue(shorthand[2])),entry(game,'g3_3',[shorthand[1]],moneyValue(shorthand[3]))],settings);
  }
  shorthand=body.match(new RegExp('^(组三|组六)\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(shorthand)return candidate(raw,[entry(game,shorthand[1]==='组三'?'g3all':'g6all',[],moneyValue(shorthand[2]))],settings);
  let declared=body.match(new RegExp('^([\\d\\s,，.。;；、/]+?)\\s*(?:直选|直)\\s*(\\d+)\\s*注\\s*各\\s*(?:打\\s*)?('+moneyPattern+')\\s*'+moneyUnit+'\\s*$'));
  if(declared){const ns=numbers(declared[1]);if(ns.length!==Number(declared[2])||!ns.every(n=>/^\d{3}$/.test(n)))return pending(raw,'声明注数与实际三位号码数量不一致，请核对。',game);return make(()=> 'direct',ns,declared[3])}
  // Two distinct digits followed by A+B mean 两码 and 两码组三 respectively.
  let m=body.match(new RegExp('^(\\d{2})(?:\\s+|\\s*打\\s*)'+stake+'\\s*\\+\\s*'+stake+'\\s*$'));
  if(m){const first=moneyValue(m[2]),second=moneyValue(m[3]);
    if(new Set(m[1]).size!==2||!Number.isFinite(first)||!Number.isFinite(second))return pending(raw,'两码组合的号码或金额不明确，请核对。',game);
    return candidate(raw,[entry(game,'two',[m[1]],first),entry(game,'twog3',[m[1]],second)],settings);
  }
  m=body.match(new RegExp('^'+list+'\\s*各\\s*'+stake+'\\s*(?:防对子|防对|防|放对子|放对|放|组三)\\s*'+stake+'\\s*$'));
  if(m){const ns=numbers(m[1]),first=moneyValue(m[2]),second=moneyValue(m[3]);
    if(!validNumbers(ns)||!ns.every(n=>new Set(n).size===n.length)||!Number.isFinite(first)||!Number.isFinite(second))return pending(raw,'各组号码或双金额不明确，请核对。',game);
    return candidate(raw,ns.flatMap(n=>[entry(game,n.length===2?'two':'g6_'+n.length,[n],first),entry(game,n.length===2?'twog3':'g3_'+n.length,[n],second)]),settings);
  }
  m=body.match(new RegExp('^'+list+'\\s*(?:各\\s*)?'+stake+'\\s*\\+\\s*'+stake+'\\s*$'));
  if(m){const ns=numbers(m[1]),first=moneyValue(m[2]),second=moneyValue(m[3]);
    if(!ns.length||!ns.every(n=>/^\d{3,9}$/.test(n)&&new Set(n).size===n.length)||!Number.isFinite(first)||!Number.isFinite(second))return pending(raw,'各组号码或双金额不明确，请核对。',game);
    return candidate(raw,ns.flatMap(n=>[entry(game,n.length===3?'direct':'g6_'+n.length,[n],first),entry(game,n.length===3?'g6_3':'g3_'+n.length,[n],second)]),settings);
  }
  m=body.match(new RegExp('^'+list+'\\s*'+stake+'\\s*\\+\\s*'+stake+'\\s*\\+\\s*'+stake+'\\s*$'));
  if(m){const ns=numbers(m[1]),values=[moneyValue(m[2]),moneyValue(m[3]),moneyValue(m[4])];
    if(!ns.length||!ns.every(n=>/^\d{3}$/.test(n)&&new Set(n).size===3)||values.some(v=>!Number.isFinite(v)))return pending(raw,'三笔组合的号码或金额不明确，请核对。',game);
    return candidate(raw,ns.flatMap(n=>['direct','g6_3','g3_3'].map((play,i)=>entry(game,play,[n],values[i]))),settings);
  }
  m=body.match(new RegExp('^'+list+'\\s*(?:直选|直)\\s*(?:组选六|组六|组选|组|租)\\s*(?:各\\s*)?(?:打\\s*)?'+stake+'\\s*$'));
  if(m){const ns=numbers(m[1]);if(!ns.length||!ns.every(n=>/^\d{3}$/.test(n))||!Number.isFinite(moneyValue(m[2])))return pending(raw,'直组各买的号码或金额不明确，请核对。',game);
    if(ns.some(n=>new Set(n).size!==3))return pending(raw,'明写组选六但号码有重复，请核对。',game);
    return candidate(raw,ns.flatMap(n=>[entry(game,'direct',[n],moneyValue(m[2])),entry(game,'g6_3',[n],moneyValue(m[2]))]),settings);
  }
  m=body.match(new RegExp('^'+list+'\\s*(组选六|组六|组选|组|租|组三|防对子|防对|防|放对子|放对|放)\\s*(?:各\\s*)?(?:打\\s*)?'+stake+'\\s*$'));
  if(m){const ns=numbers(m[1]),kind=/^(组三|防|放)/.test(m[2])?'g3':'g6',value=moneyValue(m[3]);
    if(!validNumbers(ns)||!Number.isFinite(value))return pending(raw,'号码或金额不明确，请核对。',game);
    if(ns.some(n=>new Set(n).size!==n.length && !(kind==='g3'&&n.length===3&&new Set(n).size===2)))return pending(raw,kind==='g6'?'明写组选六但号码有重复，请核对。':'组三集合号码有重复，请核对。',game);
    return make(n=>kind==='g3'?(n.length===2?'twog3':'g3_'+n.length):(n.length===2?'two':'g6_'+n.length),ns,m[3]);
  }
  m=body.match(new RegExp('^'+list+'\\s*(?:各\\s*)?(?:打\\s*)?(?:直选|直)\\s*'+stake+'\\s*$'));
  if(m){const ns=numbers(m[1]);if(ns.length&&ns.every(n=>/^\d{3}$/.test(n))&&Number.isFinite(moneyValue(m[2])))return make(()=> 'direct',ns,m[2]);return pending(raw,'直选号码或金额不明确，请核对。',game)}
  m=body.match(new RegExp('^((?:(?:百|十|个)(?:位)?[0-9])+?)\\s*各\\s*'+stake+'\\s*$'));
  if(m){const hits=[...m[1].matchAll(/(百|十|个)(?:位)?([0-9])/g)];if(hits.length&&hits.map(x=>x[0]).join('')===m[1]&&Number.isFinite(moneyValue(m[2])))return candidate(raw,hits.map(x=>entry(game,'onepos',[x[2]],moneyValue(m[2]),{百:'0',十:'1',个:'2'}[x[1]])),settings)}
  m=body.match(new RegExp('^(百|十|个)(?:位)?([0-9])\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(m&&Number.isFinite(moneyValue(m[3])))return candidate(raw,[entry(game,'onepos',[m[2]],moneyValue(m[3]),{百:'0',十:'1',个:'2'}[m[1]])],settings);
  m=body.match(new RegExp('^(?:胆|独胆|独旦|一码不定位|不定位一码|一码)\\s*([0-9])\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(m&&Number.isFinite(moneyValue(m[2])))return candidate(raw,[entry(game,'one',[m[1]],moneyValue(m[2]))],settings);
  m=body.match(new RegExp('^(?:一码定位)\\s*([0-9*]{3})\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(m&&/^\*{0,2}\d\*{0,2}$/.test(m[1])&&m[1].replace(/\*/g,'').length===1&&Number.isFinite(moneyValue(m[2]))){const pos=String(m[1].indexOf(m[1].replace(/\*/g,'')));return candidate(raw,[entry(game,'onepos',[m[1].replace(/\*/g,'')],moneyValue(m[2]),pos)],settings)}
  m=body.match(new RegExp('^(?:对子全包|对子|队子|对|队)\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(m&&Number.isFinite(moneyValue(m[1])))return candidate(raw,[entry(game,'pairall',[],moneyValue(m[1]))],settings);
  m=body.match(new RegExp('^(?:对子|对|队子|队)\\s*([0-9])\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(m&&Number.isFinite(moneyValue(m[2])))return candidate(raw,[entry(game,'pair',[m[1]+m[1]],moneyValue(m[2]))],settings);
  m=body.match(new RegExp('^(?:对子|对|队子|队)\\s*([0-9])\\1\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(m&&Number.isFinite(moneyValue(m[2])))return candidate(raw,[entry(game,'pair',[m[1]+m[1]],moneyValue(m[2]))],settings);
  m=body.match(new RegExp('^(?:和值|和)?([单双大小])(?:和值|和)?\\s*(?:打\\s*)?'+stake+'\\s*$'));
  if(m&&/和|值/.test(body)&&Number.isFinite(moneyValue(m[2])))return candidate(raw,[entry(game,{单:'sumodd',双:'sumeven',大:'sumbig',小:'sumsmall'}[m[1]],[],moneyValue(m[2]))],settings);
  return null;
}
function parseBlock(raw,settings,memories,game){
  const remembered=[...memories].reverse().find(r=>r.key===key(raw));
  if(remembered)return candidate(raw,(remembered.entries||[remembered.entry]).map(e=>({...e,game})),settings).map(e=>({...e,learned:true}));
  if(unsafe.test(raw))return pending(raw,'这条内容依赖前文或涉及改单，请补充完整的投注内容。',game);
  let text=clean(raw);
  if(/^(?:百|十|个)(?:位)?[0-9]\s*=\s*\d+(?:\.\d+)?\s*(?:元|块)?$/.test(text))text=text.replace(/\s*=\s*/,' ');
  if(text.includes('；')){const parts=text.split('；').map(x=>x.trim()).filter(Boolean);if(parts.length>1){const rows=parts.flatMap(x=>parseBlock(x,settings,memories,game));return rows.every(e=>e.status==='confirmed')?rows:pending(raw,'分段内容有未识别或不明确的投注，请逐段核对。',game)}}
  const specific=explicitCandidates(raw,text,settings,game);
  if(specific)return specific;
  const correction=L.knownCorrection(text,settings.rates);
  if(correction)return candidate(raw,correction.map(e=>({...e,game})),settings);
  text=text.replace(/[＝=]\s*\d+(?:\.\d+)?\s*(?:元|块)?\s*$/,'').trim()
    .replace(/(直|组)\s*[。.,，：:]\s*(?=[\d零〇一二两三四五六七八九十百千万])/g,'$1 ')
    .replace(/([\d零〇一二两三四五六七八九十百千万])\s*(?:元|块)?\s*[。.,，;；]+\s*(?=(?:直选|直|组选|组))/g,'$1 ');
  const body=text.replace(markers,'').trim().replace(/^[：:]+\s*/,'').replace(/\s+/g,' ');
  const numberList='([\\d\\s,，.。;；、/]+?)';
  const amount='('+moneyPattern+')\\s*(?:元|块|倍)?';
  const labelled=body.match(new RegExp('^'+numberList+'\\s*(?:各\\s*)?(?:打\\s*)?(?:直选|直)\\s*'+amount+'\\s*\\+?\\s*(?:组选|组)\\s*'+amount+'\\s*$'));
  const amountFirst=body.match(new RegExp('^'+numberList+'(?:\\s+(?:各\\s*)?(?:打\\s*)?|\\s*(?:各打|各|打)\\s*)'+amount+'\\s*(?:直选|直)\\s*\\+?\\s*'+amount+'\\s*(?:组选|组)\\s*$'));
  if(labelled||amountFirst){
    const m=labelled||amountFirst,ns=numericTokens(m[1]),direct=moneyValue(m[2]),group=moneyValue(m[3]);
    if(ns.length&&ns.every(n=>/^\d{3}$/.test(n))&&Number.isFinite(direct)&&Number.isFinite(group)){
      return candidate(raw,ns.flatMap(n=>[entry(game,'direct',[n],direct),entry(game,groupPlay(n),[n],group)]),settings);
    }
    return pending(raw,'直选、组选的号码或金额仍不明确，请补充完整。',game);
  }
  const sumCondition=body.match(new RegExp('^(?:和值([单双大小])|([单双大小])和值)\\s*(?:打\\s*)?'+amount+'\\s*$'));
  if(sumCondition){const play={单:'sumodd',双:'sumeven',大:'sumbig',小:'sumsmall'}[sumCondition[1]||sumCondition[2]];return candidate(raw,[entry(game,play,[],moneyValue(sumCondition[3]))],settings)}
  // A digit followed by 打 is a number and a stake, never a multiplier.
  const hit=text.replace(markers,'').trim().match(/^(\d{1,9})\s*打\s*(\d+(?:\.\d+)?)\s*(?:元|块|倍)?$/);
  if(hit){const n=hit[1],play=n.length===1?'one':n.length===2?(n[0]===n[1]?'pair':'two'):groupPlay(n);return candidate(raw,[entry(game,play,[n],hit[2])],settings)}
  text=text.replace(/^(\s*(?:(?:福彩|体彩|福|体|排)\s*)?\d{3,9})[.。]+(?=\d+\+)/,'$1 ');
  // Explicit 直/组 amounts and the confirmed 三码 A+B convention.
  const bare=text.replace(markers,'').trim().replace(/^[：:]+\s*/,'').replace(/\s+/g,' ');
  const explicit=bare.match(/^([\d\s,，.。;；、/]+)\s*(?:直选|直)\s*(\d+(?:\.\d+)?)\s*(?:元|块)?\s*(?:组选|组)\s*(\d+(?:\.\d+)?)\s*(?:元|块)?$/);
  const dual=bare.match(/^([\d\s,，.。;；、/]+?)\s*(?:各\s*(?:打\s*)?|[,，\s])\s*(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)\s*(?:元|块)?$/);
  const directOnly=bare.match(/^([\d\s,，.。;；、/]+)\s*(?:直选|直)\s*(\d+(?:\.\d+)?)\s*(?:元|块|倍)?$/);
  if(directOnly)return candidate(raw,numericTokens(directOnly[1]).map(n=>entry(game,'direct',[n],directOnly[2])),settings);
  if(explicit||dual){
    const m=explicit||dual,ns=numericTokens(m[1]);
    if(ns.length&&ns.every(n=>/^\d{3,9}$/.test(n)&&n.length===ns[0].length)){
      const rows=[];for(const n of ns){rows.push(entry(game,explicit||n.length===3?'direct':groupPlay(n),[n],m[2]));rows.push(entry(game,n.length===3?groupPlay(n):groupPlay(n,'g3'),[n],m[3]))}
      return candidate(raw,rows,settings);
    }
  }
  const normal=E.prepareAdd(text,settings.rates);
  if(normal.length&&normal.every(e=>e.status==='confirmed'))return candidate(raw,normal.map(e=>({...e,game})),settings);
  return pending(raw,normal.find(e=>e.reason)?.reason,game);
}
function checkDeclared(raw,rows){
  const totals=[...raw.matchAll(/(?:合计|总计|共计|计|[＝=])\s*(\d+(?:\.\d+)?)\s*(?:元|块)?/g)];
  if(totals.length===1&&rows.every(e=>e.status==='confirmed')){
    const total=rows.reduce((sum,e)=>sum+Math.round(S.calculateStake(e)*100),0)/100,declared=Number(totals[0][1]);
    if(Math.abs(total-declared)>0.001){const waiting=pending(raw,'原文写合计'+declared+'元，但逐项金额合计'+total+'元。请核对；若逐项金额正确，可以采用下面的解释。',rows[0].game);waiting[0].suggestedEntries=rows;return waiting}
  }
  return rows;
}
function recognizeOffline(raw,{game='3D',settings=S.defaultSettings(),memories=[]}={}){
  settings=S.validateSettings(settings);memories=S.validateMemories(memories);if(!['3D','P3'].includes(game))throw Error('游戏页面配置无效');
  if(typeof raw!=='string'||!raw.trim()||raw.length>10000)throw Error('请提供一万字以内的投注内容');
  raw=raw.trim();
  const exact=[...memories].reverse().find(r=>r.key===key(raw));
  if(exact)return parseBlock(raw,settings,memories,game);
  const messages=chatMessages(raw);
  if(messages.length>1){
    const entries=messages.flatMap(message=>recognizeOffline(message,{game,settings,memories}));
    if(entries.length>1000)throw Error('注单过多，请分批填写');
    return entries;
  }
  // Learned conservative templates support changed numbers and amounts.
  const learned=L.recognize(raw,settings.rates,memories);
  if(learned.length&&learned.every(e=>e.status==='confirmed'&&e.learned))return candidate(raw,learned.map(e=>({...e,game})),settings).map(e=>({...e,learned:true}));
  const whole=parseBlock(raw,settings,memories,game);if(whole.every(e=>e.status==='confirmed'))return checkDeclared(raw,whole);
  const source=metadata(raw);
  const records=E.splitRecords(source.body,record=>parseBlock(record,settings,memories,game).every(e=>e.status==='confirmed')).map((record,i)=>i===0?source.prefix+record:record);
  const rows=records.flatMap(record=>checkDeclared(record,parseBlock(record,settings,memories,game)));
  if(rows.length>1000)throw Error('注单过多，请分批填写');
  return rows;
}
function clarifyOffline(raw,answer,proposal=[],options={}){
  const settings=S.validateSettings(options.settings||S.defaultSettings()),game=options.game||'3D';if(!['3D','P3'].includes(game))throw Error('游戏页面配置无效');
  if(typeof answer!=='string'||!answer.trim()||answer.length>2000)throw Error('请填写两千字以内的解释');
  answer=answer.trim();
  if(/^(对|是的|没错|正确)[。！!\s]*$/.test(answer)&&proposal.length)return candidate(raw,proposal.map(e=>({...e,game})),settings);
  let explanation=answer.replace(/^(?:不是|不对)[，,：:\s]*/,'').replace(/^(?:这是|就是|意思是|按)\s*/,'').replace(/的意思[。！!]?$/,'').trim();
  // An explanation may state just the plays and amounts for one existing pool.
  const body=clean(raw).replace(markers,'').replace(/---\s*\d+(?:-\d+){1,2}/g,'');
  const originalNumbers=[...body.matchAll(/(?<!\d)\d{3,9}(?!\d)/g)].map(m=>m[0]);
  const defense=explanation.match(/^(?:整组)?组六\s*(\d+(?:\.\d+)?)\s*(?:元|块)?[，,、\s]+(?:整组)?(?:组三|防对子|防对)\s*(\d+(?:\.\d+)?)\s*(?:元|块)?[。！!]?$/);
  if(defense&&originalNumbers.length===1){const n=originalNumbers[0];return candidate(raw,[entry(game,groupPlay(n),[n],defense[1]),entry(game,groupPlay(n,'g3'),[n],defense[2])],settings)}
  const rows=recognizeOffline(explanation,{game,settings,memories:[]});
  if(rows.some(e=>e.status!=='confirmed'))throw Error('这段解释还不能离线确定。请写成完整格式，例如“12345，50+10”，或点“选择玩法补充”；可为同一条原文补充多个玩法。');
  return candidate(raw,rows.map(e=>({...e,game})),settings);
}
function learnConfirmed(memories,rows,{skip=[]}={}){
  let result=S.validateMemories(memories);const skipped=[];
  const groups=new Map();for(const e of rows){if(e.status!=='confirmed')continue;const list=groups.get(e.raw)||[];list.push(e);groups.set(e.raw,list)}
  for(const [raw,entries]of groups){
    if(skip.includes(raw)||raw==='手动录入')continue;
    try{result=S.rememberExplanation(result,raw,entries,'客户已核对并确认的离线识别')}catch{skipped.push(raw)}
  }
  return {memories:result,skipped};
}
Object.assign(S,{recognizeOffline,clarifyOffline,learnConfirmed});
})(globalThis);
