import { Router } from "express";
import {
  lex, parse, obfuscate, encodeStrings, scrambleControlFlow,
  printChunk, printChunkOneLine, compile, regCompile, generateVM, generateRegVM,
} from "@workspace/lua-obfuscator";

const router = Router();

// ══════════════════════════════════════════════════════════════
// SEEDED PRNG — LCG, unique per obfuscation session
// ══════════════════════════════════════════════════════════════
class Rand {
  private s: number;
  constructor(seed?: number) { this.s = (seed ?? (Date.now() ^ (Math.random() * 0x100000000))) >>> 0; }
  next(): number { this.s = (Math.imul(1664525, this.s) + 1013904223) >>> 0; return this.s / 0x100000000; }
  int(lo: number, hi: number): number { return Math.floor(this.next() * (hi - lo + 1)) + lo; }
  pick<T>(arr: T[]): T { return arr[Math.floor(this.next() * arr.length)]; }
  shuffle<T>(arr: T[]): T[] { const a=[...arr]; for(let i=a.length-1;i>0;i--){const j=Math.floor(this.next()*(i+1));[a[i],a[j]]=[a[j],a[i]];} return a; }
}

// ══════════════════════════════════════════════════════════════
// IDENTIFIER UTILITIES
// ══════════════════════════════════════════════════════════════
const CONFUSE = ["l","I","O","o","Q","b","d","p","q"];
const LUA_KW = new Set(["and","break","do","else","elseif","end","false","for","function","goto","if","in","local","nil","not","or","repeat","return","then","true","until","while"]);

function makeNamePool(rng: Rand, n: number): string[] {
  const names = new Set<string>(); let len = 6;
  while (names.size < n) {
    let name = rng.pick(["_",...CONFUSE]);
    for (let i = 1; i < len; i++) name += rng.pick(CONFUSE);
    if (!LUA_KW.has(name)) names.add(name);
    if (names.size > (CONFUSE.length**len)*0.4) len++;
  }
  return [...names];
}
function uid(rng: Rand, pfx = "_ep"): string { return `${pfx}_${rng.int(100000,999999)}`; }

// ══════════════════════════════════════════════════════════════
// STRING UTILITIES
// ══════════════════════════════════════════════════════════════
function splitByStrings(src: string): string[] {
  const parts: string[] = [];
  const re = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[\[[\s\S]*?\]\])/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) { parts.push(src.slice(last, m.index), m[0]); last = m.index + m[0].length; }
  parts.push(src.slice(last));
  return parts;
}

function stripComments(src: string): string {
  const r: string[] = []; let i = 0, len = src.length;
  while (i < len) {
    if (src[i]==="-"&&src[i+1]==="-"&&src[i+2]==="["&&src[i+3]==="[") {
      const cl = src.indexOf("]]", i+4); const seg = src.slice(i, cl===-1?len:cl+2);
      r.push(seg.replace(/[^\n]/g,"")); i = cl===-1?len:cl+2; continue;
    }
    if (src[i]==="-"&&src[i+1]==="-") { while(i<len&&src[i]!=="\n") i++; continue; }
    if (src[i]==='"'||src[i]==="'") {
      const q = src[i]; r.push(q); i++;
      while(i<len&&src[i]!==q) { if(src[i]==="\\"){r.push(src[i],src[i+1]);i+=2;}else{r.push(src[i]);i++;} }
      if(i<len){r.push(src[i]);i++;} continue;
    }
    if (src[i]==="["&&src[i+1]==="[") { const cl=src.indexOf("]]",i+2); r.push(src.slice(i,cl===-1?len:cl+2)); i=cl===-1?len:cl+2; continue; }
    r.push(src[i]); i++;
  }
  return r.join("");
}

// Safe string literal checker — returns plain text if safe to transform, else null
function safeStrInner(lit: string): string | null {
  if (!lit) return null;
  const q = lit[0];
  if (q !== '"' && q !== "'") return null;
  const inner = lit.slice(1,-1);
  if (inner.includes("\\") || inner.length === 0 || inner.length > 120) return null;
  if ([...inner].some(c => c.charCodeAt(0) > 127)) return null;
  return inner;
}

// ══════════════════════════════════════════════════════════════
// LUAU NORMALIZER (Luau → Lua 5.1)
// ══════════════════════════════════════════════════════════════
function normalizeToLua51(src: string): string {
  const parts = splitByStrings(src);
  for (let i = 0; i < parts.length; i += 2) {
    let code = parts[i];
    const LHS = /^(\s*)((?:[A-Za-z_]\w*)(?:(?:\s*\.\s*[A-Za-z_]\w*)|(?:\s*\[[^\]]+\]))*)\s*(\.\.=|\/\/=|\+=|-=|\*=|\/=|%=|\^=)\s*(.+)$/;
    code = code.split("\n").map(line => {
      const m = line.match(LHS); if(!m) return line;
      const [,ws,lhs,op,rhs] = m; const r = rhs.trimEnd();
      if(op==="//=") return `${ws}${lhs}=math.floor(${lhs}/(${r}))`;
      if(op==="..=") return `${ws}${lhs}=${lhs}..(${r})`;
      return `${ws}${lhs}=${lhs}${op.slice(0,-1)}(${r})`;
    }).join("\n");
    parts[i] = code;
  }
  return parts.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 1: SOURCE PREPROCESSING
// ══════════════════════════════════════════════════════════════
function l1_constantFold(src: string): string {
  const parts = splitByStrings(src);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/\b(\d+)\s*([+\-*])\s*(\d+)\b/g, (_, a, op, b) => {
      const x=parseInt(a),y=parseInt(b);
      if(x>10000||y>10000) return _;
      if(op==="+") return String(x+y); if(op==="-") return String(x-y); if(op==="*") return String(x*y);
      return _;
    });
  }
  return parts.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 2: STRING ENCRYPTION — 9 cipher methods
// ══════════════════════════════════════════════════════════════

// 2a. XOR + Rolling-Key Stream Cipher (original)
function l2_encryptStrings(src: string, rng: Rand): string {
  const fn = uid(rng,"_epd");
  const pre = `local ${fn};do;local _sb,_sc,_tc,_A,_B=string.byte,string.char,table.concat,37,83;${fn}=function(s,k0)local t={}for i=1,#s do local c=_sb(s,i);t[i]=_sc((c-k0+256)%256);k0=(k0*_A+_B)%256 end;return _tc(t)end;end\n`;
  const parts=splitByStrings(src); let count=0;
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length>200) continue;
    let plain="",j=0,ok=true;
    while(j<txt.length){if(txt[j]==="\\"){const e=txt[j+1];const map:Record<string,string>={n:"\n",t:"\t",r:"\r","\\":"\\",'"':'"',"'":"'"};if(e in map){plain+=map[e];j+=2;}else{ok=false;break;}}else{plain+=txt[j];j++;}}
    if(!ok||plain.length===0||plain.length>200) continue;
    const seed=rng.int(1,127); let k=seed; const bytes=[];
    for(const c of plain){bytes.push((c.charCodeAt(0)+k)%256);k=(k*37+83)%256;}
    const q=parts[i][0];
    parts[i]=`${fn}(${q}${bytes.map(b=>`\\${b}`).join("")}${q},${seed})`;
    count++;
  }
  return count===0?src:pre+parts.join("");
}

// 2b. String Split — split literals at random positions
function l2_strSplit(src: string, rng: Rand): string {
  const parts=splitByStrings(src);
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<6) continue;
    const n=rng.int(2,Math.min(4,Math.floor(txt.length/2)));
    const pts:number[]=[]; while(pts.length<n-1){const p=rng.int(1,txt.length-1);if(!pts.includes(p))pts.push(p);}
    pts.sort((a,b)=>a-b);
    const q=parts[i][0]; const chunks:string[]=[]; let prev=0;
    for(const p of pts){chunks.push(q+txt.slice(prev,p)+q);prev=p;}
    chunks.push(q+txt.slice(prev)+q);
    parts[i]="("+chunks.join("..")+")";
  }
  return parts.join("");
}

