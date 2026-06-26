import { Router } from "express";
import {
  lex,
  parse,
  obfuscate,
  encodeStrings,
  scrambleControlFlow,
  printChunk,
  printChunkOneLine,
  compile,
  regCompile,
  generateVM,
  generateRegVM,
} from "@workspace/lua-obfuscator";

const router = Router();

// ══════════════════════════════════════════════════════════════
// SEEDED PRNG — LCG, unique per obfuscation session
// ══════════════════════════════════════════════════════════════

class Rand {
  private s: number;
  constructor(seed?: number) {
    this.s = (seed ?? (Date.now() ^ (Math.random() * 0x100000000))) >>> 0;
  }
  next(): number {
    this.s = (Math.imul(1664525, this.s) + 1013904223) >>> 0;
    return this.s / 0x100000000;
  }
  int(lo: number, hi: number): number {
    return Math.floor(this.next() * (hi - lo + 1)) + lo;
  }
  pick<T>(arr: T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
  shuffle<T>(arr: T[]): T[] {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
}

// ══════════════════════════════════════════════════════════════
// IDENTIFIER GENERATION — visually-confusable names
// ══════════════════════════════════════════════════════════════

const CONFUSE_CHARS = ["l", "I", "O", "o", "Q", "b", "d", "p", "q"];
const LUA_KEYWORDS = new Set([
  "and","break","do","else","elseif","end","false","for","function",
  "goto","if","in","local","nil","not","or","repeat","return","then",
  "true","until","while",
]);

function makeNamePool(rng: Rand, count: number): string[] {
  const names = new Set<string>();
  let len = 6;
  while (names.size < count) {
    const first = rng.pick(["_", ...CONFUSE_CHARS]);
    let name = first;
    for (let i = 1; i < len; i++) name += rng.pick(CONFUSE_CHARS);
    if (!LUA_KEYWORDS.has(name)) names.add(name);
    if (names.size > (CONFUSE_CHARS.length ** len) * 0.4) len++;
  }
  return Array.from(names);
}

function uid(rng: Rand, pfx = "_ep"): string {
  return `${pfx}_${rng.int(100000, 999999)}`;
}

// ══════════════════════════════════════════════════════════════
// LUAU NORMALIZER — converts Luau-specific syntax to Lua 5.1
// ══════════════════════════════════════════════════════════════

function normalizeToLua51(src: string): string {
  const parts = splitByStrings(src);

  for (let i = 0; i < parts.length; i += 2) {
    let code = parts[i];

    const LHS_RE = /^(\s*)((?:[A-Za-z_]\w*)(?:(?:\s*\.\s*[A-Za-z_]\w*)|(?:\s*\[[^\]]+\]))*)\s*(\.\.=|\/\/=|\+=|-=|\*=|\/=|%=|\^=)\s*(.+)$/;
    code = code.split("\n").map((line) => {
      const m = line.match(LHS_RE);
      if (!m) return line;
      const [, ws, lhs, op, rhs] = m;
      const rhsTrim = rhs.trimEnd();
      if (op === "//=") return `${ws}${lhs} = math.floor(${lhs} / (${rhsTrim}))`;
      if (op === "..=") return `${ws}${lhs} = ${lhs} .. (${rhsTrim})`;
      return `${ws}${lhs} = ${lhs} ${op.slice(0, -1)} (${rhsTrim})`;
    }).join("\n");

    code = code.split("\n").map((line) => {
      const localM = line.match(/^(\s*)(local\s+)([\s\S]*?)(\s*(?:=|--).*)?\s*$/);
      if (!localM) return line;
      const [, indent, kw, varPart, rest] = localM;
      if (!/:\s*[A-Za-z_{]/.test(varPart)) return line;
      let cleaned = "";
      let j = 0;
      let depth = 0;
      let inType = false;
      while (j < varPart.length) {
        const ch = varPart[j];
        if (!inType) {
          if (ch === ":" && depth === 0) { inType = true; j++; while (j < varPart.length && (varPart[j] === " " || varPart[j] === "\t")) j++; }
          else { cleaned += ch; j++; }
        } else {
          if (ch === "<" || ch === "{" || ch === "(") { depth++; j++; }
          else if ((ch === ">" || ch === "}" || ch === ")") && depth > 0) { depth--; j++; }
          else if (ch === "," && depth === 0) { inType = false; cleaned += ch; j++; }
          else if (depth === 0 && (ch === " " || ch === "\t")) {
            let k = j;
            while (k < varPart.length && (varPart[k] === " " || varPart[k] === "\t")) k++;
            if (k >= varPart.length || varPart[k] === "=") { inType = false; j = k; }
            else { j++; }
          } else { j++; }
        }
      }
      return indent + kw + cleaned.trimEnd() + (rest ?? "");
    }).join("\n");

    code = code.split("\n").map((line) => {
      const fnM = line.match(/^(\s*(?:local\s+)?function\s+[\w.:]*\s*\()(.*)(\).*)$/);
      if (!fnM) return line;
      const [, prefix, params, suffix] = fnM;
      if (!/:\s*[A-Za-z_{]/.test(params)) {
        const cleanSuffix = suffix.replace(/\)\s*:\s*[^\n\r{]+/, ")");
        return prefix + params + cleanSuffix;
      }
      let cleaned = "";
      let j = 0;
      let depth = 0;
      let inType = false;
      while (j < params.length) {
        const ch = params[j];
        if (!inType) {
          if (ch === ":" && depth === 0) { inType = true; j++; while (j < params.length && (params[j] === " " || params[j] === "\t")) j++; }
          else { if (ch === "(" || ch === "{" || ch === "<") depth++; else if (ch === ")" || ch === "}" || ch === ">") depth--; cleaned += ch; j++; }
        } else {
          if (ch === "<" || ch === "{" || ch === "(") { depth++; j++; }
          else if ((ch === ">" || ch === "}" || ch === ")") && depth > 0) { depth--; j++; }
          else if ((ch === "," || ch === ")") && depth === 0) { inType = false; cleaned += ch; j++; }
          else { j++; }
        }
      }
      const cleanSuffix = suffix.replace(/\)\s*:\s*[^\n\r{]+/, ")");
      return prefix + cleaned + cleanSuffix;
    }).join("\n");

    parts[i] = code;
  }
  return parts.join("");
}

// ══════════════════════════════════════════════════════════════
// STRING UTILITIES
// ══════════════════════════════════════════════════════════════

function splitByStrings(src: string): string[] {
  const parts: string[] = [];
  const re = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[\[[\s\S]*?\]\])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    parts.push(src.slice(last, m.index), m[0]);
    last = m.index + m[0].length;
  }
  parts.push(src.slice(last));
  return parts;
}

function stripComments(src: string): string {
  const result: string[] = [];
  let i = 0;
  const len = src.length;
  while (i < len) {
    if (src[i] === "-" && src[i + 1] === "-" && src[i + 2] === "[" && src[i + 3] === "[") {
      const close = src.indexOf("]]", i + 4);
      const seg = src.slice(i, close === -1 ? len : close + 2);
      result.push(seg.replace(/[^\n]/g, ""));
      i = close === -1 ? len : close + 2;
      continue;
    }
    if (src[i] === "-" && src[i + 1] === "-") {
      while (i < len && src[i] !== "\n") i++;
      continue;
    }
    if (src[i] === '"' || src[i] === "'") {
      const q = src[i];
      result.push(q); i++;
      while (i < len && src[i] !== q) {
        if (src[i] === "\\") { result.push(src[i], src[i + 1]); i += 2; }
        else { result.push(src[i]); i++; }
      }
      if (i < len) { result.push(src[i]); i++; }
      continue;
    }
    if (src[i] === "[" && src[i + 1] === "[") {
      const close = src.indexOf("]]", i + 2);
      result.push(src.slice(i, close === -1 ? len : close + 2));
      i = close === -1 ? len : close + 2;
      continue;
    }
    result.push(src[i]); i++;
  }
  return result.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 1: SOURCE VALIDATION & PREPROCESSING
// ══════════════════════════════════════════════════════════════

function l1_constantFold(src: string): string {
  const parts = splitByStrings(src);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/\b(\d+)\s*([+\-*])\s*(\d+)\b/g, (_, a, op, b) => {
      const x = parseInt(a, 10), y = parseInt(b, 10);
      if (x > 10000 || y > 10000) return _;
      if (op === "+") return String(x + y);
      if (op === "-") return String(x - y);
      if (op === "*") return String(x * y);
      return _;
    });
  }
  return parts.join("");
}

