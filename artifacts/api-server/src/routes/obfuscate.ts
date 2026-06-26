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
// SEEDED PRNG — unique per obfuscation session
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
// LUAU NORMALIZER — convert Luau-specific syntax to Lua 5.1
//   Applied before any lexing/parsing so the library can handle it.
//   Handles: compound operators (+=,-=,*=,/=,//=,%=,^=,..=)
//            type annotations (local x: Type, function f(x: T): R)
// ══════════════════════════════════════════════════════════════

/**
 * Convert Luau-specific syntax to Lua 5.1 compatible code.
 * Uses character-by-character parsing for correctness.
 * Lossless for runtime: type annotations are compile-time only.
 */
function normalizeToLua51(src: string): string {
  const parts = splitByStrings(src);

  for (let i = 0; i < parts.length; i += 2) {
    let code = parts[i];

    // ── Compound assignment operators (line-by-line) ──────────────────
    // Handles: ident, ident.field, ident[expr]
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

    // ── Type annotations: local declarations ─────────────────────────
    // "local x: Type = v"   → "local x = v"
    // "local x: T, y: T"    → "local x, y"
    // Works by splitting each line and doing a simple state-machine parse
    // of the variable list that skips type tokens.
    code = code.split("\n").map((line) => {
      // Only process lines that start with (optional whitespace +) "local"
      const localM = line.match(/^(\s*)(local\s+)([\s\S]*?)(\s*(?:=|--).*)?\s*$/);
      if (!localM) return line;
      const [, indent, kw, varPart, rest] = localM;
      // Quick check: does it contain ": UpperOrLower"?
      if (!/:\s*[A-Za-z_{]/.test(varPart)) return line;
      // Character-level strip of ": TypeAnnotation" from varPart
      let cleaned = "";
      let j = 0;
      let depth = 0; // < > { } depth inside type
      let inType = false;
      while (j < varPart.length) {
        const ch = varPart[j];
        if (!inType) {
          if (ch === ":" && depth === 0) {
            // Start of type annotation — skip whitespace then enter type mode
            inType = true; j++;
            while (j < varPart.length && (varPart[j] === " " || varPart[j] === "\t")) j++;
          } else {
            cleaned += ch; j++;
          }
        } else {
          // Consuming type annotation
          if (ch === "<" || ch === "{" || ch === "(") { depth++; j++; }
          else if ((ch === ">" || ch === "}" || ch === ")") && depth > 0) { depth--; j++; }
          else if (ch === "," && depth === 0) {
            // Comma ends the type — exit type mode, keep comma
            inType = false; cleaned += ch; j++;
          } else if (depth === 0 && (ch === " " || ch === "\t")) {
            // Trailing space — peek if next non-space is =, --, or end
            let k = j;
            while (k < varPart.length && (varPart[k] === " " || varPart[k] === "\t")) k++;
            if (k >= varPart.length || varPart[k] === "=") {
              // End of type, spaces before = — stop consuming
              inType = false;
              // Don't add the space here; it'll come from `rest`
              j = k;
            } else {
              // Space inside type (e.g. "number | string") — keep consuming
              j++;
            }
          } else {
            j++; // skip type character
          }
        }
      }
      return indent + kw + cleaned.trimEnd() + (rest ?? "");
    }).join("\n");

    // ── Type annotations: function signatures ─────────────────────────
    // "function f(x: T, y: T): ReturnType" → "function f(x, y)"
    code = code.split("\n").map((line) => {
      // Match function keyword followed by name and opening paren
      const fnM = line.match(/^(\s*(?:local\s+)?function\s+[\w.:]*\s*\()(.*)(\).*)$/);
      if (!fnM) return line;
      const [, prefix, params, suffix] = fnM;
      if (!/:\s*[A-Za-z_{]/.test(params)) {
        // Still strip return type annotation from suffix: ): ReturnType
        const cleanSuffix = suffix.replace(/\)\s*:\s*[^\n\r{]+/, ")");
        return prefix + params + cleanSuffix;
      }
      // Strip param type annotations
      let cleaned = "";
      let j = 0;
      let depth = 0;
      let inType = false;
      while (j < params.length) {
        const ch = params[j];
        if (!inType) {
          if (ch === ":" && depth === 0) {
            inType = true; j++;
            while (j < params.length && (params[j] === " " || params[j] === "\t")) j++;
          } else {
            if (ch === "(" || ch === "{" || ch === "<") depth++;
            else if (ch === ")" || ch === "}" || ch === ">") depth--;
            cleaned += ch; j++;
          }
        } else {
          if (ch === "<" || ch === "{" || ch === "(") { depth++; j++; }
          else if ((ch === ">" || ch === "}" || ch === ")") && depth > 0) { depth--; j++; }
          else if ((ch === "," || ch === ")") && depth === 0) {
            inType = false; cleaned += ch; j++;
          } else { j++; }
        }
      }
      // Strip return type from suffix: ): ReturnType
      const cleanSuffix = suffix.replace(/\)\s*:\s*[^\n\r{]+/, ")");
      return prefix + cleaned + cleanSuffix;
    }).join("\n");

    parts[i] = code;
  }
  return parts.join("");
}

// ══════════════════════════════════════════════════════════════
// PRE-PROCESSING — safe transformations applied to user source
//   ONLY USED when vmType === "none"
//   Do NOT apply before VM compilation — it breaks the VM pipeline
// ══════════════════════════════════════════════════════════════

/** Strip single-line and multi-line Lua comments, preserving line count. */
function stripComments(src: string): string {
  const result: string[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    // Long comment --[[...]]
    if (src[i] === "-" && src[i + 1] === "-" && src[i + 2] === "[" && src[i + 3] === "[") {
      const close = src.indexOf("]]", i + 4);
      const seg = src.slice(i, close === -1 ? len : close + 2);
      result.push(seg.replace(/[^\n]/g, ""));
      i = close === -1 ? len : close + 2;
      continue;
    }
    // Short comment --
    if (src[i] === "-" && src[i + 1] === "-") {
      while (i < len && src[i] !== "\n") i++;
      continue;
    }
    // String literals — copy verbatim
    if (src[i] === '"' || src[i] === "'") {
      const q = src[i];
      result.push(q);
      i++;
      while (i < len && src[i] !== q) {
        if (src[i] === "\\") { result.push(src[i], src[i + 1]); i += 2; }
        else { result.push(src[i]); i++; }
      }
      if (i < len) { result.push(src[i]); i++; }
      continue;
    }
    // Long string [[...]]
    if (src[i] === "[" && src[i + 1] === "[") {
      const close = src.indexOf("]]", i + 2);
      result.push(src.slice(i, close === -1 ? len : close + 2));
      i = close === -1 ? len : close + 2;
      continue;
    }
    result.push(src[i]);
    i++;
  }
  return result.join("");
}

/** Split source into [code-seg, string-literal, code-seg, ...] parts */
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

/**
 * Number obfuscation — ONLY arithmetic (no bit32).
 * Skips very large numbers and numbers in decimal-float context.
 */
function obfuscateNumbers(src: string, rng: Rand): string {
  const parts = splitByStrings(src);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/(?<![.\d])(\b\d+\b)(?![\d.])/g, (_, numStr) => {
      const n = parseInt(numStr, 10);
      if (n > 99999 || n < 0) return numStr;
      const strategy = rng.int(0, 4);
      const k = rng.int(1, 99);
      switch (strategy) {
        case 0: return `(${n + k} - ${k})`;
        case 1: {
          const a = rng.int(0, n);
          return `(${a} + ${n - a})`;
        }
        case 2: return `(${n - k < 0 ? n + k : n - k} + ${n - (n - k < 0 ? n + k : n - k)})`;
        case 3: return `(${n * 2} - ${n})`;
        default: return `(${n + 1} - 1)`;
      }
    });
  }
  return parts.join("");
}

