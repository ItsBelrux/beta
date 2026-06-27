import { useState, useCallback } from "react";
import { useObfuscateCode } from "@workspace/api-client-react";
import type { ObfuscateOptions } from "@workspace/api-client-react";

// ── Primitives ────────────────────────────────────────────────────────────────

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={`relative inline-flex w-10 h-5 rounded-full transition-colors duration-200 focus:outline-none flex-shrink-0 ${checked ? "bg-violet-500" : "bg-gray-700"}`}
    >
      <span className={`inline-block w-4 h-4 m-0.5 bg-white rounded-full shadow transition-transform duration-200 ${checked ? "translate-x-5" : "translate-x-0"}`} />
    </button>
  );
}

function SwitchRow({ label, desc, checked, onChange }: { label: string; desc: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-2 py-1.5 border-b border-gray-800/50 last:border-0">
      <div className="flex-1 min-w-0">
        <div className="text-xs font-semibold text-gray-200 leading-tight">{label}</div>
        <div className="text-[10px] text-gray-500 leading-tight mt-0.5">{desc}</div>
      </div>
      <div className="pt-0.5">
        <Toggle checked={checked} onChange={onChange} />
      </div>
    </div>
  );
}

function LayerBadge({ id, title, icon, color }: { id: string; title: string; icon: string; color: string }) {
  const c: Record<string, string> = {
    violet: "bg-violet-500/15 text-violet-400 border-violet-500/30",
    blue:   "bg-blue-500/15 text-blue-400 border-blue-500/30",
    cyan:   "bg-cyan-500/15 text-cyan-400 border-cyan-500/30",
    orange: "bg-orange-500/15 text-orange-400 border-orange-500/30",
    red:    "bg-red-500/15 text-red-400 border-red-500/30",
    yellow: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30",
    green:  "bg-green-500/15 text-green-400 border-green-500/30",
  };
  return (
    <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-[10px] font-bold uppercase tracking-widest mb-1.5 mt-3 ${c[color] ?? c.violet}`}>
      <span>{icon}</span>
      <span className="font-mono opacity-80">{id}</span>
      <span>{title}</span>
    </div>
  );
}

type Preset = "quick" | "std" | "max" | "ultra" | "custom";

// ── Main ─────────────────────────────────────────────────────────────────────

export default function Obfuscator() {
  const [code, setCode]         = useState("");
  const [output, setOutput]     = useState("");
  const [preset, setPreset]     = useState<Preset>("std");
  const [error, setError]       = useState("");
  const [pasteUrl, setPasteUrl] = useState("");
  const [copying, setCopying]   = useState(false);
  const [pasting, setPasting]   = useState(false);
  const [stats, setStats]       = useState<{inputLines:number;outputLines:number;inputChars:number;outputChars:number;passes:number;strengthScore:number}|null>(null);

  // L1
  const [doRename,   setRename]   = useState(true);
  const [doPreserve, setPreserve] = useState(true);
  const [encodeStr,  setEncodeStr]= useState(false);
  const [scramble,   setScramble] = useState(false);
  const [oneLine,    setOneLine]  = useState(false);
  const [passes,     setPasses]   = useState(1);
  const [vmType,     setVmType]   = useState<"none"|"stack"|"register"|"double">("none");
  const [vmLevel,    setVmLevel]  = useState<"debug"|"normal"|"maximum">("normal");

  // L2
  const [strEncrypt, setStrEncrypt]  = useState(false);
  const [strSplit,   setStrSplit]    = useState(false);
  const [strByteArr, setStrByteArr]  = useState(false);
  const [strRotate,  setStrRotate]   = useState(false);
  const [strFeistel, setStrFeistel]  = useState(false);
  const [strTable,   setStrTable]    = useState(false);
  const [strScramble,setStrScramble] = useState(false);
  const [strLfsr,    setStrLfsr]     = useState(false);
  const [strDynamic, setStrDynamic]  = useState(false);

  // L3
  const [numObf,      setNumObf]      = useState(false);
  const [boolObf,     setBoolObf]     = useState(false);
  const [proxyGlob,   setProxyGlob]   = useState(false);
  const [opaquePred,  setOpaquePred]  = useState(false);
  const [junkBlocks,  setJunkBlocks]  = useState(false);
  const [doBlockWrap, setDoBlockWrap] = useState(false);
  const [revLogic,    setRevLogic]    = useState(false);
  const [loopMorpho,  setLoopMorpho]  = useState(false);

  // L4
  const [strReg,      setStrReg]      = useState(false);
  const [constGuard,  setConstGuard]  = useState(false);
  const [envIndir,    setEnvIndir]    = useState(false);
  const [wrapFn,      setWrapFn]      = useState(false);
  const [deadCode,    setDeadCode]    = useState(false);
  const [tamper,      setTamper]      = useState(false);
  const [deadStore,   setDeadStore]   = useState(false);
  const [floatArith,  setFloatArith]  = useState(false);
  const [hexLit,      setHexLit]      = useState(false);
  const [constHoist,  setConstHoist]  = useState(false);
  const [paramPad,    setParamPad]    = useState(false);
  const [selfClosure, setSelfClosure] = useState(false);

  // L5 VM hardening
  const [vmFakeH,    setVmFakeH]    = useState(false);
  const [vmConstX,   setVmConstX]   = useState(false);
  const [vmCanary,   setVmCanary]   = useState(false);
  const [vmJunk,     setVmJunk]     = useState(false);
  const [vmDisp,     setVmDisp]     = useState(false);
  const [vmRegPerm,  setVmRegPerm]  = useState(false);
  const [vmByteEnc,  setVmByteEnc]  = useState(false);
  const [vmPool,     setVmPool]     = useState(false);
  const [vmFakeImp,  setVmFakeImp]  = useState(false);
  const [vmPoly,     setVmPoly]     = useState(false);

  // L6
  const [antiDebug,  setAntiDebug]  = useState(false);
  const [antiHook,   setAntiHook]   = useState(false);
  const [antiDump,   setAntiDump]   = useState(false);
  const [timing,     setTiming]     = useState(false);
  const [stackDep,   setStackDep]   = useState(false);
  const [coroDet,    setCoroDet]    = useState(false);
  const [upvalTrap,  setUpvalTrap]  = useState(false);
  const [metatrap,   setMetatrap]   = useState(false);
  const [envIso,     setEnvIso]     = useState(false);
  const [hookCount,  setHookCount]  = useState(false);
  const [gcPress,    setGcPress]    = useState(false);
  const [jitDet,     setJitDet]     = useState(false);
  const [memGuard,   setMemGuard]   = useState(false);

  // L7
  const [watermark, setWatermark] = useState(false);

  // L8
  const [multiChain,  setMultiChain]  = useState(false);
  const [integrity,   setIntegrity]   = useState(false);
  const [salted,      setSalted]      = useState(false);
  const [bootVerify,  setBootVerify]  = useState(false);
  const [selfHash,    setSelfHash]    = useState(false);
  const [envSeal,     setEnvSeal]     = useState(false);
  const [crcVerify,   setCrcVerify]   = useState(false);

  const { mutateAsync: obfuscateCode, isPending } = useObfuscateCode();

  // ── Preset application ──────────────────────────────────────────────────
  const applyPreset = useCallback((p: Preset) => {
    setPreset(p);
    const off = false, on = true;

    const setAll = (
      ren: boolean, pres: boolean, enc: boolean, scr: boolean, ol: boolean,
      ps: number, vmt: "none"|"stack"|"register"|"double", vml: "debug"|"normal"|"maximum",
      // L2
      se: boolean, ss: boolean, sb: boolean, sr: boolean, sf: boolean, st: boolean, sc: boolean, sl: boolean, sd: boolean,
      // L3
      no: boolean, bo: boolean, pg: boolean, op: boolean, jb: boolean, dw: boolean, rl: boolean, lm: boolean,
      // L4
      sre: boolean, cg: boolean, ei: boolean, wf: boolean, dc: boolean, ta: boolean, ds: boolean, fa: boolean, hl: boolean, ch: boolean, pp: boolean, scl: boolean,
      // L5
      vfh: boolean, vcx: boolean, vc: boolean, vj: boolean, vd: boolean, vrp: boolean, vbe: boolean, vpl: boolean, vfi: boolean, vpy: boolean,
      // L6
      ad: boolean, ah: boolean, adu: boolean, ti: boolean, stk: boolean, co: boolean, uv: boolean, mt: boolean, ei2: boolean, hc: boolean, gc: boolean, jit: boolean, mg: boolean,
      // L7
      wm: boolean,
      // L8
      mc: boolean, int: boolean, slt: boolean, bv: boolean, sh: boolean, es: boolean, crc: boolean,
    ) => {
      setRename(ren); setPreserve(pres); setEncodeStr(enc); setScramble(scr); setOneLine(ol); setPasses(ps); setVmType(vmt); setVmLevel(vml);
      setStrEncrypt(se); setStrSplit(ss); setStrByteArr(sb); setStrRotate(sr); setStrFeistel(sf); setStrTable(st); setStrScramble(sc); setStrLfsr(sl); setStrDynamic(sd);
      setNumObf(no); setBoolObf(bo); setProxyGlob(pg); setOpaquePred(op); setJunkBlocks(jb); setDoBlockWrap(dw); setRevLogic(rl); setLoopMorpho(lm);
      setStrReg(sre); setConstGuard(cg); setEnvIndir(ei); setWrapFn(wf); setDeadCode(dc); setTamper(ta); setDeadStore(ds); setFloatArith(fa); setHexLit(hl); setConstHoist(ch); setParamPad(pp); setSelfClosure(scl);
      setVmFakeH(vfh); setVmConstX(vcx); setVmCanary(vc); setVmJunk(vj); setVmDisp(vd); setVmRegPerm(vrp); setVmByteEnc(vbe); setVmPool(vpl); setVmFakeImp(vfi); setVmPoly(vpy);
      setAntiDebug(ad); setAntiHook(ah); setAntiDump(adu); setTiming(ti); setStackDep(stk); setCoroDet(co); setUpvalTrap(uv); setMetatrap(mt); setEnvIso(ei2); setHookCount(hc); setGcPress(gc); setJitDet(jit); setMemGuard(mg);
      setWatermark(wm);
      setMultiChain(mc); setIntegrity(int); setSalted(slt); setBootVerify(bv); setSelfHash(sh); setEnvSeal(es); setCrcVerify(crc);
    };

    if (p === "quick") {
      setAll(on,on,off,off,off,1,"none","debug", off,off,off,off,off,off,off,off,off, off,off,off,off,off,off,off,off, off,off,off,off,off,off,off,off,off,off,off,off, off,off,off,off,off,off,off,off,off,off, off,off,off,off,off,off,off,off,off,off,off,off,off, off, off,off,off,off,off,off,off);
    } else if (p === "std") {
      setAll(on,on,on,on,off,1,"stack","normal", on,on,off,off,off,off,off,off,off, on,on,on,off,off,off,off,off, on,off,on,off,off,off,off,off,off,off,off,off, off,off,off,off,off,off,off,off,off,off, off,off,off,off,off,off,off,off,off,off,off,off,off, off, off,off,off,off,off,off,off);
    } else if (p === "max") {
      setAll(on,on,on,on,off,2,"register","maximum", on,on,on,off,on,on,off,off,off, on,on,on,on,on,off,on,off, on,on,on,on,on,on,on,off,on,off,off,off, on,on,on,off,on,on,off,off,on,on, on,on,on,on,off,on,on,on,on,off,off,off,off, on, on,on,on,on,off,off,on);
    } else if (p === "ultra") {
      setAll(on,on,on,on,off,3,"double","maximum", on,on,on,on,on,on,on,on,on, on,on,on,on,on,on,on,off, on,on,on,on,on,on,on,on,on,on,on,on, on,on,on,on,on,on,on,on,on,on, on,on,on,on,on,on,on,on,on,on,on,on,on, on, on,on,on,on,on,on,on);
    }
  }, []);

  const markCustom = () => setPreset("custom");

  // ── Obfuscate handler ──────────────────────────────────────────────────
  const handleObfuscate = useCallback(async () => {
    setError(""); setOutput(""); setPasteUrl(""); setStats(null);
    if (!code.trim()) { setError("Lütfen önce bir Lua/Luau kodu girin."); return; }
    try {
      const opts: ObfuscateOptions = {
        noRename: !doRename, noPreserve: !doPreserve,
        encodeStrings: encodeStr, scramble, oneLine, passCount: passes,
        vmType, vmLevel,
        // L2
        stringEncrypt: strEncrypt, strSplit, strByteArray: strByteArr,
        strRotate, strFeistel, strTable, strScramble, strLfsr, strDynamic,
        // L3
        obfuscateNumbers: numObf, obfuscateBooleans: boolObf, proxyGlobals: proxyGlob,
        opaquePredicates: opaquePred, junkBlocks, doBlockWrap, reverseLogic: revLogic, loopMorpho,
        // L4
        injectGarbage: strReg, opaquePreamble: constGuard, envIndirection: envIndir,
        wrapFunction: wrapFn, deadCode, antiTamper: tamper,
        deadStoreInsert: deadStore, floatArithmetic: floatArith, hexLiterals: hexLit,
        constHoist, paramPadding: paramPad, selfClosureRef: selfClosure,
        // L5
        vmFakeHandlers: vmFakeH, vmConstXor: vmConstX, vmStackCanary: vmCanary,
        vmJunkNops: vmJunk, vmDispatchObf: vmDisp, vmRegPermute: vmRegPerm,
        vmByteEncrypt: vmByteEnc, vmPoolSplit: vmPool, vmFakeImports: vmFakeImp, vmPolyHandler: vmPoly,
        // L6
        antiDebug, antiHook, antiDump,
        timingDetect: timing, stackDepthCheck: stackDep, coroutineDetect: coroDet,
        upvalTrap, metatrapPoison: metatrap, envIsolate: envIso,
        hookCountLimit: hookCount, gcPressure: gcPress, jitDetect: jitDet, memoryGuard: memGuard,
        // L7
        watermark,
        // L8
        multiChainTamper: multiChain, integrityCheck: integrity, saltedChains: salted,
        bootVerification: bootVerify, selfHashCheck: selfHash, envSeal, crcVerify,
      };
      const result = await obfuscateCode({ data: { code, options: opts } });
      setOutput(result.output);
      setStats(result.stats);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Bir hata oluştu.");
    }
  }, [code, doRename, doPreserve, encodeStr, scramble, oneLine, passes, vmType, vmLevel, strEncrypt, strSplit, strByteArr, strRotate, strFeistel, strTable, strScramble, strLfsr, strDynamic, numObf, boolObf, proxyGlob, opaquePred, junkBlocks, doBlockWrap, revLogic, loopMorpho, strReg, constGuard, envIndir, wrapFn, deadCode, tamper, deadStore, floatArith, hexLit, constHoist, paramPad, selfClosure, vmFakeH, vmConstX, vmCanary, vmJunk, vmDisp, vmRegPerm, vmByteEnc, vmPool, vmFakeImp, vmPoly, antiDebug, antiHook, antiDump, timing, stackDep, coroDet, upvalTrap, metatrap, envIso, hookCount, gcPress, jitDet, memGuard, watermark, multiChain, integrity, salted, bootVerify, selfHash, envSeal, crcVerify, obfuscateCode]);

  const handleCopy = async () => {
    if (!output) return;
    await navigator.clipboard.writeText(output);
    setCopying(true); setTimeout(() => setCopying(false), 1400);
  };

  const handlePaste = async () => {
    if (!output) return;
    setPasting(true);
    try {
      const r = await fetch("/api/paste", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: output }) });
      const d = await r.json() as { pasteUrl?: string; error?: string };
      if (d.pasteUrl) setPasteUrl(d.pasteUrl); else setError(d.error ?? "Paste hatası");
    } finally { setPasting(false); }
  };

  const score = stats?.strengthScore ?? 0;
  const scoreColor = score >= 85 ? "bg-violet-500" : score >= 65 ? "bg-blue-500" : score >= 40 ? "bg-yellow-500" : "bg-gray-600";
  const scoreLabel = score >= 85 ? "ULTRA" : score >= 65 ? "GÜÇLÜ" : score >= 40 ? "ORTA" : "ZAYIF";

  let _swIdx = 0;
  const sw = (label: string, desc: string, val: boolean, set: (v: boolean) => void) => (
    <SwitchRow key={`sw-${_swIdx++}-${label}`} label={label} desc={desc} checked={val} onChange={v => { set(v); markCustom(); }} />
  );

  return (
    <div className="flex h-screen bg-gray-950 text-gray-100 overflow-hidden font-sans">

      {/* ── SIDEBAR ── */}
      <aside className="w-[300px] flex-shrink-0 border-r border-gray-800 flex flex-col bg-gray-950 overflow-hidden">

        {/* Header */}
        <div className="px-4 py-3 border-b border-gray-800 bg-gray-900/60 flex-shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-base">🛡️</span>
            <span className="font-bold text-violet-400 text-sm tracking-wide">Eternal Protection</span>
            <span className="ml-auto text-[10px] text-gray-600 font-mono">v3.0</span>
          </div>
          <div className="text-[10px] text-gray-600 mt-0.5">8-Layer Lua/Luau Obfuscator • 50+ Özellik</div>
        </div>

        {/* Presets */}
        <div className="px-3 py-2.5 border-b border-gray-800 bg-gray-900/30 flex-shrink-0">
          <div className="text-[10px] text-gray-600 uppercase tracking-widest mb-1.5">Koruma Profili</div>
          <div className="grid grid-cols-4 gap-1">
            {(["quick","std","max","ultra"] as Preset[]).map(p => (
              <button key={p} type="button"
                onClick={() => applyPreset(p)}
                className={`py-1.5 rounded text-[10px] font-bold transition-all uppercase ${preset === p ? "bg-violet-600 text-white" : "bg-gray-800 text-gray-400 hover:bg-gray-700"}`}
              >
                {p === "ultra" ? "ULTRA🔥" : p.toUpperCase()}
              </button>
            ))}
          </div>
          {preset === "custom" && <div className="text-[10px] text-violet-400 mt-1.5">✦ Özel yapılandırma aktif</div>}
        </div>

        {/* Scrollable options */}
        <div className="flex-1 overflow-y-auto px-3 pb-8">

          {/* L1 */}
          <LayerBadge id="L1" title="SOURCE PREPROCESSING" icon="⚙️" color="blue" />
          {sw("Rename Locals","Tüm local değişkenleri karmaşık adlarla yeniden adlandır",doRename,setRename)}
          {sw("Preserve Globals","Global isimleri koru — uyumluluk garantisi",doPreserve,setPreserve)}
          {sw("Encode Strings (AST)","AST düzeyinde string literal encoding",encodeStr,setEncodeStr)}
          {sw("Scramble Control Flow (AST)","AST düzeyinde kontrol akışı karıştırma",scramble,setScramble)}
          {sw("One-Line Output","Tüm çıktıyı tek satıra sıkıştır",oneLine,setOneLine)}

          <div className="flex items-center justify-between mt-2 mb-1">
            <span className="text-[10px] text-gray-500">Multi-Pass Sayısı</span>
            <div className="flex gap-0.5">
              {[1,2,3,4,5].map(n => (
                <button key={n} type="button" onClick={() => { setPasses(n); markCustom(); }}
                  className={`w-6 h-6 rounded text-[10px] font-bold transition-all ${passes === n ? "bg-violet-600 text-white" : "bg-gray-800 text-gray-400 hover:bg-gray-700"}`}
                >{n}</button>
              ))}
            </div>
          </div>

          <div className="mt-2">
            <div className="text-[10px] text-gray-500 mb-1">VM Motoru</div>
            <div className="grid grid-cols-2 gap-1 mb-1">
              {(["none","stack","register","double"] as const).map(t => (
                <button key={t} type="button" onClick={() => { setVmType(t); markCustom(); }}
                  className={`py-1 rounded text-[10px] font-semibold transition-all ${vmType === t ? "bg-violet-600 text-white" : "bg-gray-800 text-gray-400 hover:bg-gray-700"}`}
                >
                  {t === "none" ? "VM Yok" : t === "stack" ? "Stack VM" : t === "register" ? "Register VM" : "⚡ Double VM"}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(["debug","normal","maximum"] as const).map(l => (
                <button key={l} type="button" onClick={() => { setVmLevel(l); markCustom(); }}
                  className={`py-1 rounded text-[10px] font-semibold transition-all ${vmLevel === l ? "bg-violet-600 text-white" : "bg-gray-800 text-gray-400 hover:bg-gray-700"}`}
                >
                  {l === "debug" ? "Debug" : l === "normal" ? "Normal" : "Maksimum"}
                </button>
              ))}
            </div>
          </div>

          {/* L2 */}
          <LayerBadge id="L2" title="STRING ENCRYPTION" icon="🔐" color="violet" />
          {sw("XOR Stream Cipher","Kayan anahtarlı XOR: c=(m+k)%256, k=(k×37+83)%256",strEncrypt,setStrEncrypt)}
          {sw("String Split","\"hello\" → (\"hel\"..\"lo\") rastgele bölme noktaları",strSplit,setStrSplit)}
          {sw("Byte Array","string.char(104,101,108,...) byte dizisine dönüştür",strByteArr,setStrByteArr)}
          {sw("ROT-N Cipher","Alfa karakterleri için per-string ROT-N şifreleme",strRotate,setStrRotate)}
          {sw("Feistel Network","4-round Feistel blok şifresi (L,R byte çifti)",strFeistel,setStrFeistel)}
          {sw("Dispatch Table","Tüm stringler merkezi şifreli hash tablosuna alınır",strTable,setStrTable)}
          {sw("Reverse+XOR","Baytları ters çevir + kayan XOR kombinasyon şifresi",strScramble,setStrScramble)}
          {sw("LFSR Cipher","16-bit Galois LFSR tabanlı stream cipher",strLfsr,setStrLfsr)}
          {sw("Dynamic Build","Her karakter ayrı math işlemi: string.char(enc-off)",strDynamic,setStrDynamic)}

          {/* L3 */}
          <LayerBadge id="L3" title="CONTROL FLOW SCRAMBLING" icon="🌀" color="cyan" />
          <div className="text-[10px] text-violet-300/70 bg-violet-500/10 border border-violet-500/20 rounded px-2 py-1 mb-1.5">
            ✦ VM aktif olsa bile tüm L3 özellikleri çalışır
          </div>
          {sw("Number MBA","42 → ((38+4)-0) karışık boolean aritmetiği",numObf,setNumObf)}
          {sw("Boolean Mutation","true → (1==1), false → (1==2)",boolObf,setBoolObf)}
          {sw("Proxy Globals","print/type/pairs → _epg_xxx aliased locals",proxyGlob,setProxyGlob)}
          {sw("Opaque Predicates","Daima-true karmaşık math guard'ları enjekte et",opaquePred,setOpaquePred)}
          {sw("Junk Blocks","if(0==(0+1))then ... end — ulaşılamaz kod blokları",junkBlocks,setJunkBlocks)}
          {sw("Do-End Wrap","do end kapsam separatörleri araya enjekte et",doBlockWrap,setDoBlockWrap)}
          {sw("Reverse Logic","if x==y → if not(x~=y) then — koşul tersine çevirme",revLogic,setRevLogic)}
          {sw("Loop Morpho","for döngülerini while state-machine'e dönüştür",loopMorpho,setLoopMorpho)}

          {/* L4 */}
          <LayerBadge id="L4" title="SUPER OPERATORS & MUTATION" icon="⚡" color="orange" />
          <div className="text-[10px] text-violet-300/70 bg-violet-500/10 border border-violet-500/20 rounded px-2 py-1 mb-1.5">
            ✦ VM aktif olsa bile tüm L4 mutasyonlar çalışır
          </div>
          {sw("String Registry","stdlib fonksiyonları karmaşık local isimlere alınır",strReg,setStrReg)}
          {sw("Constant Guards","k²-k=k(k-1) matematiksel doğrulama zincirleri",constGuard,setConstGuard)}
          {sw("Env Indirection","pcall/type/tostring başvuruları local upvalue'lara",envIndir,setEnvIndir)}
          {sw("IIFE Wrapper","Script → anonim self-invoking function (closure)",wrapFn,setWrapFn)}
          {sw("Dead Code (AST)","AST seviyesinde pasif dead branch enjeksiyonu",deadCode,setDeadCode)}
          {sw("Anti-Tamper (3-chain)","k²-k, fark-kareler, Gauss toplamı zincirleri",tamper,setTamper)}
          {sw("Dead Store Insert","Hiç okunmayan local atamalar (gürültü değişkenleri)",deadStore,setDeadStore)}
          {sw("Float Arithmetic","42 → math.floor(42+0.0001) float encoding",floatArith,setFloatArith)}
          {sw("Hex Literals","255 → 0xff decimal'ı hex gösterimine çevir",hexLit,setHexLit)}
          {sw("Constant Hoisting","Tekrarlanan sabitler şifreli upvalue'lara taşınır",constHoist,setConstHoist)}
          {sw("Param Padding","Fonksiyon imzalarına kullanılmayan sahte parametre ekle",paramPad,setParamPad)}
          {sw("Self-Closure Ref","Kendine referans veren upvalue closure enjeksiyonu",selfClosure,setSelfClosure)}

          {/* L5 */}
          <LayerBadge id="L5" title="VM ENGINE HARDENING" icon="🖥️" color="blue" />
          {sw("Fake Opcode Handlers","VM dispatch'e 15+ ulaşılamaz sahte handler enjekte et",vmFakeH,setVmFakeH)}
          {sw("VM Constant XOR","VM sabitleri per-chunk anahtar ile XOR şifreleme",vmConstX,setVmConstX)}
          {sw("VM Stack Canary","VM çalıştırma döngüsü öncesi stack canary doğrulama",vmCanary,setVmCanary)}
          {sw("VM Junk NOPs","Handler blokları arası no-op junk dizileri enjekte et",vmJunk,setVmJunk)}
          {sw("VM Dispatch Obf","VM opcode dispatch tablosuna dolaylı katman ekle",vmDisp,setVmDisp)}
          {sw("VM Register Permute","Sanal register ID atamalarını rastgele permüte et",vmRegPerm,setVmRegPerm)}
          {sw("VM Bytecode Encrypt","VM bytecode dizisini per-session anahtarla şifrele",vmByteEnc,setVmByteEnc)}
          {sw("VM Pool Split","VM sabit havuzunu birden fazla alt tabloya böl",vmPool,setVmPool)}
          {sw("VM Fake Imports","VM başlığına daima nil dönen sahte require() çağrıları",vmFakeImp,setVmFakeImp)}
          {sw("VM Poly Handler","Handler kodu her session'da farklı polymorphic seed ile",vmPoly,setVmPoly)}

          {/* L6 */}
          <LayerBadge id="L6" title="ANTI-DEBUG & ANTI-ANALYSIS" icon="🔒" color="red" />
          {sw("Anti-Debug Shield","debug.sethook hook trap + getinfo stack doğrulama",antiDebug,setAntiDebug)}
          {sw("Anti-Hook Detection","Fonksiyonlarda __call metatable hook taraması",antiHook,setAntiHook)}
          {sw("Anti-Dump","string.dump zehirler — bytecode dump'ı engeller",antiDump,setAntiDump)}
          {sw("Timing Detection","os.clock() ile execution timing anomali tespiti",timing,setTiming)}
          {sw("Stack Depth Check","Çağrı yığını derinliği doğrulama (debugger nesting)",stackDep,setStackDep)}
          {sw("Coroutine Detect","Coroutine tabanlı debugger tespiti (coroutine.running)",coroDet,setCoroDet)}
          {sw("Upvalue Poison Trap","Kritik closure'lara zehirlenmiş upvalue tuzakları",upvalTrap,setUpvalTrap)}
          {sw("Metatable Poison","Kritik tablolarda __index/__newindex yakalama",metatrap,setMetatrap)}
          {sw("Env Isolation","İzole _ENV sandbox'ta kontrollü global erişim",envIso,setEnvIso)}
          {sw("Hook Count Limit","Debug hook sayısını izle, eşik aşılırsa iptal et",hookCount,setHookCount)}
          {sw("GC Pressure","Geçici GC baskısı ile bellek analizini boz",gcPress,setGcPress)}
          {sw("JIT Detection","LuaJIT ortam tespiti vs standart Lua runtime",jitDet,setJitDet)}
          {sw("Memory Guard","Bellek düzeni doğrulama — beklenmedik tablo adres formatı",memGuard,setMemGuard)}

          {/* L7 */}
          <LayerBadge id="L7" title="WATERMARK & FINGERPRINT" icon="💧" color="yellow" />
          {sw("Session Fingerprint","Şifreli oturum parmak izini görünmez dead bytecode'a göm",watermark,setWatermark)}

          {/* L8 */}
          <LayerBadge id="L8" title="ANTI-TAMPER & INTEGRITY" icon="🛡️" color="green" />
          {sw("Multi-Chain Tamper (8x)","8-chain bağımsız anti-tamper (standart 3-chain'e karşı)",multiChain,setMultiChain)}
          {sw("Anti-Tamper (3-chain)","k²-k + fark-kareler + Gauss toplamı zincirleri",tamper,setTamper)}
          {sw("CRC Polynomial Verify","Polinom hash — dispatch sabitlerinin CRC doğrulaması",crcVerify,setCrcVerify)}
          {sw("Integrity Hash","Runtime'da anahtar sabitlerin hash doğrulaması",integrity,setIntegrity)}
          {sw("Salted Chains","Per-session rastgele salt ile tuzlanmış anti-tamper",salted,setSalted)}
          {sw("Boot Verification","Başlangıçta tam Lua stdlib bütünlüğünü doğrula",bootVerify,setBootVerify)}
          {sw("Self Hash Check","Kritik stdlib fonksiyonları closure upvalue hash doğrulama",selfHash,setSelfHash)}
          {sw("Env Seal","Kritik upvalue'ları dışarıdan değiştirilmeye karşı mühürle",envSeal,setEnvSeal)}

        </div>
      </aside>

      {/* ── MAIN EDITOR ── */}
      <main className="flex-1 flex flex-col overflow-hidden min-w-0">

        {/* Top bar */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-gray-800 bg-gray-900/50 flex-shrink-0">
          <button type="button"
            onClick={handleObfuscate}
            disabled={isPending}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-violet-600 hover:bg-violet-500 disabled:bg-violet-800 disabled:cursor-not-allowed text-white rounded-lg font-semibold text-sm transition-colors"
          >
            {isPending
              ? <><span className="inline-block w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Obfuscate ediliyor...</>
              : <><span>🚀</span> Obfuscate Et</>
            }
          </button>

          {output && <>
            <button type="button" onClick={handleCopy}
              className="flex items-center gap-1 px-3 py-1.5 bg-gray-800 hover:bg-gray-700 rounded-lg text-sm text-gray-300 transition-colors"
            >{copying ? "✓ Kopyalandı" : "📋 Kopyala"}</button>
            <button type="button" onClick={handlePaste} disabled={pasting}
              className="flex items-center gap-1 px-3 py-1.5 bg-gray-800 hover:bg-gray-700 disabled:opacity-50 rounded-lg text-sm text-gray-300 transition-colors"
            >{pasting ? "⏳ Yükleniyor..." : "🔗 Paste.dev"}</button>
            {pasteUrl && <a href={pasteUrl} target="_blank" rel="noreferrer" className="text-xs text-violet-400 hover:underline truncate max-w-[180px]">{pasteUrl}</a>}
          </>}

          {stats && (
            <div className="ml-auto flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-gray-500">Koruma</span>
                <div className="w-28 h-1.5 bg-gray-800 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${scoreColor}`} style={{ width: `${score}%` }} />
                </div>
                <span className="text-xs font-bold text-gray-200">{score}/100</span>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${score >= 85 ? "bg-violet-500/20 text-violet-300" : score >= 65 ? "bg-blue-500/20 text-blue-300" : "bg-yellow-500/20 text-yellow-300"}`}>{scoreLabel}</span>
              </div>
              <div className="text-xs text-gray-600 border-l border-gray-800 pl-3">
                {stats.inputLines.toLocaleString()} → {stats.outputLines.toLocaleString()} satır • {(stats.outputChars / 1024).toFixed(1)} KB
              </div>
            </div>
          )}
        </div>

        {/* Error */}
        {error && (
          <div className="mx-4 mt-2.5 px-3 py-2 bg-red-900/40 border border-red-700/40 rounded-lg text-sm text-red-300 flex items-start gap-2 flex-shrink-0">
            <span>⚠️</span><span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError("")} className="text-red-500 hover:text-red-300 flex-shrink-0">✕</button>
          </div>
        )}

        {/* Editors */}
        <div className="flex-1 flex gap-3 p-4 overflow-hidden min-h-0">
          {/* Input */}
          <div className="flex-1 flex flex-col min-w-0">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Kaynak Kod (Lua / Luau)</span>
              {code && <span className="text-[10px] text-gray-600">{code.split("\n").length} satır</span>}
            </div>
            <textarea
              value={code}
              onChange={e => setCode(e.target.value)}
              spellCheck={false}
              placeholder={`-- Lua veya Luau kodunuzu buraya yapıştırın\n-- Luau: +=, -=, //=, ..= otomatik normalize edilir\n\nprint("Hello, Eternal Protection!")\n\nlocal function fib(n)\n  if n <= 1 then return n end\n  return fib(n-1) + fib(n-2)\nend\n\nfor i = 0, 10 do\n  print(i, fib(i))\nend`}
              className="flex-1 bg-gray-900 border border-gray-800 rounded-xl px-4 py-3 font-mono text-sm text-gray-200 resize-none focus:outline-none focus:ring-1 focus:ring-violet-600/60 placeholder:text-gray-700 leading-relaxed"
            />
          </div>

          {/* Output */}
          <div className="flex-1 flex flex-col min-w-0">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Obfuscated Çıktı</span>
              {output && <span className="text-[10px] text-gray-600">{output.split("\n").length} satır • {(output.length / 1024).toFixed(1)} KB</span>}
            </div>
            <textarea
              readOnly
              value={isPending ? "" : output}
              placeholder={isPending ? "⏳ Obfuscate ediliyor..." : "Çıktı burada görünecek..."}
              spellCheck={false}
              className="flex-1 bg-gray-900 border border-gray-800 rounded-xl px-4 py-3 font-mono text-sm text-gray-300 resize-none focus:outline-none placeholder:text-gray-700 leading-relaxed"
            />
          </div>
        </div>
      </main>
    </div>
  );
}