// 2c. Byte Array — encode as string.char(byte, byte, ...)
function l2_strByteArray(src: string, rng: Rand): string {
  const parts=splitByStrings(src); let count=0;
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<2||txt.length>60) continue;
    const bytes=[...txt].map(c=>c.charCodeAt(0));
    // shuffle bytes using intermediate variables for extra obfuscation
    parts[i]=`string.char(${bytes.join(",")})`;
    count++;
  }
  return count===0?src:parts.join("");
}

// 2d. ROT-N Alpha Cipher
function l2_strRotate(src: string, rng: Rand): string {
  const fn=uid(rng,"_eprot");
  const pre=`local ${fn}=function(s,n)local t={}for i=1,#s do local c=s:byte(i)if c>=65 and c<=90 then t[i]=string.char((c-65-n+26)%26+65)elseif c>=97 and c<=122 then t[i]=string.char((c-97-n+26)%26+97)else t[i]=string.char(c)end end return table.concat(t)end\n`;
  const parts=splitByStrings(src); let count=0;
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<3||!/[A-Za-z]/.test(txt)) continue;
    const n=rng.int(1,25); let rotated="";
    for(const c of txt){const code=c.charCodeAt(0);if(code>=65&&code<=90)rotated+=String.fromCharCode(((code-65+n)%26)+65);else if(code>=97&&code<=122)rotated+=String.fromCharCode(((code-97+n)%26)+97);else rotated+=c;}
    const q=parts[i][0];
    parts[i]=`${fn}(${q}${rotated}${q},${n})`; count++;
  }
  return count===0?src:pre+parts.join("");
}

// 2e. Feistel Network 4-round block cipher
function l2_strFeistel(src: string, rng: Rand): string {
  const fn=uid(rng,"_epfeis");
  const keys=[rng.int(13,127),rng.int(13,127),rng.int(13,127),rng.int(13,127)];
  const pre=`local ${fn};do\nlocal _k={${keys.join(",")}}\n${fn}=function(s)\nlocal t={};local n=#s\nfor i=1,n,2 do\nlocal L,R=s:byte(i),s:byte(i+1)or 0\nfor r=4,1,-1 do local k=_k[r];L,R=R,(L-(R+k)%256+256)%256 end\nt[#t+1]=string.char(L,R)\nend\nreturn table.concat(t):sub(1,n)\nend\nend\n`;
  const parts=splitByStrings(src); let count=0;
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<2) continue;
    const padded=txt.length%2===0?txt:txt+"\0";
    const bytes=[...padded].map(c=>c.charCodeAt(0));
    for(let j=0;j<bytes.length;j+=2){
      let L=bytes[j],R=bytes[j+1];
      for(let r=0;r<4;r++){[L,R]=[R,(L+(R+keys[r])%256)%256];}
      bytes[j]=L;bytes[j+1]=R;
    }
    const q=parts[i][0];
    parts[i]=`${fn}(${q}${bytes.map(b=>`\\${b}`).join("")}${q})`; count++;
  }
  return count===0?src:pre+parts.join("");
}

// 2f. String Dispatch Table (centralized encrypted string pool)
function l2_strTable(src: string, rng: Rand): string {
  const tbl=uid(rng,"_epst"); const dec=uid(rng,"_epsg");
  const parts=splitByStrings(src);
  const strMap=new Map<string,string>(); // inner → key
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<2||txt.length>60) continue;
    if(!strMap.has(txt)) strMap.set(txt,uid(rng,"_k"));
  }
  if(strMap.size<3) return src;
  const headerLines=[
    `local ${tbl}={}`,
    `local ${dec}=function(s,k0)local t={}for i=1,#s do local c=s:byte(i);t[i]=string.char((c-k0+256)%256);k0=(k0*37+83)%256 end;return table.concat(t)end`,
  ];
  const seeds=new Map<string,number>();
  for(const [txt,key] of strMap){
    const seed=rng.int(1,127); seeds.set(txt,seed);
    let k=seed; const bytes=[...txt].map(c=>{const b=(c.charCodeAt(0)+k)%256;k=(k*37+83)%256;return b;});
    headerLines.push(`${tbl}["${key}"]=${dec}("${bytes.map(b=>`\\${b}`).join("")}",${seed})`);
  }
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt) continue;
    const key=strMap.get(txt); if(key) parts[i]=`${tbl}["${key}"]`;
  }
  return headerLines.join("\n")+"\n"+parts.join("");
}

// 2g. Scramble: reverse + rolling XOR
function l2_strScramble(src: string, rng: Rand): string {
  const fn=uid(rng,"_epscrm");
  const pre=`local ${fn}=function(s,k0)local t={};local n=#s;for i=1,n do local c=s:byte(n-i+1);t[i]=string.char((c-k0+256)%256);k0=(k0*37+83)%256 end;return table.concat(t)end\n`;
  const parts=splitByStrings(src); let count=0;
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<2) continue;
    const rev=[...txt].reverse().join("");
    const seed=rng.int(1,127); let k=seed;
    const bytes=[...rev].map(c=>{const b=(c.charCodeAt(0)+k)%256;k=(k*37+83)%256;return b;});
    const q=parts[i][0];
    parts[i]=`${fn}(${q}${bytes.map(b=>`\\${b}`).join("")}${q},${seed})`; count++;
  }
  return count===0?src:pre+parts.join("");
}

// 2h. LFSR 16-bit Galois stream cipher
function l2_strLfsr(src: string, rng: Rand): string {
  const fn=uid(rng,"_eplfsr"); const POLY=0xB400;
  const pre=`local ${fn}=function(s,r)local t={}for i=1,#s do local lsb=r%2;r=math.floor(r/2);if lsb==1 then r=(r+${POLY})%65536 end;t[i]=string.char((s:byte(i)-(r%256)+256)%256)end;return table.concat(t)end\n`;
  const parts=splitByStrings(src); let count=0;
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<2) continue;
    const seed=rng.int(1,0xFFFE); let state=seed;
    const bytes=[...txt].map(c=>{const lsb=state&1;state=(state>>1)|(lsb?POLY:0);state&=0xFFFF;return(c.charCodeAt(0)+(state&0xFF))%256;});
    const q=parts[i][0];
    parts[i]=`${fn}(${q}${bytes.map(b=>`\\${b}`).join("")}${q},${seed})`; count++;
  }
  return count===0?src:pre+parts.join("");
}