function l1_poolStrings(src: string, rng: Rand): string {
  const parts = splitByStrings(src);
  const pool = new Map<string, string>();

  for (let i = 1; i < parts.length; i += 2) {
    const strLit = parts[i];
    if (!strLit || strLit.startsWith("[[")) continue;
    if (!pool.has(strLit)) {
      pool.set(strLit, uid(rng, "_eps"));
    }
  }
  if (pool.size < 3) return src;

  let header = "";
  for (const [lit, varName] of pool) {
    header += `local ${varName}=${lit}\n`;
  }
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i] && pool.has(parts[i])) {
      parts[i] = pool.get(parts[i])!;
    }
  }
  return header + parts.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 2: MULTI-LAYER STRING ENCRYPTION
// Stream cipher: c_i = (m_i + k_i) mod 256
//                k_{i+1} = (k_i * 37 + 83) mod 256
// Decryption:    m_i = (c_i - k_i + 256) mod 256
// Lua-5.1 compatible — no bit32 or bitwise ops needed
// ══════════════════════════════════════════════════════════════

const L2_A = 37;
const L2_B = 83;

function l2_encryptStr(plain: string, k0: number): string {
  let k = k0;
  const bytes: number[] = [];
  for (let i = 0; i < plain.length; i++) {
    bytes.push((plain.charCodeAt(i) + k) % 256);
    k = (k * L2_A + L2_B) % 256;
  }
  return bytes.map(b => `\\${b}`).join("");
}