/**
 * Boolean obfuscation — replaces true/false with proven expressions.
 */
function obfuscateBooleans(src: string, rng: Rand): string {
  const T = ["(1 == 1)", "(0 == 0)", "(not false)", "(1 ~= 2)"];
  const F = ["(1 == 2)", "(0 ~= 0)", "(not true)", "(1 == 0)"];
  const parts = splitByStrings(src);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]
      .replace(/\btrue\b/g, () => rng.pick(T))
      .replace(/\bfalse\b/g, () => rng.pick(F));
  }
  return parts.join("");
}

/**
 * Global proxy — localise stdlib globals, breaking static analysis.
 * Returns header + transformed code.
 */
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
// PREAMBLE GENERATORS — all 100% valid Lua 5.1+
// ══════════════════════════════════════════════════════════════

/**
 * String registry — pre-declare all obfuscated string handles as locals.
 * Adds an indirection layer: decompilers see local vars, not raw strings.
 */
function genStringRegistry(rng: Rand, names: string[]): string {
  const candidates = [
    "tostring", "tonumber", "type", "pairs", "ipairs",
    "pcall", "error", "assert", "select", "rawget",
    "rawset", "setmetatable", "getmetatable", "next", "unpack",
  ];
  const picked = rng.shuffle(candidates).slice(0, Math.min(names.length, rng.int(6, 12)));
  const lines = picked.map((g, i) => `local ${names[i % names.length]} = ${g}`);
  return lines.join("\n") + "\n";
}