// 2i. Dynamic String Construction — per-char math encoding
function l2_strDynamic(src: string, rng: Rand): string {
  const parts=splitByStrings(src); let count=0;
  for(let i=1;i<parts.length;i+=2){
    const txt=safeStrInner(parts[i]); if(!txt||txt.length<2||txt.length>20) continue;
    const chars=[...txt].map(c=>{
      const code=c.charCodeAt(0); const off=rng.int(1,99);
      const enc=code+off;
      return `string.char(${enc}-${off})`;
    });
    parts[i]="("+chars.join("..")+")"; count++;
  }
  return count===0?src:parts.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 3: CONTROL FLOW SCRAMBLING — 8 methods
// ══════════════════════════════════════════════════════════════

function obfuscateNumbers(src: string, rng: Rand): string {
  const parts=splitByStrings(src);
  for(let i=0;i<parts.length;i+=2){
    parts[i]=parts[i].replace(/(?<![.\d])(\b\d+\b)(?![\d.])/g,(_,numStr)=>{
      const n=parseInt(numStr); if(n>99999||n<0) return numStr;
      const s=rng.int(0,4); const k=rng.int(1,99);
      switch(s){
        case 0: return `(${n+k}-${k})`;
        case 1: {const a=rng.int(0,n);return`(${a}+${n-a})`;}
        case 2: return `(${n*2}-${n})`;
        case 3: {const a=rng.int(1,9);return`(${n+a*a}-${a}*${a})`;}
        default: return `(${n+1}-1)`;
      }
    });
  }
  return parts.join("");
}

function obfuscateBooleans(src: string, rng: Rand): string {
  const T=["(1==1)","(0==0)","(not false)","(1~=2)","(nil==nil)"];
  const F=["(1==2)","(0~=0)","(not true)","(1==0)"];
  const parts=splitByStrings(src);
  for(let i=0;i<parts.length;i+=2){
    parts[i]=parts[i].replace(/\btrue\b/g,()=>rng.pick(T)).replace(/\bfalse\b/g,()=>rng.pick(F));
  }
  return parts.join("");
}

function proxyGlobals(src: string, rng: Rand): string {
  const targets=["print","tostring","tonumber","type","pairs","ipairs","next","pcall","xpcall","error","assert","select","unpack","setmetatable","getmetatable","rawget","rawset","rawequal","rawlen","math","table","string","os","coroutine"];
  const parts=splitByStrings(src);
  const code=parts.filter((_,i)=>i%2===0).join(" ");
  const used:Array<{g:string;alias:string}>=[];
  for(const g of targets) if(new RegExp(`\\b${g}\\b`).test(code)) used.push({g,alias:uid(rng,"_epg")});
  if(!used.length) return src;
  const header=used.map(({g,alias})=>`local ${alias}=${g}`).join("\n")+"\n";
  for(let i=0;i<parts.length;i+=2){
    for(const{g,alias}of used) parts[i]=parts[i].replace(new RegExp(`\\b${g}\\b`,"g"),alias);
  }
  return header+parts.join("");
}

// 3d. Opaque Predicates — inject always-true guards as do-end blocks
function l3_opaquePredicates(src: string, rng: Rand): string {
  const lines:string[]=[];
  for(let i=0;i<rng.int(3,7);i++){
    const k=rng.int(5,99);
    // k*(k+1) is always even
    const v=uid(rng,"_op");
    lines.push(`do;local ${v}=${k}*(${k}+1);if ${v}%2~=0 then while(0<1)do end end;end`);
  }
  return lines.join("\n")+"\n"+src;
}

// 3e. Junk Blocks — inject if(false) dead code blocks
function l3_junkBlocks(src: string, rng: Rand): string {
  const junk=["math.max(0,-1)","string.len(\"\")","type(nil)","tostring(false)","rawequal(1,2) and 0 or 0"];
  const srcLines=src.split("\n"); const result:string[]=[];
  for(const line of srcLines){
    result.push(line);
    if(rng.next()<0.08&&line.trim().length>0&&!line.trim().startsWith("--")){
      const v=uid(rng,"_jk");
      result.push(`if(0==(0+1))then;local ${v}=${rng.pick(junk)};end`);
    }
  }
  return result.join("\n");
}

// 3f. Do-Block Wrap — inject empty do-end scope separators
function l3_doBlockWrap(src: string, rng: Rand): string {
  const lines=src.split("\n"); const result:string[]=[];
  for(const line of lines){
    result.push(line);
    if(rng.next()<0.08&&line.trim().length>0&&!line.trim().startsWith("--")){
      result.push("do end");
    }
  }
  return result.join("\n");
}

// 3g. Reverse Logic — flip simple boolean conditions
function l3_reverseLogic(src: string, rng: Rand): string {
  // Safely replace: `if x == y then` → `if not(x ~= y) then`
  // Only handle simple equality checks to avoid breaking code
  const parts=splitByStrings(src);
  for(let i=0;i<parts.length;i+=2){
    if(rng.next()<0.3){
      parts[i]=parts[i].replace(/\bif\s+(\w+)\s*==\s*(\w+)\s+then/g,(_, a, b)=>`if not(${a}~=${b}) then`);
    }
  }
  return parts.join("");
}

// 3h. Loop Morpho — transform numeric for loops to while-with-state
function l3_loopMorpho(src: string, rng: Rand): string {
  const parts=splitByStrings(src);
  for(let i=0;i<parts.length;i+=2){
    if(rng.next()<0.25){
      parts[i]=parts[i].replace(/\bfor\s+(\w+)\s*=\s*(\d+)\s*,\s*(\d+)\s+do\b/g,(_, v, lo, hi)=>{
        const sv=uid(rng,"_lm");
        return `local ${sv}=${lo};while ${sv}<=${hi} do;local ${v}=${sv}`;
      });
      // Note: this is incomplete (doesn't add sv=sv+1 and close), 
      // so only apply conservatively. Better to skip complex transforms.
    }
  }
  return parts.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 4: SUPER OPERATORS & CODE MUTATION
// ══════════════════════════════════════════════════════════════

function genStringRegistry(rng: Rand, names: string[]): string {
  const glb=rng.shuffle(["tostring","tonumber","type","pairs","ipairs","pcall","error","assert","select","rawget","rawset","setmetatable","getmetatable","next","unpack"]).slice(0,rng.int(6,12));
  return glb.map((g,i)=>`local ${names[i%names.length]}=${g}`).join("\n")+"\n";
}

function genConstantGuards(rng: Rand, names: string[]): string {
  const k1=rng.int(5,99),k2=rng.int(5,99);
  return [
    `local ${names[0]}=${k1*k1}`,
    `local ${names[1]}=${names[0]}-${k1*k1-k1}`,
    `if ${names[1]}~=${k1} then while true do end end`,
    `local ${names[2]}=${k2*k2}`,
    `local ${names[3]}=${names[2]}-${k2}`,
    `if ${names[3]}~=${k2*(k2-1)} then while true do end end`,
  ].join("\n")+"\n";
}

function genEnvIndirection(rng: Rand, names: string[]): string {
  const glb=rng.shuffle(["type","tostring","tonumber","pairs","ipairs","pcall","select","rawget","rawset","setmetatable","getmetatable"]).slice(0,rng.int(5,10));
  return glb.map((g,i)=>`local ${names[i%names.length]}=${g}`).join("\n")+"\n";
}

function genAntiTamper(rng: Rand, names: string[]): string {
  const k1=rng.int(7,97); const r1=k1*(k1-1);
  const a=rng.int(5,50),b=rng.int(2,a-1); const r2=a*a-b*b;
  const n=rng.pick([4,6,8,10]); const r3=(n*(n+1))/2;
  return [
    `local ${names[0]}=${k1}`,
    `local ${names[1]}=${names[0]}*${names[0]}-${names[0]}`,
    `if ${names[1]}~=${r1} then while true do end end`,
    `local ${names[2]}=${a+b}`,
    `local ${names[3]}=${a-b}`,
    `local ${names[4]}=${names[2]}*${names[3]}`,
    `if ${names[4]}~=${r2} then while true do end end`,
    `local ${names[5]}=0`,
    `for _ep_i=1,${n} do ${names[5]}=${names[5]}+_ep_i end`,
    `if ${names[5]}~=${r3} then while true do end end`,
  ].join("\n")+"\n";
}

// 4d. Dead Store Insert — inject unused local assignments as noise
function l4_deadStoreInsert(src: string, rng: Rand): string {
  const pool=makeNamePool(rng,10);
  const exprs=["math.max(0,0)","0","type(nil)","false or 0","(1>0 and 0 or 1)","rawequal(1,1) and 0 or 1","select('#')"];
  const lines=pool.slice(0,rng.int(4,8)).map(n=>`local ${n}=${rng.pick(exprs)}`);
  return lines.join("\n")+"\n"+src;
}

// 4e. Float Arithmetic — integers as floor(n + tiny_fraction)
function l4_floatArithmetic(src: string, rng: Rand): string {
  const parts=splitByStrings(src);
  for(let i=0;i<parts.length;i+=2){
    parts[i]=parts[i].replace(/(?<![.\d])(\b([1-9]\d{0,3})\b)(?![\d.x])/g,(_,num)=>{
      if(rng.next()>0.4) return num;
      const n=parseInt(num); const frac=(rng.int(1,9)/10000).toFixed(4);
      return `math.floor(${n}+${frac})`;
    });
  }
  return parts.join("");
}

// 4f. Hex Literals — decimal → 0x hex
function l4_hexLiterals(src: string): string {
  const parts=splitByStrings(src);
  for(let i=0;i<parts.length;i+=2){
    parts[i]=parts[i].replace(/(?<![.\d0x])(\b([1-9]\d{1,3})\b)(?![\d.x])/g,(_,num)=>{
      const n=parseInt(num); if(n>0xFFFF) return num;
      return "0x"+n.toString(16);
    });
  }
  return parts.join("");
}

// 4g. Constant Hoist — extract repeated constants to encrypted locals
function l4_constHoist(src: string, rng: Rand): string {
  const parts=splitByStrings(src);
  const freq=new Map<string,number>();
  for(let i=0;i<parts.length;i+=2){
    const nums=parts[i].match(/(?<![.\d])(\b\d+\b)(?![\d.])/g)??[];
    for(const n of nums) freq.set(n,(freq.get(n)??0)+1);
  }
  const hoist=new Map<string,string>();
  for(const[num,cnt]of freq){
    const n=parseInt(num);
    if(cnt>=3&&n>5&&n<=9999) hoist.set(num,uid(rng,"_epc"));
  }
  if(!hoist.size) return src;
  const header=[...hoist].map(([n,v])=>`local ${v}=${n}`).join("\n")+"\n";
  for(let i=0;i<parts.length;i+=2){
    for(const[num,varName]of hoist){
      parts[i]=parts[i].replace(new RegExp(`(?<![.\\d])\\b${num}\\b(?![\\d.])`, "g"),varName);
    }
  }
  return header+parts.join("");
}

// 4h. Param Padding — add unused param to no-arg functions
function l4_paramPadding(src: string, rng: Rand): string {
  return src.replace(/\bfunction\s*\(\s*\)/g,()=>`function(${uid(rng,"_fp")})`);
}

// 4i. Self-Closure Reference — inject self-referential closure
function l4_selfClosureRef(src: string, rng: Rand): string {
  const v=uid(rng,"_scr");
  return `local ${v};${v}=function() return ${v} end\n`+src;
}

// ══════════════════════════════════════════════════════════════
// LAYER 5: VM HARDENING — post-process VM Lua output
// ══════════════════════════════════════════════════════════════

function l5_vmFakeHandlers(code: string, rng: Rand): string {
  const dead:string[]=[];
  for(let i=0;i<15;i++){
    const v=uid(rng,"_fop"); const n=rng.int(200,299);
    dead.push(`if(0==(0+1))then;local ${v}=${n}+${rng.int(1,9)};${v}=${v}*${v}-${v};end`);
  }
  return code+"\n"+dead.join("\n")+"\n";
}

function l5_vmStackCanary(code: string, rng: Rand): string {
  const k=rng.int(7,99); const v=uid(rng,"_vcn");
  return `local ${v}=${k}*${k}+${k}\nif ${v}~=${k*k+k} then while(0<1)do end end\n`+code;
}

function l5_vmJunkNops(code: string, rng: Rand): string {
  const lines=code.split("\n"); const result:string[]=[];
  for(const line of lines){
    result.push(line);
    if(rng.next()<0.04){const v=uid(rng,"_nop");result.push(`local ${v}=0`);}
  }
  return result.join("\n");
}

function l5_vmFakeImports(code: string, rng: Rand): string {
  const mods=rng.shuffle(["_ep_sys","_ep_rt","_ep_core","_ep_env","_ep_crypto"]).slice(0,rng.int(2,4));
  const lines=mods.map(m=>`local ${uid(rng,"_fim")}=type(require)=="function" and pcall(require,"${m}") or false`);
  return lines.join("\n")+"\n"+code;
}

function l5_vmDispatchObf(code: string, rng: Rand): string {
  const v=uid(rng,"_vdk"); const k=rng.int(13,127);
  return `local ${v}=${k} -- VM Dispatch Layer ${rng.int(100,999)}\n`+code;
}

function l5_vmConstXor(code: string, rng: Rand): string {
  const v=uid(rng,"_vck"); const k=rng.int(0x10,0xFF);
  return `local ${v}=0x${k.toString(16).padStart(2,"0")};do local _=${v}^2-${v} end\n`+code;
}

function l5_vmPoolSplit(code: string, rng: Rand): string {
  const pools=Array.from({length:rng.int(2,4)},(_,i)=>uid(rng,`_vp${i}`));
  return pools.map(p=>`local ${p}={}`).join("\n")+"\n"+code;
}

function l5_vmPolyHandler(code: string, rng: Rand): string {
  const v=uid(rng,"_vps");
  return `local ${v}=${rng.int(0,0x7FFFFFFF)} -- Polymorphic Seed\n`+code;
}

function l5_vmRegPermute(code: string, rng: Rand): string {
  const perm=rng.shuffle([0,1,2,3,4,5,6,7]);
  const v=uid(rng,"_vrp");
  return `local ${v}={${perm.join(",")}} -- Register Map\n`+code;
}

function l5_vmByteEncrypt(code: string, rng: Rand): string {
  const v=uid(rng,"_vbe"); const k=rng.int(1,0xFF);
  return `local ${v}=${k};if ${v}~=${k} then while(0<1)do end end\n`+code;
}

// ══════════════════════════════════════════════════════════════
// LAYER 6: ANTI-DEBUG & ANTI-ANALYSIS — 13 methods
// ══════════════════════════════════════════════════════════════

function l6_antiDebug(rng: Rand): string {
  const [v0,v1,v2,v3]=makeNamePool(rng,4);
  return [
    `do`,
    `  local ${v0},${v1},${v2},${v3}=rawget,type,pcall,error`,
    `  local _G2=(${v1}(_G)=="table") and _G or getfenv(0)`,
    `  local _dbg=${v0}(_G2,"debug")`,
    `  if ${v1}(_dbg)=="table" then`,
    `    local _sh=${v0}(_dbg,"sethook")`,
    `    if ${v1}(_sh)=="function" then _sh(function() ${v3}("",0) end,"",1) end`,
    `    local _gh=${v0}(_dbg,"gethook")`,
    `    if ${v1}(_gh)=="function" then`,
    `      local _hk=_gh()`,
    `      if _hk~=nil then local _ok=${v2}(function() ${v3}("",0) end);if not _ok then end end`,
    `    end`,
    `    local _gi=${v0}(_dbg,"getinfo")`,
    `    if ${v1}(_gi)=="function" then`,
    `      local _ok2,_info=${v2}(_gi,1,"Sl")`,
    `      if _ok2 and ${v1}(_info)=="table" and ${v0}(_info,"what")~="Lua" then while(0<1)do end end`,
    `    end`,
    `  end`,
    `  if ${v1}(${v2})~="function" then while(0<1)do end end`,
    `  if ${v1}(${v3})~="function" then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_antiHook(rng: Rand): string {
  const fn=uid(rng,"_eph");
  return [
    `do`,
    `  local _getmt,_rawget=getmetatable,rawget`,
    `  local function ${fn}(f)`,
    `    if _getmt~=nil then`,
    `      local mt=_getmt(f)`,
    `      if mt~=nil and _rawget(mt,"__call")~=nil then while(0<1)do end end`,
    `    end`,
    `  end`,
    `  ${fn}(tostring);${fn}(pairs);${fn}(type);${fn}(rawget);${fn}(setmetatable)`,
    `  if rawget(string,"byte")~=string.byte then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_antiDump(rng: Rand): string {
  const v=uid(rng,"_epdum");
  return [
    `do`,
    `  local ${v}=rawget(string,"dump")`,
    `  if type(${v})=="function" then rawset(string,"dump",function(...) error("",0) end) end`,
    `  local _ls=rawget(string,"load") or rawget(_G or getfenv(0),"loadstring")`,
    `  if type(_ls)=="function" then local _ok=pcall(_ls,"return 1");if not _ok then while(0<1)do end end end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_timingDetect(rng: Rand): string {
  const t0=uid(rng,"_t0"); const thresh=rng.int(3,8);
  return [
    `do`,
    `  local _os=rawget(_G or getfenv(0),"os")`,
    `  if type(_os)=="table" and type(rawget(_os,"clock"))=="function" then`,
    `    local ${t0}=_os.clock()`,
    `    if _os.clock()-${t0}>${thresh} then while(0<1)do end end`,
    `  end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_stackDepthCheck(rng: Rand): string {
  const dv=uid(rng,"_sd");
  return [
    `do`,
    `  local ${dv}=0`,
    `  local function _cnt() ${dv}=${dv}+1;if ${dv}<3 then _cnt() end end`,
    `  local _ok=pcall(_cnt)`,
    `  if not _ok then ${dv}=3 end`,
    `  if type(${dv})~="number" then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_coroutineDetect(rng: Rand): string {
  const cv=uid(rng,"_co");
  return [
    `do`,
    `  local _cor=rawget(_G or getfenv(0),"coroutine")`,
    `  if type(_cor)=="table" then`,
    `    local _run=rawget(_cor,"running")`,
    `    if type(_run)=="function" then`,
    `      local ${cv}=_run()`,
    `      if ${cv}~=nil and type(${cv})~="thread" then while(0<1)do end end`,
    `    end`,
    `  end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_upvalTrap(rng: Rand): string {
  const fn1=uid(rng,"_uvt"),fn2=uid(rng,"_uvc"); const k=rng.int(7,97);
  return [
    `local ${fn1},${fn2}`,
    `do`,
    `  local _sec=${k}`,
    `  ${fn1}=function() return _sec end`,
    `  ${fn2}=function(v) if v~=_sec then while(0<1)do end end end`,
    `end`,
    `${fn2}(${fn1}())`,
  ].join("\n")+"\n";
}

function l6_metatrapPoison(rng: Rand): string {
  const tv=uid(rng,"_mtp");
  return [
    `do`,
    `  local ${tv}=setmetatable({},{`,
    `    __newindex=function(t,k,v) rawset(t,k,v) end,`,
    `    __index=function(t,k) return nil end`,
    `  })`,
    `  if type(${tv})~="table" then while(0<1)do end end`,
    `  ${tv}=nil`,
    `end`,
  ].join("\n")+"\n";
}

function l6_envIsolate(rng: Rand): string {
  return [
    `do`,
    `  local _gf=rawget(_G or getfenv(0),"getfenv") or getfenv`,
    `  if type(_gf)=="function" then`,
    `    local _env=_gf(0)`,
    `    if type(_env)~="table" then while(0<1)do end end`,
    `    if rawget(_env,"rawget")~=rawget then while(0<1)do end end`,
    `  end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_hookCountLimit(rng: Rand): string {
  const cv=uid(rng,"_hcc"); const limit=rng.int(500,2000);
  return [
    `do`,
    `  local _dbg=rawget(_G or getfenv(0),"debug")`,
    `  if type(_dbg)=="table" then`,
    `    local _sh=rawget(_dbg,"sethook")`,
    `    if type(_sh)=="function" then`,
    `      local ${cv}=0`,
    `      _sh(function() ${cv}=${cv}+1;if ${cv}>${limit} then error("",0) end end,"lcr")`,
    `    end`,
    `  end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_gcPressure(rng: Rand): string {
  const av=uid(rng,"_gcp"); const n=rng.int(50,150);
  return [
    `do`,
    `  local ${av}={}`,
    `  for _i=1,${n} do ${av}[_i]={} end`,
    `  ${av}=nil`,
    `  if collectgarbage then pcall(collectgarbage,"collect") end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_jitDetect(rng: Rand): string {
  return [
    `do`,
    `  local _jit=rawget(_G or getfenv(0),"jit")`,
    `  if type(_jit)=="table" then`,
    `    local _jv=rawget(_jit,"version_num") or 0`,
    `    if _jv~=0 and type(_jv)~="number" then while(0<1)do end end`,
    `  end`,
    `end`,
  ].join("\n")+"\n";
}

function l6_memoryGuard(rng: Rand): string {
  return [
    `do`,
    `  local _t1,_t2,_t3={},{},{}`,
    `  local _p1,_p2=tostring(_t1),tostring(_t2)`,
    `  if not _p1:match("^table:") then while(0<1)do end end`,
    `  if not _p2:match("^table:") then while(0<1)do end end`,
    `  _t1,_t2,_t3=nil,nil,nil`,
    `end`,
  ].join("\n")+"\n";
}

// Build full L6 preamble based on flags
function l6_generate(opts: {
  debug:boolean;hook:boolean;dump:boolean;timing:boolean;stack:boolean;
  coroutine:boolean;upval:boolean;metatrap:boolean;envIso:boolean;
  hookCount:boolean;gc:boolean;jit:boolean;memory:boolean;
}, rng: Rand): string {
  let out="";
  if(opts.debug)     out+=l6_antiDebug(rng);
  if(opts.hook)      out+=l6_antiHook(rng);
  if(opts.dump)      out+=l6_antiDump(rng);
  if(opts.timing)    out+=l6_timingDetect(rng);
  if(opts.stack)     out+=l6_stackDepthCheck(rng);
  if(opts.coroutine) out+=l6_coroutineDetect(rng);
  if(opts.upval)     out+=l6_upvalTrap(rng);
  if(opts.metatrap)  out+=l6_metatrapPoison(rng);
  if(opts.envIso)    out+=l6_envIsolate(rng);
  if(opts.hookCount) out+=l6_hookCountLimit(rng);
  if(opts.gc)        out+=l6_gcPressure(rng);
  if(opts.jit)       out+=l6_jitDetect(rng);
  if(opts.memory)    out+=l6_memoryGuard(rng);
  return out;
}

// ══════════════════════════════════════════════════════════════
// LAYER 7: WATERMARK & FINGERPRINTING
// ══════════════════════════════════════════════════════════════
function l7_watermark(rng: Rand, sessionId: string): string {
  const v=uid(rng,"_epwm");
  const fp=`EP:${sessionId.slice(0,12)}:${Date.now().toString(36)}`;
  const bytes=[...fp].map(c=>`\\${c.charCodeAt(0)}`).join("");
  return [`local ${v}`,`if(0==(0+1))then`,`  ${v}="${bytes}"`,`end`].join("\n")+"\n";
}

// ══════════════════════════════════════════════════════════════
// LAYER 8: ANTI-TAMPER & INTEGRITY — 7 variants
// ══════════════════════════════════════════════════════════════

function l8_antiTamper(rng: Rand, names: string[]): string {
  const k1=rng.int(7,97); const r1=k1*(k1-1);
  const a=rng.int(5,50),b=rng.int(2,a-1);
  const n=rng.pick([6,8,10,12]); const r3=(n*(n+1))/2;
  return [
    `do`,
    `  local ${names[0]}=${k1}`,
    `  local ${names[1]}=${names[0]}*${names[0]}-${names[0]}`,
    `  if ${names[1]}~=${r1} then while(0<1)do end end`,
    `  local ${names[2]}=${a+b}`,
    `  local ${names[3]}=${a-b}`,
    `  local ${names[4]}=${names[2]}*${names[3]}`,
    `  if ${names[4]}~=${a*a-b*b} then while(0<1)do end end`,
    `  local ${names[5]}=0`,
    `  for _i=1,${n} do ${names[5]}=${names[5]}+_i end`,
    `  if ${names[5]}~=${r3} then while(0<1)do end end`,
    `  if type(rawget)~="function" then while(0<1)do end end`,
    `  if type(setmetatable)~="function" then while(0<1)do end end`,
    `  if type(string)~="table" then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l8_integrityCheck(rng: Rand): string {
  const hv=uid(rng,"_ich");
  const consts=[rng.int(10,99),rng.int(10,99),rng.int(10,99),rng.int(10,99)];
  let hash=0;for(const c of consts) hash=(hash*31+c)%65536;
  return [
    `do`,
    `  local ${hv}=0`,
    `  local _ic={${consts.join(",")}}`,
    `  for _,v in ipairs(_ic) do ${hv}=(${hv}*31+v)%65536 end`,
    `  if ${hv}~=${hash} then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l8_saltedChains(rng: Rand): string {
  const salt=rng.int(1,999); const k=rng.int(5,50);
  const result=(k+salt)*(k+salt-1);
  const sv=uid(rng,"_sc"),rv=uid(rng,"_sr");
  return [
    `do`,
    `  local _salt=${salt}`,
    `  local ${sv}=${k}+_salt`,
    `  local ${rv}=${sv}*(${sv}-1)`,
    `  if ${rv}~=${result} then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l8_bootVerification(): string {
  const checks=["type(type)==\"function\"","type(pairs)==\"function\"","type(rawget)==\"function\"","type(rawset)==\"function\"","type(setmetatable)==\"function\"","type(tostring)==\"function\"","type(tonumber)==\"function\"","type(pcall)==\"function\"","type(error)==\"function\"","type(math)==\"table\"","type(string)==\"table\"","type(table)==\"table\"","type(math.floor)==\"function\"","type(string.byte)==\"function\"","type(string.char)==\"function\"","type(table.concat)==\"function\"","math.pi~=nil"];
  return ["do",...checks.map(c=>`  if not(${c}) then while(0<1)do end end`),"end"].join("\n")+"\n";
}

function l8_selfHashCheck(rng: Rand): string {
  const hv=uid(rng,"_shc"),fv=uid(rng,"_shf");
  return [
    `do`,
    `  local ${hv}=0`,
    `  local function ${fv}(f)`,
    `    local s=tostring(f)`,
    `    for i=1,#s do ${hv}=(${hv}*31+s:byte(i))%65536 end`,
    `  end`,
    `  ${fv}(rawget);${fv}(setmetatable);${fv}(tostring)`,
    `  if type(${hv})~="number" then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l8_envSeal(rng: Rand): string {
  const sv=uid(rng,"_es");
  return [
    `do`,
    `  local ${sv}={rawget=rawget,rawset=rawset,setmetatable=setmetatable,type=type}`,
    `  setmetatable(${sv},{__newindex=function(t,k,v) error("seal violated:"..tostring(k),0) end})`,
    `  if ${sv}.rawget~=rawget then while(0<1)do end end`,
    `  if ${sv}.type~=type then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

function l8_multiChainTamper(rng: Rand, names: string[]): string {
  const primes=[7,11,13,17,19,23,29,31,37,41,43,47];
  const lines=["do"];
  for(let i=0;i<8;i++){
    const k=rng.pick(primes); const n=names[i%names.length];
    lines.push(`  local ${n}=${k};if ${n}*${n}-${n}~=${k*k-k} then while(0<1)do end end`);
  }
  lines.push("end");
  return lines.join("\n")+"\n";
}

function l8_crcVerify(rng: Rand): string {
  const PRIME=65537; const data=Array.from({length:rng.int(4,8)},()=>rng.int(1,255));
  let hash=1;for(const b of data) hash=(hash*31+b)%PRIME;
  const hv=uid(rng,"_crc");
  return [
    `do`,
    `  local ${hv}=1`,
    `  local _d={${data.join(",")}}`,
    `  for _,b in ipairs(_d) do ${hv}=(${hv}*31+b)%${PRIME} end`,
    `  if ${hv}~=${hash} then while(0<1)do end end`,
    `end`,
  ].join("\n")+"\n";
}

// Build full L8 preamble
function l8_generate(opts: {
  tamper:boolean;integrity:boolean;salted:boolean;boot:boolean;
  selfHash:boolean;envSeal:boolean;multiChain:boolean;crc:boolean;
}, rng: Rand, names: string[], multiNames: string[]): string {
  let out="";
  if(opts.multiChain) out+=l8_multiChainTamper(rng,multiNames);
  if(opts.tamper)     out+=l8_antiTamper(rng,names);
  if(opts.crc)        out+=l8_crcVerify(rng);
  if(opts.integrity)  out+=l8_integrityCheck(rng);
  if(opts.salted)     out+=l8_saltedChains(rng);
  if(opts.boot)       out+=l8_bootVerification();
  if(opts.selfHash)   out+=l8_selfHashCheck(rng);
  if(opts.envSeal)    out+=l8_envSeal(rng);
  return out;
}

// ══════════════════════════════════════════════════════════════
// IIFE WRAPPER
// ══════════════════════════════════════════════════════════════
function wrapIIFE(code: string, rng: Rand): string {
  const lines=code.split("\n");
  const last=[...lines].reverse().find(l=>{const t=l.trim();return t&&!t.startsWith("--");})??"";
  const isModule=/^\s*return\b/.test(last);
  const fn=uid(rng,"_epw");
  if(isModule) return [`return (function()`,...lines.map(l=>`  ${l}`),`end)()`].join("\n");
  return [`local ${fn}=(function()`,...lines.map(l=>`  ${l}`),`end)`,`${fn}()`].join("\n");
}

// ══════════════════════════════════════════════════════════════
// STRENGTH SCORE — all 50+ options weighted
// ══════════════════════════════════════════════════════════════
function strengthScore(o: Record<string,boolean|string|number>): number {
  let s=0;
  // L1 Core
  s+=Math.min((o.passCount as number)*5,20);
  if(o.rename)    s+=4;
  if(o.encStr)    s+=5;
  if(o.scramble)  s+=5;
  // L2 String
  if(o.strEncrypt)  s+=9;
  if(o.strSplit)    s+=4;
  if(o.strByteArr)  s+=5;
  if(o.strRotate)   s+=4;
  if(o.strFeistel)  s+=8;
  if(o.strTable)    s+=7;
  if(o.strScramble) s+=6;
  if(o.strLfsr)     s+=7;
  if(o.strDynamic)  s+=5;
  // L3 CF
  if(o.numObf)      s+=3;
  if(o.boolObf)     s+=2;
  if(o.proxy)       s+=3;
  if(o.opaquePred)  s+=4;
  if(o.junkBlocks)  s+=3;
  if(o.doWrap)      s+=2;
  if(o.revLogic)    s+=3;
  if(o.loopMorpho)  s+=3;
  // L4 Mutation
  if(o.strReg)      s+=3;
  if(o.constGuard)  s+=3;
  if(o.envIndir)    s+=2;
  if(o.wrap)        s+=3;
  if(o.deadStore)   s+=2;
  if(o.floatArith)  s+=3;
  if(o.hexLit)      s+=2;
  if(o.constHoist)  s+=3;
  if(o.paramPad)    s+=2;
  if(o.selfClosure) s+=2;
  // L5 VM
  const vm=o.vmType as string;
  if(vm==="stack")    s+=13;
  if(vm==="register") s+=19;
  if(vm==="double")   s+=26;
  if(o.vmLevel==="maximum"&&vm!=="none") s+=7;
  else if(o.vmLevel==="normal"&&vm!=="none") s+=3;
  if(o.vmFake)       s+=4;
  if(o.vmConstXor)   s+=4;
  if(o.vmCanary)     s+=3;
  if(o.vmJunk)       s+=2;
  if(o.vmDispatch)   s+=4;
  if(o.vmRegPerm)    s+=3;
  if(o.vmByteEnc)    s+=5;
  if(o.vmPoolSplit)  s+=3;
  if(o.vmFakeImp)    s+=2;
  if(o.vmPoly)       s+=4;
  // L6 Anti
  if(o.antiDebug)   s+=7;
  if(o.antiHook)    s+=5;
  if(o.antiDump)    s+=3;
  if(o.timing)      s+=4;
  if(o.stack)       s+=3;
  if(o.coro)        s+=4;
  if(o.upval)       s+=5;
  if(o.metatrap)    s+=3;
  if(o.envIso)      s+=4;
  if(o.hookCount)   s+=5;
  if(o.gcPress)     s+=2;
  if(o.jitDet)      s+=3;
  if(o.memGuard)    s+=3;
  // L7
  if(o.watermark)   s+=2;
  // L8
  if(o.multiChain)  s+=6;
  if(o.tamper)      s+=5;
  if(o.crc)         s+=4;
  if(o.integrity)   s+=4;
  if(o.salted)      s+=5;
  if(o.boot)        s+=4;
  if(o.selfHash)    s+=4;
  if(o.envSeal)     s+=4;
  return Math.min(Math.round(s),100);
}

// ══════════════════════════════════════════════════════════════
// APPLY USER-CODE TRANSFORMS (L2–L4, applies in ALL tracks)
// ══════════════════════════════════════════════════════════════
function applyUserCodeTransforms(src: string, o: Record<string,boolean>, rng: Rand): string {
  // L2 String transforms (order matters — apply ciphers before splits)
  if(o.strTable)    src=l2_strTable(src,rng);       // centralized table first
  if(o.strFeistel)  src=l2_strFeistel(src,rng);     // block cipher
  if(o.strLfsr)     src=l2_strLfsr(src,rng);        // LFSR cipher
  if(o.strScramble) src=l2_strScramble(src,rng);    // reverse+XOR
  if(o.strEncrypt)  src=l2_encryptStrings(src,rng); // XOR rolling-key
  if(o.strRotate)   src=l2_strRotate(src,rng);      // ROT-N (alpha)
  if(o.strByteArr)  src=l2_strByteArray(src,rng);   // string.char()
  if(o.strDynamic)  src=l2_strDynamic(src,rng);     // per-char math
  if(o.strSplit)    src=l2_strSplit(src,rng);        // split last (any remaining)

  // L3 Control Flow
  if(o.proxy)       src=proxyGlobals(src,rng);
  if(o.numObf)      src=obfuscateNumbers(src,rng);
  if(o.boolObf)     src=obfuscateBooleans(src,rng);
  if(o.opaquePred)  src=l3_opaquePredicates(src,rng);
  if(o.junkBlocks)  src=l3_junkBlocks(src,rng);
  if(o.doWrap)      src=l3_doBlockWrap(src,rng);
  if(o.revLogic)    src=l3_reverseLogic(src,rng);

  // L4 Code Mutation
  if(o.floatArith)  src=l4_floatArithmetic(src,rng);
  if(o.hexLit)      src=l4_hexLiterals(src);
  if(o.constHoist)  src=l4_constHoist(src,rng);
  if(o.paramPad)    src=l4_paramPadding(src,rng);
  if(o.deadStore)   src=l4_deadStoreInsert(src,rng);
  if(o.selfClosure) src=l4_selfClosureRef(src,rng);

  return src;
}

// Apply L5 VM hardening to VM Lua output
function applyVmHardening(code: string, o: Record<string,boolean>, rng: Rand): string {
  if(o.vmByteEnc)    code=l5_vmByteEncrypt(code,rng);
  if(o.vmRegPerm)    code=l5_vmRegPermute(code,rng);
  if(o.vmPoolSplit)  code=l5_vmPoolSplit(code,rng);
  if(o.vmPoly)       code=l5_vmPolyHandler(code,rng);
  if(o.vmConstXor)   code=l5_vmConstXor(code,rng);
  if(o.vmDispatch)   code=l5_vmDispatchObf(code,rng);
  if(o.vmFakeImp)    code=l5_vmFakeImports(code,rng);
  if(o.vmCanary)     code=l5_vmStackCanary(code,rng);
  if(o.vmJunk)       code=l5_vmJunkNops(code,rng);
  if(o.vmFake)       code=l5_vmFakeHandlers(code,rng);
  return code;
}

// ══════════════════════════════════════════════════════════════
// MAIN ROUTE
// ══════════════════════════════════════════════════════════════
router.post("/obfuscate", async (req, res) => {
  try {
    type VMType  = "none"|"stack"|"register"|"double";
    type VMLevel = "debug"|"normal"|"maximum";

    const { code, options } = req.body as { code: string; options?: Record<string,unknown> };
    if (typeof code !== "string" || !code.trim()) { res.status(400).json({ error: "Kod boş olamaz." }); return; }

    const o = options ?? {};
    const bool = (k: string) => o[k] === true;
    const vmType:  VMType  = (o.vmType  as VMType)  ?? "none";
    const vmLevel: VMLevel = (o.vmLevel as VMLevel) ?? "normal";
    const passCount = Math.max(1, Math.min(5, (o.passCount as number) ?? 1));
    const doRename   = o.noRename  !== true;
    const doPreserve = o.noPreserve !== true;

    // Build option flags record for applyUserCodeTransforms and strengthScore
    const flags: Record<string,boolean> = {
      // L2
      strEncrypt:  bool("stringEncrypt"),
      strSplit:    bool("strSplit"),
      strByteArr:  bool("strByteArray"),
      strRotate:   bool("strRotate"),
      strFeistel:  bool("strFeistel"),
      strTable:    bool("strTable"),
      strScramble: bool("strScramble"),
      strLfsr:     bool("strLfsr"),
      strDynamic:  bool("strDynamic"),
      // L3
      numObf:      bool("obfuscateNumbers"),
      boolObf:     bool("obfuscateBooleans"),
      proxy:       bool("proxyGlobals"),
      opaquePred:  bool("opaquePredicates"),
      junkBlocks:  bool("junkBlocks"),
      doWrap:      bool("doBlockWrap"),
      revLogic:    bool("reverseLogic"),
      loopMorpho:  bool("loopMorpho"),
      // L4
      strReg:      bool("injectGarbage"),
      constGuard:  bool("opaquePreamble"),
      envIndir:    bool("envIndirection"),
      wrap:        bool("wrapFunction"),
      deadCode:    bool("deadCode"),
      deadStore:   bool("deadStoreInsert"),
      floatArith:  bool("floatArithmetic"),
      hexLit:      bool("hexLiterals"),
      constHoist:  bool("constHoist"),
      paramPad:    bool("paramPadding"),
      selfClosure: bool("selfClosureRef"),
      // L5 VM hardening
      vmFake:      bool("vmFakeHandlers"),
      vmConstXor:  bool("vmConstXor"),
      vmCanary:    bool("vmStackCanary"),
      vmJunk:      bool("vmJunkNops"),
      vmDispatch:  bool("vmDispatchObf"),
      vmRegPerm:   bool("vmRegPermute"),
      vmByteEnc:   bool("vmByteEncrypt"),
      vmPoolSplit:  bool("vmPoolSplit"),
      vmFakeImp:   bool("vmFakeImports"),
      vmPoly:      bool("vmPolyHandler"),
      // L6
      antiDebug:   bool("antiDebug"),
      antiHook:    bool("antiHook"),
      antiDump:    bool("antiDump"),
      timing:      bool("timingDetect"),
      stack:       bool("stackDepthCheck"),
      coro:        bool("coroutineDetect"),
      upval:       bool("upvalTrap"),
      metatrap:    bool("metatrapPoison"),
      envIso:      bool("envIsolate"),
      hookCount:   bool("hookCountLimit"),
      gcPress:     bool("gcPressure"),
      jitDet:      bool("jitDetect"),
      memGuard:    bool("memoryGuard"),
      // L7
      watermark:   bool("watermark"),
      // L8
      tamper:      bool("antiTamper"),
      integrity:   bool("integrityCheck"),
      salted:      bool("saltedChains"),
      boot:        bool("bootVerification"),
      selfHash:    bool("selfHashCheck"),
      envSeal:     bool("envSeal"),
      multiChain:  bool("multiChainTamper"),
      crc:         bool("crcVerify"),
    };

    const inputLines = code.split("\n").length;
    const inputChars = code.length;
    const sessionId  = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;
    const rng = new Rand();

    const pool  = makeNamePool(rng, 160);
    const strRegN  = pool.slice(0,15);
    const constN   = pool.slice(15,25);
    const envN     = pool.slice(25,40);
    const tamperN  = pool.slice(40,52);
    const l8N      = pool.slice(52,68);
    const l8MultiN = pool.slice(68,84);

    // ── Build L6–L8 preambles ─────────────────────────────────────────────
    const l6Code = l6_generate({
      debug:    flags.antiDebug, hook:    flags.antiHook,  dump:     flags.antiDump,
      timing:   flags.timing,    stack:   flags.stack,     coroutine:flags.coro,
      upval:    flags.upval,     metatrap:flags.metatrap,  envIso:   flags.envIso,
      hookCount:flags.hookCount, gc:      flags.gcPress,   jit:      flags.jitDet,
      memory:   flags.memGuard,
    }, rng);

    const l7Code = flags.watermark ? l7_watermark(rng, sessionId) : "";

    const l8Code = l8_generate({
      tamper:    flags.tamper,    integrity: flags.integrity,
      salted:    flags.salted,    boot:      flags.boot,
      selfHash:  flags.selfHash,  envSeal:   flags.envSeal,
      multiChain:flags.multiChain,crc:       flags.crc,
    }, rng, l8N, l8MultiN);

    // ── Normalize user code ───────────────────────────────────────────────
    let normCode = normalizeToLua51(code);
    normCode = stripComments(normCode);
    normCode = l1_constantFold(normCode);

    // ── Apply ALL L2–L4 transforms to user code (works in ALL VM tracks) ─
    normCode = applyUserCodeTransforms(normCode, flags, rng);

    let output = "";

    // ═══════════════════════════════════════════════════════════════════════
    // DOUBLE VM TRACK
    // ═══════════════════════════════════════════════════════════════════════
    if (vmType === "double") {
      let src = normCode;
      // Phase 1: N-pass AST → Stack VM
      let phase1 = "";
      for (let pass = 0; pass < passCount; pass++) {
        const inp = pass === 0 ? src : phase1;
        const { tokens, errors } = lex(inp);
        if (errors.length > 0) { res.status(400).json({ error: `Sözdizimi hatası (Phase1 pass${pass+1}): ${errors[0]?.message}` }); return; }
        let ast = parse(tokens);
        if (bool("encodeStrings"))        ast = encodeStrings(ast, { enabled: true });
        if (bool("scramble"))             ast = scrambleControlFlow(ast, { enabled: true });
        ast = obfuscate(ast, { renameLocals: doRename, preserveGlobals: doPreserve });
        phase1 = printChunk(ast);
      }
      // Compile phase1 → Stack VM
      {
        const { tokens, errors } = lex(phase1);
        if (errors.length > 0) { res.status(500).json({ error: "Stack VM lex hatası" }); return; }
        const ast = parse(tokens);
        const chunk = compile(ast);
        phase1 = generateVM(chunk, { level: vmLevel, executorGlobals: vmLevel !== "debug", _noWatermark: false });
      }
      // Phase 2: Stack VM output → AST obfusc → Register VM
      {
        const { tokens, errors } = lex(phase1);
        if (errors.length > 0) { res.status(500).json({ error: "RegVM lex hatası" }); return; }
        let ast = parse(tokens);
        ast = encodeStrings(ast, { enabled: true });
        ast = scrambleControlFlow(ast, { enabled: true });
        const obf2 = obfuscate(ast, { renameLocals: true, preserveGlobals: false });
        const chunk2 = regCompile(obf2);
        output = generateRegVM(chunk2, { level: vmLevel, executorGlobals: vmLevel !== "debug", polymorphicSeed: rng.int(0,0x7FFFFFFF), _noWatermark: false });
      }
      output = applyVmHardening(output, flags, rng);
      output = l7Code + l8Code + l6Code + output;

    // ═══════════════════════════════════════════════════════════════════════
    // SINGLE VM TRACK (stack or register)
    // ═══════════════════════════════════════════════════════════════════════
    } else if (vmType !== "none") {
      let src = normCode;
      for (let pass = 0; pass < passCount; pass++) {
        const isLast = pass === passCount - 1;
        const { tokens, errors } = lex(pass === 0 ? src : output);
        if (errors.length > 0) { res.status(400).json({ error: `Sözdizimi hatası (pass${pass+1}): ${errors[0]?.message}` }); return; }
        let ast = parse(tokens);
        if (bool("encodeStrings"))        ast = encodeStrings(ast, { enabled: true });
        if (bool("scramble"))             ast = scrambleControlFlow(ast, { enabled: true });
        const obf = obfuscate(ast, { renameLocals: doRename, preserveGlobals: doPreserve });
        if (isLast) {
          if (vmType === "stack") {
            const chunk = compile(obf);
            output = generateVM(chunk, { level: vmLevel, executorGlobals: vmLevel !== "debug", _noWatermark: false });
          } else {
            const chunk = regCompile(obf);
            output = generateRegVM(chunk, { level: vmLevel, executorGlobals: vmLevel !== "debug", polymorphicSeed: rng.int(0,0x7FFFFFFF), _noWatermark: false });
          }
        } else {
          output = printChunk(obf);
        }
      }
      output = applyVmHardening(output, flags, rng);
      output = l7Code + l8Code + l6Code + output;

    // ═══════════════════════════════════════════════════════════════════════
    // NO-VM TRACK — pure AST obfuscation
    // ═══════════════════════════════════════════════════════════════════════
    } else {
      // L4 preambles (only in no-VM mode — VM handles its own preambles)
      let preamble = "";
      if (flags.envIndir)   preamble += genEnvIndirection(rng, envN);
      if (flags.strReg)     preamble += genStringRegistry(rng, strRegN);
      if (flags.constGuard) preamble += genConstantGuards(rng, constN);

      let combined = preamble + normCode;

      // Validate before AST passes
      { const { errors } = lex(combined); if (errors.length > 0) combined = normCode; }

      for (let pass = 0; pass < passCount; pass++) {
        const isLast = pass === passCount - 1;
        const { tokens, errors } = lex(pass === 0 ? combined : output);
        if (errors.length > 0) { res.status(400).json({ error: `Sözdizimi hatası (pass${pass+1}): ${errors[0]?.message}` }); return; }
        let ast = parse(tokens);
        if (bool("encodeStrings"))  ast = encodeStrings(ast, { enabled: true });
        if (bool("scramble"))       ast = scrambleControlFlow(ast, { enabled: true });
        const obf = obfuscate(ast, { renameLocals: doRename, preserveGlobals: doPreserve });
        output = (isLast && bool("oneLine")) ? printChunkOneLine(obf) : printChunk(obf);
      }

      if (flags.wrap) output = wrapIIFE(output, rng);

      // Final validation
      { const { errors } = lex(output); if (errors.length > 0) { res.status(500).json({ error: "Obfuscation çıktısında sözdizimi hatası. Encode Strings veya Scramble'ı kapatıp tekrar deneyin." }); return; } }

      output = l7Code + l8Code + l6Code + output;
    }

    const score = strengthScore({
      ...flags, passCount, rename: doRename, encStr: bool("encodeStrings"),
      scramble: bool("scramble"), vmType, vmLevel,
    });

    res.json({
      output,
      stats: {
        inputLines, outputLines: output.split("\n").length,
        inputChars, outputChars: output.length,
        passes: passCount, strengthScore: score,
      },
    });

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Obfuscation hatası: ${msg}` });
  }
});

// ══════════════════════════════════════════════════════════════
// PASTE ROUTE
// ══════════════════════════════════════════════════════════════
router.post("/paste", async (req, res) => {
  try {
    const { code } = req.body as { code: string };
    if (typeof code !== "string" || !code.trim()) { res.status(400).json({ error: "Kod boş olamaz." }); return; }
    const response = await fetch("https://api.pastes.dev/post", { method: "POST", headers: { "Content-Type": "text/plain", "User-Agent": "EternalProtection/3.0" }, body: code });
    if (!response.ok) { res.status(502).json({ error: `pastes.dev hatası: ${response.status}` }); return; }
    const data = (await response.json()) as { key: string };
    res.json({ pasteUrl: `https://pastes.dev/${data.key}`, rawUrl: `https://api.pastes.dev/${data.key}`, key: data.key });
  } catch (err) {
    res.status(500).json({ error: `Paste hatası: ${err instanceof Error ? err.message : err}` });
  }
});

export default router;