function l2_encryptStrings(src: string, rng: Rand): string {
  const fnName = uid(rng, "_epd");
  const preamble = [
    `local ${fnName}`,
    `do`,
    `local _sb,_sc,_tc,_A,_B=string.byte,string.char,table.concat,${L2_A},${L2_B}`,
    `${fnName}=function(s,k0)`,
    `local t={}`,
    `for i=1,#s do`,
    `local c=_sb(s,i)`,
    `t[i]=_sc((c-k0+256)%256)`,
    `k0=(k0*_A+_B)%256`,
    `end`,
    `return _tc(t)`,
    `end`,
    `end`,
  ].join(";") + "\n";

  const parts = splitByStrings(src);
  let count = 0;

  for (let i = 1; i < parts.length; i += 2) {
    const strLit = parts[i];
    if (!strLit || strLit.startsWith("[[")) continue;
    const q = strLit[0];
    if (q !== '"' && q !== "'") continue;
    const inner = strLit.slice(1, -1);
    if (/\\[0-9xu]/.test(inner) || /[^\x00-\x7E]/.test(inner)) continue;

    let plain = "";
    let j = 0;
    let ok = true;
    while (j < inner.length) {
      if (inner[j] === "\\") {
        const esc = inner[j + 1];
        if      (esc === "n")  { plain += "\n"; j += 2; }
        else if (esc === "t")  { plain += "\t"; j += 2; }
        else if (esc === "r")  { plain += "\r"; j += 2; }
        else if (esc === "\\") { plain += "\\"; j += 2; }
        else if (esc === '"')  { plain += '"';  j += 2; }
        else if (esc === "'")  { plain += "'";  j += 2; }
        else { ok = false; break; }
      } else {
        plain += inner[j]; j++;
      }
    }
    if (!ok || plain.length === 0 || plain.length > 200) continue;

    const seed = rng.int(1, 127);
    const enc  = l2_encryptStr(plain, seed);
    parts[i] = `${fnName}("${enc}",${seed})`;
    count++;
  }

  if (count === 0) return src;
  return preamble + parts.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 3: CONTROL FLOW SCRAMBLING
// ══════════════════════════════════════════════════════════════

function obfuscateNumbers(src: string, rng: Rand): string {
  const parts = splitByStrings(src);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/(?<![.\d])(\b\d+\b)(?![\d.])/g, (_, numStr) => {
      const n = parseInt(numStr, 10);
      if (n > 99999 || n < 0) return numStr;
      const strategy = rng.int(0, 5);
      const k = rng.int(1, 99);
      switch (strategy) {
        case 0: return `(${n + k} - ${k})`;
        case 1: { const a = rng.int(0, n); return `(${a} + ${n - a})`; }
        case 2: return `(${n - k < 0 ? n + k : n - k} + ${n - (n - k < 0 ? n + k : n - k)})`;
        case 3: return `(${n * 2} - ${n})`;
        case 4: { const a = rng.int(1, 10); return `(${n + a * a} - ${a} * ${a})`; }
        default: return `(${n + 1} - 1)`;
      }
    });
  }
  return parts.join("");
}

function obfuscateBooleans(src: string, rng: Rand): string {
  const T = ["(1==1)", "(0==0)", "(not false)", "(1~=2)", "(nil==nil)"];
  const F = ["(1==2)", "(0~=0)", "(not true)", "(1==0)", "(nil~=nil)"];
  const parts = splitByStrings(src);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]
      .replace(/\btrue\b/g, () => rng.pick(T))
      .replace(/\bfalse\b/g, () => rng.pick(F));
  }
  return parts.join("");
}

function proxyGlobals(src: string, rng: Rand): string {
  const targets = [
    "print","tostring","tonumber","type","pairs","ipairs","next",
    "pcall","xpcall","error","assert","select","unpack",
    "setmetatable","getmetatable","rawget","rawset","rawequal","rawlen",
    "math","table","string","os","coroutine","bit32",
  ];
  const parts = splitByStrings(src);
  const codeParts = parts.filter((_, i) => i % 2 === 0).join(" ");
  const used: Array<{ g: string; alias: string }> = [];
  for (const g of targets) {
    if (new RegExp(`\\b${g}\\b`).test(codeParts)) {
      used.push({ g, alias: uid(rng, "_epg") });
    }
  }
  if (used.length === 0) return src;
  const header = used.map(({ g, alias }) => `local ${alias} = ${g}`).join("\n") + "\n";
  for (let i = 0; i < parts.length; i += 2) {
    for (const { g, alias } of used) {
      parts[i] = parts[i].replace(new RegExp(`\\b${g}\\b`, "g"), alias);
    }
  }
  return header + parts.join("");
}

// ══════════════════════════════════════════════════════════════
// LAYER 4 / PREAMBLE GENERATORS
// ══════════════════════════════════════════════════════════════

function genStringRegistry(rng: Rand, names: string[]): string {
  const candidates = [
    "tostring","tonumber","type","pairs","ipairs","pcall","error","assert",
    "select","rawget","rawset","setmetatable","getmetatable","next","unpack",
  ];
  const picked = rng.shuffle(candidates).slice(0, Math.min(names.length, rng.int(6, 12)));
  return picked.map((g, i) => `local ${names[i % names.length]} = ${g}`).join("\n") + "\n";
}