/**
 * Constant-fold guards — hidden verifications that produce true/false.
 * Generated values are chosen so they ALWAYS evaluate correctly.
 * After number obfuscation these become multi-step arithmetic chains.
 */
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

/** Cache stdlib references in local aliases. */
function genEnvIndirection(rng: Rand, names: string[]): string {
  const globals = rng.shuffle([
    "type","tostring","tonumber","pairs","ipairs","pcall",
    "select","rawget","rawset","setmetatable","getmetatable",
  ]).slice(0, rng.int(5, 10));
  return globals.map((g, i) => `local ${names[i % names.length]} = ${g}`).join("\n") + "\n";
}

/**
 * Anti-tamper — three independent math-chain verifications.
 * After number-obfuscation these chains become multi-step arithmetic
 * expressions, extremely hard to trace or patch manually.
 */
function genAntiTamper(rng: Rand, names: string[]): string {
  const lines: string[] = [];

  // Chain 1: k1 * k1 - k1 == k1 * (k1 - 1)
  const k1 = rng.int(7, 97);
  const r1 = k1 * k1 - k1;
  lines.push(`local ${names[0]} = ${k1}`);
  lines.push(`local ${names[1]} = ${names[0]} * ${names[0]} - ${names[0]}`);
  lines.push(`if ${names[1]} ~= ${r1} then while true do end end`);

  // Chain 2: (a + b) * (a - b) == a^2 - b^2
  const a = rng.int(5, 50), b = rng.int(2, a - 1);
  const r2 = a * a - b * b;
  lines.push(`local ${names[2]} = ${a + b}`);
  lines.push(`local ${names[3]} = ${a - b}`);
  lines.push(`local ${names[4]} = ${names[2]} * ${names[3]}`);
  lines.push(`if ${names[4]} ~= ${r2} then while true do end end`);

  // Chain 3: sum 1..n == n*(n+1)/2  (use integer that divides evenly)
  const n = rng.pick([4, 6, 8, 10, 12, 14]);
  const r3 = (n * (n + 1)) / 2;
  lines.push(`local ${names[5]} = 0`);
  lines.push(`for _ep_i = 1, ${n} do ${names[5]} = ${names[5]} + _ep_i end`);
  lines.push(`if ${names[5]} ~= ${r3} then while true do end end`);

  return lines.join("\n") + "\n";
}

/**
 * IIFE wrapper — detects module-style top-level `return` and preserves it.
 * Script mode: wrap in local function and call it.
 * Module mode: `return (function() ... end)()` so the value propagates.
 */