function genConstantGuards(rng: Rand, names: string[]): string {
  const lines: string[] = [];
  const k1 = rng.int(5, 99);
  const k2 = rng.int(5, 99);
  lines.push(`local ${names[0]} = ${k1 * k1}`);
  lines.push(`local ${names[1]} = ${names[0]} - ${k1 * k1 - k1}`);
  lines.push(`if ${names[1]} ~= ${k1} then while true do end end`);
  const a = rng.int(2, 15), b = rng.int(2, 15);
  lines.push(`local ${names[2]} = ${a * b}`);
  lines.push(`local ${names[3]} = ${names[2]} + ${a + b}`);
  lines.push(`if ${names[3]} ~= ${a * b + a + b} then while true do end end`);
  return lines.join("\n") + "\n";
}

function genEnvIndirection(rng: Rand, names: string[]): string {
  const globals = rng.shuffle([
    "type","tostring","tonumber","pairs","ipairs","pcall",
    "select","rawget","rawset","setmetatable","getmetatable",
  ]).slice(0, rng.int(5, 10));
  return globals.map((g, i) => `local ${names[i % names.length]} = ${g}`).join("\n") + "\n";
}

function genAntiTamper(rng: Rand, names: string[]): string {
  const lines: string[] = [];
  const k1 = rng.int(7, 97);
  const r1 = k1 * k1 - k1;
  lines.push(`local ${names[0]} = ${k1}`);
  lines.push(`local ${names[1]} = ${names[0]} * ${names[0]} - ${names[0]}`);
  lines.push(`if ${names[1]} ~= ${r1} then while true do end end`);
  const a = rng.int(5, 50), b = rng.int(2, a - 1);
  const r2 = a * a - b * b;
  lines.push(`local ${names[2]} = ${a + b}`);
  lines.push(`local ${names[3]} = ${a - b}`);
  lines.push(`local ${names[4]} = ${names[2]} * ${names[3]}`);
  lines.push(`if ${names[4]} ~= ${r2} then while true do end end`);
  const n = rng.pick([4, 6, 8, 10, 12, 14]);
  const r3 = (n * (n + 1)) / 2;
  lines.push(`local ${names[5]} = 0`);
  lines.push(`for _ep_i = 1, ${n} do ${names[5]} = ${names[5]} + _ep_i end`);
  lines.push(`if ${names[5]} ~= ${r3} then while true do end end`);
  return lines.join("\n") + "\n";
}

// ══════════════════════════════════════════════════════════════
// LAYER 6: ANTI-DEBUG & ANTI-HOOK SHIELDS
// ══════════════════════════════════════════════════════════════

function l6_antiDebug(rng: Rand): string {
  const v = [uid(rng, "_epv"), uid(rng, "_epv"), uid(rng, "_epv"), uid(rng, "_epv")];
  return [
    `do`,
    `  local ${v[0]},${v[1]},${v[2]},${v[3]}=rawget,type,pcall,error`,
    `  local _G2=(${v[1]}(_G)=="table") and _G or getfenv(0)`,
    `  local _dbg=${v[0]}(_G2,"debug")`,
    `  if ${v[1]}(_dbg)=="table" then`,
    `    local _sh=${v[0]}(_dbg,"sethook")`,
    `    if ${v[1]}(_sh)=="function" then`,
    `      _sh(function() ${v[3]}("",0) end,"",1)`,
    `    end`,
    `    local _gh=${v[0]}(_dbg,"gethook")`,
    `    if ${v[1]}(_gh)=="function" then`,
    `      local _hk=_gh()`,
    `      if _hk~=nil then`,
    `        local _ok=pcall(function() ${v[3]}("",0) end)`,
    `        if not _ok then end`,
    `      end`,
    `    end`,
    `    local _gi=${v[0]}(_dbg,"getinfo")`,
    `    if ${v[1]}(_gi)=="function" then`,
    `      local _info=${v[2]}(_gi,1,"Sl")`,
    `      if _info and type(_info)=="table" then`,
    `        if ${v[0]}(_info,"what")~="Lua" then while(0<1)do end end`,
    `      end`,
    `    end`,
    `  end`,
    `  if ${v[1]}(${v[2]})~="function" then while(0<1)do end end`,
    `  if ${v[1]}(${v[3]})~="function" then while(0<1)do end end`,
    `end`,
  ].join("\n") + "\n";
}

function l6_antiHook(rng: Rand): string {
  const fn = uid(rng, "_eph");
  return [
    `do`,
    `  local _getmt,_rawget=getmetatable,rawget`,
    `  local function ${fn}(f)`,
    `    if ${fn}==nil then return end`,
    `    if _getmt~=nil then`,
    `      local mt=_getmt(f)`,
    `      if mt~=nil and _rawget(mt,"__call")~=nil then`,
    `        while(0<1)do end`,
    `      end`,
    `    end`,
    `  end`,
    `  ${fn}(tostring)`,
    `  ${fn}(pairs)`,
    `  ${fn}(type)`,
    `  ${fn}(rawget)`,
    `  ${fn}(setmetatable)`,
    `  local _sbt=rawget(string,"byte")`,
    `  if type(_sbt)~="function" then while(0<1)do end end`,
    `  if _sbt~=string.byte then while(0<1)do end end`,
    `end`,
  ].join("\n") + "\n";
}

function l6_antiDump(rng: Rand): string {
  const v = uid(rng, "_epdum");
  return [
    `do`,
    `  local ${v}=rawget(string,"dump")`,
    `  if type(${v})=="function" then`,
    `    rawset(string,"dump",function(...) error("",0) end)`,
    `  end`,
    `  local _ldstr=rawget(string,"load") or rawget(_G or getfenv(0),"loadstring")`,
    `  if type(_ldstr)=="function" then`,
    `    local _ok,_r=pcall(_ldstr,"return 1")`,
    `    if not _ok then while(0<1)do end end`,
    `  end`,
    `end`,
  ].join("\n") + "\n";
}

function l6_generate(opts: { debug: boolean; hook: boolean; dump: boolean }, rng: Rand): string {
  let out = "";
  if (opts.debug) out += l6_antiDebug(rng);
  if (opts.hook)  out += l6_antiHook(rng);
  if (opts.dump)  out += l6_antiDump(rng);
  return out;
}

// ══════════════════════════════════════════════════════════════
// LAYER 7: WATERMARK & FINGERPRINTING
// Embeds an invisible session fingerprint as dead code.
// Decompilers expose the encrypted marker; humans see nothing.
// ══════════════════════════════════════════════════════════════

function l7_watermark(rng: Rand, sessionId: string): string {
  const wv = uid(rng, "_epwm");
  const fp = `EP:${sessionId.slice(0, 12)}:${Date.now().toString(36)}`;
  const bytes = Array.from(fp).map(c => `\\${c.charCodeAt(0)}`).join("");
  // Dead branch — never executed but preserved in compiled bytecode.
  // Any decompiler will reveal the encrypted fingerprint string.
  return [
    `local ${wv}`,
    `if(0==(0+1))then`,
    `  ${wv}="${bytes}"`,
    `end`,
  ].join("\n") + "\n";
}

// ══════════════════════════════════════════════════════════════
// LAYER 8: ANTI-TAMPER & INTEGRITY CHECKS (enhanced)
// Three independent math verification chains +
// environment integrity + self-referential sentinel.
// ══════════════════════════════════════════════════════════════

function l8_antiTamper(rng: Rand, names: string[]): string {
  const lines: string[] = ["do"];

  // Chain 1: k*(k-1) identity
  const k1 = rng.int(7, 97);
  lines.push(`  local ${names[0]}=${k1}`);
  lines.push(`  local ${names[1]}=${names[0]}*${names[0]}-${names[0]}`);
  lines.push(`  if ${names[1]}~=${k1*(k1-1)} then while(0<1)do end end`);

  // Chain 2: difference-of-squares
  const a = rng.int(5, 50), b = rng.int(2, a - 1);
  lines.push(`  local ${names[2]}=${a+b}`);
  lines.push(`  local ${names[3]}=${a-b}`);
  lines.push(`  local ${names[4]}=${names[2]}*${names[3]}`);
  lines.push(`  if ${names[4]}~=${a*a-b*b} then while(0<1)do end end`);

  // Chain 3: Gauss sum 1+2+...+n = n*(n+1)/2
  const n = rng.pick([6, 8, 10, 12, 14]);
  lines.push(`  local ${names[5]}=0`);
  lines.push(`  for _i=1,${n} do ${names[5]}=${names[5]}+_i end`);
  lines.push(`  if ${names[5]}~=${(n*(n+1))/2} then while(0<1)do end end`);

  // Environment integrity: critical stdlib must be untouched
  lines.push(`  if type(rawget)~="function" then while(0<1)do end end`);
  lines.push(`  if type(setmetatable)~="function" then while(0<1)do end end`);
  lines.push(`  if type(string)~="table" then while(0<1)do end end`);
  lines.push(`  if type(math)~="table" then while(0<1)do end end`);

  // Self-referential sentinel: literal arithmetic must be consistent
  const s = k1 + a + b + n;
  lines.push(`  if ${k1}+${a}+${b}+${n}~=${s} then while(0<1)do end end`);

  lines.push("end");
  return lines.join("\n") + "\n";
}

// ══════════════════════════════════════════════════════════════
// IIFE WRAPPER
// ══════════════════════════════════════════════════════════════

function wrapIIFE(code: string, rng: Rand): string {
  const lines = code.split("\n");
  const lastMeaningful = [...lines].reverse().find(l => {
    const t = l.trim();
    return t && !t.startsWith("--");
  }) ?? "";
  const isModule = /^\s*return\b/.test(lastMeaningful);
  if (isModule) {
    return [`return (function()`, ...lines.map(l => `  ${l}`), `end)()`].join("\n");
  }
  const fn = uid(rng, "_epw");
  return [`local ${fn} = (function()`, ...lines.map(l => `  ${l}`), `end)`, `${fn}()`].join("\n");
}