function wrapIIFE(code: string, rng: Rand): string {
  const lines = code.split("\n");
  const lastMeaningful = [...lines].reverse().find(l => {
    const t = l.trim();
    return t && !t.startsWith("--");
  }) ?? "";
  const isModule = /^\s*return\b/.test(lastMeaningful);

  if (isModule) {
    return [
      `return (function()`,
      ...lines.map(l => `  ${l}`),
      `end)()`,
    ].join("\n");
  }

  const fn = uid(rng, "_epw");
  return [
    `local ${fn} = (function()`,
    ...lines.map(l => `  ${l}`),
    `end)`,
    `${fn}()`,
  ].join("\n");
}

// ══════════════════════════════════════════════════════════════
// STRENGTH SCORE
// ══════════════════════════════════════════════════════════════

function strengthScore(o: {
  passes: number; rename: boolean; encStr: boolean; scramble: boolean;
  vmType: string; vmLevel: string; numbers: boolean;
  booleans: boolean; wrap: boolean; proxy: boolean; tamper: boolean;
  envIndir: boolean; strReg: boolean; constGuard: boolean;
}): number {
  let s = 0;
  s += Math.min(o.passes * 6, 24);
  if (o.rename)   s += 6;
  if (o.encStr)   s += 10;
  if (o.scramble) s += 7;
  if (o.vmType === "stack")    s += 15;
  if (o.vmType === "register") s += 22;
  if (o.vmLevel === "maximum" && o.vmType !== "none") s += 8;
  else if (o.vmLevel === "normal" && o.vmType !== "none") s += 3;
  if (o.numbers)  s += 5;
  if (o.booleans) s += 4;
  if (o.wrap)     s += 4;
  if (o.proxy)    s += 5;
  if (o.tamper)   s += 6;
  if (o.envIndir) s += 3;
  if (o.strReg)   s += 4;
  if (o.constGuard) s += 3;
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
      // Pre-processing layers (non-VM track only)
      injectGarbage?: boolean;
      obfuscateNumbers?: boolean;
      obfuscateBooleans?: boolean;
      wrapFunction?: boolean;
      proxyGlobals?: boolean;
      antiTamper?: boolean;
      envIndirection?: boolean;
      deadCode?: boolean;
      opaquePreamble?: boolean;
    }

    const { code, options } = req.body as { code: string; options?: Opts };

    if (typeof code !== "string" || !code.trim()) {
      res.status(400).json({ error: "Kod boş olamaz." });
      return;
    }

    const o = options ?? {};
    const vmType:  VMType  = (o.vmType  ?? "none") as VMType;
    const vmLevel: VMLevel = (o.vmLevel ?? "normal") as VMLevel;
    // Normalise first — strip Luau-specific syntax (+=, type annotations)
    // so the library parser always gets clean Lua 5.1 code.
    const passCount = Math.max(1, Math.min(5, o.passCount ?? 1));
    const doRename  = o.noRename  !== true;
    const doPreserve = o.noPreserve !== true;
    const doEncStr  = o.encodeStrings  === true;
    const doScramble = o.scramble      === true;
    const doOneLine  = o.oneLine       === true;

    // Pre-processing options (only used in vmType === "none" track)
    const doNumbers  = o.obfuscateNumbers  === true;
    const doBooleans = o.obfuscateBooleans === true;
    const doWrap     = o.wrapFunction      === true;
    const doProxy    = o.proxyGlobals      === true;
    const doTamper   = o.antiTamper        === true;
    const doEnvIndir = o.envIndirection    === true;
    const doStrReg   = o.injectGarbage     === true;   // repurposed: string registry
    const doConstG   = o.opaquePreamble    === true;   // repurposed: constant guards
    // deadCode option is ignored (merged into anti-tamper)

    const inputLines = code.split("\n").length;
    const inputChars = code.length;

    const rng = new Rand();

    // ── Name pools for pre-processing generators ──────────────────────────
    const pool      = makeNamePool(rng, 100);
    const strRegN   = pool.slice(0, 15);
    const constN    = pool.slice(15, 25);
    const envN      = pool.slice(25, 40);
    const tamperN   = pool.slice(40, 52);

    let output = "";

    // Apply Luau normalizer to all tracks — idempotent, safe on pure Lua too
    const normCode = normalizeToLua51(code);

    // ═══════════════════════════════════════════════════════════════════════
    // TRACK D — DOUBLE VM  (stack → all-transforms → register)
    //   Phase 1: N-pass AST obfuscation → Stack VM (Lua source out)
    //   Phase 2: Parse that Lua → AST obfuscation → Register VM (final)
    //   This wraps the Stack VM interpreter itself inside the Register VM,
    //   forcing attackers to break two independent VMs.
    // ═══════════════════════════════════════════════════════════════════════
    if (vmType === "double") {
      let src = stripComments(normCode);

      // ── Phase 1: N passes AST obfusc → Stack VM ─────────────────────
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

      // Compile phase-1 result to Stack VM Lua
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

      // ── Phase 2: AST obfusc on Stack VM output → Register VM ────────
      {
        const { tokens, errors } = lex(phase1Out);
        if (errors.length > 0) {
          res.status(500).json({ error: "Register VM derleme hatası (phase 2 lex)", details: errors });
          return;
        }
        let ast = parse(tokens);
        // Always encode strings + scramble on the VM wrapper layer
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

    // ═══════════════════════════════════════════════════════════════════════
    // TRACK A — Single VM obfuscation (stack or register)
    //   Clean pipeline: do NOT apply pre-processing transformations.
    //   The VM handles renaming, encoding, control flow, encryption itself.
    // ═══════════════════════════════════════════════════════════════════════
    } else if (vmType !== "none") {
      let src = stripComments(normCode);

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
            // register
            const chunk = regCompile(obf);
            output = generateRegVM(chunk, {
              level: vmLevel,
              executorGlobals: vmLevel !== "debug",
              polymorphicSeed: rng.int(0, 0x7FFFFFFF),
              _noWatermark: false,
            });
          }
        } else {
          // Intermediate pass — print then re-lex next pass
          output = printChunk(obf);
        }
      }

    // ═══════════════════════════════════════════════════════════════════════
    // TRACK B — AST-only obfuscation with full pre-processing
    //   Pipeline order:
    //   1. strip comments
    //   2. proxy globals (text-level, on user source only)
    //   3. build preamble (env-indirection, string-registry, const-guards, anti-tamper)
    //   4. combine: preamble + user source
    //   5. obfuscateNumbers (applies to BOTH preamble and user source)
    //   6. obfuscateBooleans
    //   7. validate pre-processed source; discard preamble on lex error
    //   8. multi-pass AST obfuscation (rename, encode strings, scramble CF)
    //   9. IIFE wrapper (module-aware)
    //  10. final lex validation — return 500 if still broken
    // ═══════════════════════════════════════════════════════════════════════
    } else {
      let src = stripComments(normCode);

      // Step 2: proxy globals on user source only (before preamble)
      if (doProxy) src = proxyGlobals(src, rng);

      // Step 3: build preamble
      let preamble = "";
      if (doEnvIndir) preamble += genEnvIndirection(rng, envN);
      if (doStrReg)   preamble += genStringRegistry(rng, strRegN);
      if (doConstG)   preamble += genConstantGuards(rng, constN);
      if (doTamper)   preamble += genAntiTamper(rng, tamperN);

      // Step 4: combine so preamble goes through number/boolean obfuscation too
      let combined = preamble + src;

      // Step 5-6: text-level obfuscation on entire combined source
      if (doNumbers)  combined = obfuscateNumbers(combined, rng);
      if (doBooleans) combined = obfuscateBooleans(combined, rng);

      // Step 7: validate; if broken, silently fall back to raw user source
      {
        const { errors } = lex(combined);
        if (errors.length > 0) {
          combined = src; // user source already validated by the library parser
        }
      }

      // Step 8: multi-pass AST obfuscation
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

      // Step 9: IIFE wrapper (module-aware)
      if (doWrap) {
        output = wrapIIFE(output, rng);
      }

      // Step 10: final validation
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
      rawUrl: `https://api.pastes.dev/${data.key}`,
      key: data.key,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Paste hatası: ${msg}` });
  }
});

export default router;