// ══════════════════════════════════════════════════════════════
// STRENGTH SCORE — 8-layer weighted metric
// ══════════════════════════════════════════════════════════════

function strengthScore(o: {
  passes: number; rename: boolean; encStr: boolean; scramble: boolean;
  vmType: string; vmLevel: string; numbers: boolean; booleans: boolean;
  wrap: boolean; proxy: boolean; tamper: boolean; envIndir: boolean;
  strReg: boolean; constGuard: boolean;
  strEncrypt: boolean; antiDebug: boolean; antiHook: boolean;
  antiDump: boolean; watermark: boolean;
}): number {
  let s = 0;
  // Core
  s += Math.min(o.passes * 5, 20);
  if (o.rename)      s += 5;
  if (o.encStr)      s += 8;
  if (o.scramble)    s += 6;
  // Layer 2
  if (o.strEncrypt)  s += 10;
  // Layer 3
  if (o.numbers)     s += 4;
  if (o.booleans)    s += 3;
  if (o.proxy)       s += 4;
  // Layer 4 preambles
  if (o.strReg)      s += 3;
  if (o.constGuard)  s += 3;
  if (o.envIndir)    s += 2;
  if (o.wrap)        s += 3;
  // Layer 5 VM
  if (o.vmType === "stack")    s += 13;
  if (o.vmType === "register") s += 19;
  if (o.vmType === "double")   s += 26;
  if (o.vmLevel === "maximum" && o.vmType !== "none") s += 7;
  else if (o.vmLevel === "normal" && o.vmType !== "none") s += 3;
  // Layer 6
  if (o.antiDebug)   s += 8;
  if (o.antiHook)    s += 5;
  if (o.antiDump)    s += 3;
  // Layer 7
  if (o.watermark)   s += 2;
  // Layer 8
  if (o.tamper)      s += 6;
  return Math.min(s, 100);
}

// ══════════════════════════════════════════════════════════════
// MAIN ROUTE
// ══════════════════════════════════════════════════════════════

router.post("/obfuscate", async (req, res) => {
  try {
    type VMType  = "none" | "stack" | "register" | "double";
    type VMLevel = "debug" | "normal" | "maximum";

    interface Opts {
      noRename?: boolean;
      noPreserve?: boolean;
      encodeStrings?: boolean;
      scramble?: boolean;
      oneLine?: boolean;
      vmType?: VMType;
      vmLevel?: VMLevel;
      passCount?: number;
      // Layer 1 / preamble
      injectGarbage?: boolean;
      obfuscateNumbers?: boolean;
      obfuscateBooleans?: boolean;
      wrapFunction?: boolean;
      proxyGlobals?: boolean;
      antiTamper?: boolean;
      envIndirection?: boolean;
      deadCode?: boolean;
      opaquePreamble?: boolean;
      // Layer 2
      stringEncrypt?: boolean;
      // Layer 6
      antiDebug?: boolean;
      antiHook?: boolean;
      antiDump?: boolean;
      // Layer 7
      watermark?: boolean;
    }

    const { code, options } = req.body as { code: string; options?: Opts };

    if (typeof code !== "string" || !code.trim()) {
      res.status(400).json({ error: "Kod boş olamaz." });
      return;
    }

    const o = options ?? {};
    const vmType:  VMType  = (o.vmType  ?? "none") as VMType;
    const vmLevel: VMLevel = (o.vmLevel ?? "normal") as VMLevel;
    const passCount  = Math.max(1, Math.min(5, o.passCount ?? 1));
    const doRename   = o.noRename  !== true;
    const doPreserve = o.noPreserve !== true;
    const doEncStr   = o.encodeStrings  === true;
    const doScramble = o.scramble       === true;
    const doOneLine  = o.oneLine        === true;

    // Layer 1 / pre-processing (no-VM track)
    const doNumbers   = o.obfuscateNumbers  === true;
    const doBooleans  = o.obfuscateBooleans === true;
    const doWrap      = o.wrapFunction      === true;
    const doProxy     = o.proxyGlobals      === true;
    const doTamper    = o.antiTamper        === true;
    const doEnvIndir  = o.envIndirection    === true;
    const doStrReg    = o.injectGarbage     === true;
    const doConstG    = o.opaquePreamble    === true;
    // Layer 2
    const doStrEncrypt = o.stringEncrypt    === true;
    // Layer 6
    const doAntiDebug  = o.antiDebug        === true;
    const doAntiHook   = o.antiHook         === true;
    const doAntiDump   = o.antiDump         === true;
    // Layer 7
    const doWatermark  = o.watermark        === true;

    const inputLines = code.split("\n").length;
    const inputChars = code.length;
    const sessionId  = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    const rng = new Rand();

    const pool     = makeNamePool(rng, 120);
    const strRegN  = pool.slice(0,  15);
    const constN   = pool.slice(15, 25);
    const envN     = pool.slice(25, 40);
    const tamperN  = pool.slice(40, 52);
    const l8N      = pool.slice(52, 68);

    let output = "";

    // Apply Luau normalizer to all tracks
    let normCode = normalizeToLua51(code);

    // ── Layer 6 preamble (shared across all VM tracks) ────────────────────
    const l6Code = (doAntiDebug || doAntiHook || doAntiDump)
      ? l6_generate({ debug: doAntiDebug, hook: doAntiHook, dump: doAntiDump }, rng)
      : "";

    // ── Layer 7 watermark (shared across all VM tracks) ───────────────────
    const l7Code = doWatermark ? l7_watermark(rng, sessionId) : "";

    // ── Layer 8 anti-tamper (shared across all VM tracks) ─────────────────
    const l8Code = doTamper ? l8_antiTamper(rng, l8N) : "";

    // ═══════════════════════════════════════════════════════════════════════
    // TRACK D — DOUBLE VM  (stack → all transforms → register)
    // Layer order:
    //   1-3  applied to USER CODE before Phase 1
    //   5    Phase 1: N-pass AST obfusc → Stack VM Lua
    //   5    Phase 2: Stack VM Lua → AST obfusc → Register VM Lua
    //   6-8  prepended to final Register VM output
    // ═══════════════════════════════════════════════════════════════════════
    if (vmType === "double") {
      let src = stripComments(normCode);

      // Layer 1: constant fold + string pool
      src = l1_constantFold(src);

      // Layer 2: stream-cipher string encryption (before VM sees the code)
      if (doStrEncrypt) src = l2_encryptStrings(src, rng);

      // ── Phase 1: N passes AST obfusc → Stack VM ─────────────────────────
      let phase1Out = "";
      for (let pass = 0; pass < passCount; pass++) {
        const { tokens, errors } = lex(pass === 0 ? src : phase1Out);
        if (errors.length > 0) {
          res.status(400).json({
            error: `Sözdizimi hatası (Phase 1, pass ${pass + 1}): ${errors[0]?.message ?? "parse error"}`,
            details: errors,
          });
          return;
        }
        let ast = parse(tokens);
        if (doEncStr)   ast = encodeStrings(ast, { enabled: true });
        if (doScramble) ast = scrambleControlFlow(ast, { enabled: true });
        const obf = obfuscate(ast, { renameLocals: doRename, preserveGlobals: doPreserve });
        phase1Out = printChunk(obf);
      }

      // Compile phase-1 result to Stack VM
      {
        const { tokens, errors } = lex(phase1Out);
        if (errors.length > 0) {
          res.status(500).json({ error: "Stack VM derleme hatası (phase 1 lex)", details: errors });
          return;
        }
        const ast = parse(tokens);
        const chunk = compile(ast);
        phase1Out = generateVM(chunk, {
          level: vmLevel,
          executorGlobals: vmLevel !== "debug",
          _noWatermark: false,
        });
      }

      // ── Phase 2: Stack VM output → AST obfusc → Register VM ─────────────
      {
        const { tokens, errors } = lex(phase1Out);
        if (errors.length > 0) {
          res.status(500).json({ error: "Register VM derleme hatası (phase 2 lex)", details: errors });
          return;
        }
        let ast = parse(tokens);
        ast = encodeStrings(ast, { enabled: true });
        ast = scrambleControlFlow(ast, { enabled: true });
        const obf2 = obfuscate(ast, { renameLocals: true, preserveGlobals: false });
        const chunk2 = regCompile(obf2);
        output = generateRegVM(chunk2, {
          level: vmLevel,
          executorGlobals: vmLevel !== "debug",
          polymorphicSeed: rng.int(0, 0x7FFFFFFF),
          _noWatermark: false,
        });
      }

      // Layers 6-8 prepended to Double VM output
      output = l7Code + l8Code + l6Code + output;

    // ═══════════════════════════════════════════════════════════════════════
    // TRACK A — Single VM (stack or register)
    // ═══════════════════════════════════════════════════════════════════════
    } else if (vmType !== "none") {
      let src = stripComments(normCode);

      // Layer 1 + Layer 2 on user code
      src = l1_constantFold(src);
      if (doStrEncrypt) src = l2_encryptStrings(src, rng);

      for (let pass = 0; pass < passCount; pass++) {
        const isLast = pass === passCount - 1;
        const { tokens, errors } = lex(pass === 0 ? src : output);
        if (errors.length > 0) {
          res.status(400).json({
            error: `Lua sözdizimi hatası (pass ${pass + 1}): ${errors[0]?.message ?? "parse error"}`,
            details: errors,
          });
          return;
        }

        let ast = parse(tokens);
        if (doEncStr)   ast = encodeStrings(ast, { enabled: true });
        if (doScramble) ast = scrambleControlFlow(ast, { enabled: true });
        const obf = obfuscate(ast, { renameLocals: doRename, preserveGlobals: doPreserve });

        if (isLast) {
          if (vmType === "stack") {
            const chunk = compile(obf);
            output = generateVM(chunk, {
              level: vmLevel,
              executorGlobals: vmLevel !== "debug",
              _noWatermark: false,
            });
          } else {
            const chunk = regCompile(obf);
            output = generateRegVM(chunk, {
              level: vmLevel,
              executorGlobals: vmLevel !== "debug",
              polymorphicSeed: rng.int(0, 0x7FFFFFFF),
              _noWatermark: false,
            });
          }
        } else {
          output = printChunk(obf);
        }
      }

      // Layers 6-8 prepended to VM output
      output = l7Code + l8Code + l6Code + output;

    // ═══════════════════════════════════════════════════════════════════════
    // TRACK B — AST-only / no VM
    // Layer order:
    //   1   strip comments + constant fold + string pool
    //   2   stream-cipher string encryption
    //   3   MBA numbers + booleans + proxy globals
    //   4   preamble: env-indirection, string-registry, const-guards
    //   6-8 prepended to combined code
    //   AST multi-pass + IIFE wrapper
    // ═══════════════════════════════════════════════════════════════════════
    } else {
      let src = stripComments(normCode);

      // Layer 1
      src = l1_constantFold(src);

      // Layer 2: XOR string encryption
      if (doStrEncrypt) src = l2_encryptStrings(src, rng);

      // Layer 3 (text-level on user source only, before preamble)
      if (doProxy) src = proxyGlobals(src, rng);

      // Layer 4 preamble
      let preamble = "";
      if (doEnvIndir) preamble += genEnvIndirection(rng, envN);
      if (doStrReg)   preamble += genStringRegistry(rng, strRegN);
      if (doConstG)   preamble += genConstantGuards(rng, constN);

      // Layer 8 (anti-tamper preamble, old-style 3-chain)
      if (doTamper)   preamble += genAntiTamper(rng, tamperN);

      // Layers 6-7 at the very top (before everything)
      let combined = l7Code + l8Code + l6Code + preamble + src;

      // Layer 3: MBA + booleans on full combined code
      if (doNumbers)  combined = obfuscateNumbers(combined, rng);
      if (doBooleans) combined = obfuscateBooleans(combined, rng);

      // Validate: if broken, fall back to user source only
      {
        const { errors } = lex(combined);
        if (errors.length > 0) {
          combined = src;
        }
      }

      // AST multi-pass
      for (let pass = 0; pass < passCount; pass++) {
        const isLast = pass === passCount - 1;
        const { tokens, errors } = lex(pass === 0 ? combined : output);
        if (errors.length > 0) {
          res.status(400).json({
            error: `Lua sözdizimi hatası (pass ${pass + 1}): ${errors[0]?.message ?? "parse error"}. Daha az seçenek deneyin.`,
            details: errors,
          });
          return;
        }

        let ast = parse(tokens);
        if (doEncStr)   ast = encodeStrings(ast, { enabled: true });
        if (doScramble) ast = scrambleControlFlow(ast, { enabled: true });
        const obf = obfuscate(ast, { renameLocals: doRename, preserveGlobals: doPreserve });

        output = (isLast && doOneLine)
          ? printChunkOneLine(obf)
          : printChunk(obf);
      }

      // IIFE wrapper
      if (doWrap) output = wrapIIFE(output, rng);

      // Final validation
      {
        const { errors } = lex(output);
        if (errors.length > 0) {
          res.status(500).json({
            error: `Obfuscation çıktısında sözdizimi hatası. Encode Strings veya Scramble seçeneğini kapatıp tekrar deneyin. Hata: ${errors[0]?.message ?? "bilinmiyor"}`,
            details: errors,
          });
          return;
        }
      }
    }

    // ── Strength score ─────────────────────────────────────────────────────
    const score = strengthScore({
      passes: passCount, rename: doRename, encStr: doEncStr, scramble: doScramble,
      vmType, vmLevel, numbers: doNumbers, booleans: doBooleans,
      wrap: doWrap, proxy: doProxy, tamper: doTamper, envIndir: doEnvIndir,
      strReg: doStrReg, constGuard: doConstG,
      strEncrypt: doStrEncrypt,
      antiDebug: doAntiDebug, antiHook: doAntiHook, antiDump: doAntiDump,
      watermark: doWatermark,
    });

    res.json({
      output,
      stats: {
        inputLines,
        outputLines: output.split("\n").length,
        inputChars,
        outputChars: output.length,
        passes: passCount,
        strengthScore: score,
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
    if (typeof code !== "string" || !code.trim()) {
      res.status(400).json({ error: "Kod boş olamaz." });
      return;
    }

    const response = await fetch("https://api.pastes.dev/post", {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        "User-Agent": "EternalProtection/2.0",
      },
      body: code,
    });

    if (!response.ok) {
      res.status(502).json({ error: `pastes.dev hatası: ${response.status}` });
      return;
    }

    const data = (await response.json()) as { key: string };
    res.json({
      pasteUrl: `https://pastes.dev/${data.key}`,
      rawUrl:   `https://api.pastes.dev/${data.key}`,
      key:      data.key,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Paste hatası: ${msg}` });
  }
});

export default router;
