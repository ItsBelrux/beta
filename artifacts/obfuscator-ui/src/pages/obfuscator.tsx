import { useState, useEffect, useCallback } from "react";
import { 
  Copy, Download, Upload, TerminalSquare, Settings2, Play, AlertCircle, 
  FileCode2, ExternalLink, Trash2, Check, X, Shield, Cpu, Gauge, Zap,
  Bug, Fingerprint, Lock
} from "lucide-react";
import { useObfuscateCode, useUploadPaste } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { useToast } from "@/hooks/use-toast";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { ObfuscateStats, ObfuscateOptionsVmType, ObfuscateOptionsVmLevel } from "@workspace/api-zod/src/generated/types";

type Preset = "custom" | "quick" | "standard" | "maximum" | "ultra";

export default function ObfuscatorPage() {
  const { toast } = useToast();
  
  // State
  const [code, setCode] = useState<string>("");
  const [output, setOutput] = useState<string>("");
  const [stats, setStats] = useState<ObfuscateStats | null>(null);
  
  // Options state - Core
  const [renameLocals, setRenameLocals] = useState<boolean>(true);
  const [preserveGlobals, setPreserveGlobals] = useState<boolean>(true);
  const [encodeStrings, setEncodeStrings] = useState<boolean>(false);
  const [scrambleControlFlow, setScrambleControlFlow] = useState<boolean>(false);
  const [oneLineOutput, setOneLineOutput] = useState<boolean>(false);
  
  // Options state - Advanced
  const [injectGarbage, setInjectGarbage] = useState<boolean>(false);
  const [obfuscateNumbers, setObfuscateNumbers] = useState<boolean>(false);
  const [obfuscateBooleans, setObfuscateBooleans] = useState<boolean>(false);
  const [wrapFunction, setWrapFunction] = useState<boolean>(false);
  const [proxyGlobals, setProxyGlobals] = useState<boolean>(false);
  const [antiTamper, setAntiTamper] = useState<boolean>(false);
  const [envIndirection, setEnvIndirection] = useState<boolean>(false);
  const [deadCode, setDeadCode] = useState<boolean>(false);
  const [opaquePreamble, setOpaquePreamble] = useState<boolean>(false);
  // Layer 2 — String Encryption
  const [stringEncrypt, setStringEncrypt] = useState<boolean>(false);
  // Layer 6 — Anti-Debug Shields
  const [antiDebug, setAntiDebug] = useState<boolean>(false);
  const [antiHook, setAntiHook] = useState<boolean>(false);
  const [antiDump, setAntiDump] = useState<boolean>(false);
  // Layer 7 — Watermark
  const [watermark, setWatermark] = useState<boolean>(false);

  // Options state - VM
  const [vmType, setVmType] = useState<ObfuscateOptionsVmType>("none");
  const [vmLevel, setVmLevel] = useState<ObfuscateOptionsVmLevel>("normal");
  const [passCount, setPassCount] = useState<number>(1);

  // UI state
  const [activePreset, setActivePreset] = useState<Preset>("custom");
  const [isDragging, setIsDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pasteCopied, setPasteCopied] = useState(false);

  // API Hooks
  const obfuscateMutation = useObfuscateCode();
  const pasteMutation = useUploadPaste();

  const resetAll = (extras?: Partial<{
    vmT: ObfuscateOptionsVmType; vmL: ObfuscateOptionsVmLevel; passes: number;
    rename: boolean; preserve: boolean; enc: boolean; scr: boolean; oneline: boolean;
    junk: boolean; nums: boolean; bools: boolean; wrap: boolean; proxy: boolean;
    tamper: boolean; env: boolean; dead: boolean; opaque: boolean;
    strEnc: boolean; dbg: boolean; hook: boolean; dump: boolean; wm: boolean;
  }>) => {
    const d = { vmT: "none" as ObfuscateOptionsVmType, vmL: "normal" as ObfuscateOptionsVmLevel,
      passes: 1, rename: true, preserve: true, enc: false, scr: false, oneline: false,
      junk: false, nums: false, bools: false, wrap: false, proxy: false, tamper: false,
      env: false, dead: false, opaque: false, strEnc: false, dbg: false, hook: false,
      dump: false, wm: false, ...extras };
    setPassCount(d.passes); setRenameLocals(d.rename); setPreserveGlobals(d.preserve);
    setEncodeStrings(d.enc); setScrambleControlFlow(d.scr); setOneLineOutput(d.oneline);
    setVmType(d.vmT); setVmLevel(d.vmL);
    setInjectGarbage(d.junk); setObfuscateNumbers(d.nums); setObfuscateBooleans(d.bools);
    setWrapFunction(d.wrap); setProxyGlobals(d.proxy); setAntiTamper(d.tamper);
    setEnvIndirection(d.env); setDeadCode(d.dead); setOpaquePreamble(d.opaque);
    setStringEncrypt(d.strEnc); setAntiDebug(d.dbg); setAntiHook(d.hook);
    setAntiDump(d.dump); setWatermark(d.wm);
  };

  const handleApplyPreset = (preset: Preset) => {
    setActivePreset(preset);
    if (preset === "quick") {
      resetAll({ rename: true, preserve: true });
    } else if (preset === "standard") {
      resetAll({
        passes: 2, vmT: "stack", vmL: "normal",
        enc: true, scr: true, junk: true, proxy: true,
        nums: true, wrap: true, env: true, dead: true,
        strEnc: true,
      });
    } else if (preset === "maximum") {
      resetAll({
        passes: 5, vmT: "register", vmL: "maximum",
        enc: true, scr: true, junk: true, proxy: true, nums: true, bools: true,
        wrap: true, tamper: true, env: true, dead: true, opaque: true,
        strEnc: true, dbg: true, hook: true, dump: true, wm: true,
      });
    } else if (preset === "ultra") {
      resetAll({
        passes: 3, vmT: "double", vmL: "maximum",
        enc: true, scr: true,
        strEnc: true, dbg: true, hook: true, dump: true, wm: true,
      });
    }
  };

  // When any individual setting changes manually, switch to custom preset
  const markCustom = () => {
    if (activePreset !== "custom") setActivePreset("custom");
  };

  const handleObfuscate = useCallback(() => {
    if (!code.trim()) {
      toast({
        title: "No code provided",
        description: "Please enter some Lua code to obfuscate.",
        variant: "destructive"
      });
      return;
    }

    obfuscateMutation.mutate(
      {
        data: {
          code,
          options: {
            noRename: !renameLocals,
            noPreserve: !preserveGlobals,
            encodeStrings,
            scramble: scrambleControlFlow,
            oneLine: oneLineOutput,
            vmType,
            vmLevel: vmType !== "none" ? vmLevel : undefined,
            passCount,
            injectGarbage,
            obfuscateNumbers,
            obfuscateBooleans,
            wrapFunction,
            proxyGlobals,
            antiTamper,
            envIndirection,
            deadCode,
            opaquePreamble,
            stringEncrypt,
            antiDebug,
            antiHook,
            antiDump,
            watermark,
          }
        }
      },
      {
        onSuccess: (data: any) => {
          setOutput(data.output);
          setStats(data.stats);
          toast({
            title: "Obfuscation Complete",
            description: "Your code has been successfully obfuscated.",
          });
        },
        onError: (err) => {
          console.error("Obfuscation error:", err);
        }
      }
    );
  }, [
    code, renameLocals, preserveGlobals, encodeStrings, scrambleControlFlow,
    oneLineOutput, vmType, vmLevel, passCount, injectGarbage, obfuscateNumbers,
    obfuscateBooleans, wrapFunction, proxyGlobals, antiTamper, envIndirection,
    deadCode, opaquePreamble, stringEncrypt, antiDebug, antiHook, antiDump,
    watermark, obfuscateMutation, toast
  ]);

  // Keyboard Shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        handleObfuscate();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleObfuscate]);

  const handleCopy = async () => {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      toast({
        title: "Copied to clipboard",
        description: "Obfuscated code has been copied.",
      });
    } catch (err) {
      toast({
        title: "Copy failed",
        description: "Could not copy to clipboard.",
        variant: "destructive"
      });
    }
  };

  const handleDownload = () => {
    if (!output) return;
    const blob = new Blob([output], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `protected_${Date.now()}.lua`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleUploadPaste = () => {
    if (!output) return;
    pasteMutation.mutate(
      { data: { code: output } },
      {
        onSuccess: async (data: any) => {
          toast({
            title: "Uploaded successfully",
            description: "Your code is now available on pastes.dev",
          });
          try {
            await navigator.clipboard.writeText(data.rawUrl);
          } catch (e) {}
        }
      }
    );
  };

  const handleCopyPasteUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setPasteCopied(true);
      setTimeout(() => setPasteCopied(false), 2000);
      toast({ title: "URL copied to clipboard" });
    } catch (e) {}
  };

  // Drag and drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      const validExtensions = ['.lua', '.luau', '.txt'];
      const isValid = validExtensions.some(ext => file.name.toLowerCase().endsWith(ext));
      
      if (!isValid) {
        toast({
          title: "Invalid file type",
          description: "Please drop a .lua, .luau, or .txt file.",
          variant: "destructive"
        });
        return;
      }

      const reader = new FileReader();
      reader.onload = (event) => {
        const result = event.target?.result;
        if (typeof result === "string") {
          setCode(result);
          toast({
            title: "File loaded",
            description: `Loaded ${file.name} successfully.`,
          });
        }
      };
      reader.readAsText(file);
    }
  };

  const clearInput = () => {
    setCode("");
  };

  const clearOutput = () => {
    setOutput("");
    setStats(null);
    pasteMutation.reset();
  };

  // Strength gauge calculations
  const getStrengthLabel = (score: number) => {
    if (score <= 30) return "WEAK";
    if (score <= 55) return "MODERATE";
    if (score <= 80) return "STRONG";
    return "UNBREAKABLE";
  };

  const getStrengthColor = (score: number) => {
    if (score <= 30) return "bg-red-500";
    if (score <= 55) return "bg-orange-500";
    if (score <= 80) return "bg-yellow-500";
    return "bg-green-500";
  };
  
  const getStrengthTextColor = (score: number) => {
    if (score <= 30) return "text-red-500";
    if (score <= 55) return "text-orange-500";
    if (score <= 80) return "text-yellow-500";
    return "text-green-500";
  };

  // Stats formatting
  const lineCount = code.split('\n').length;
  const charCount = code.length;

  return (
    <div className="min-h-[100dvh] bg-background text-foreground flex flex-col font-sans">
      {/* Header */}
      <header className="border-b border-border bg-card px-6 py-4 flex items-center justify-between z-10 sticky top-0 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="bg-primary/10 p-2 rounded-md border border-primary/20 text-primary shadow-[0_0_15px_rgba(0,255,64,0.15)]">
            <TerminalSquare size={24} />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-primary flex items-center gap-2">
              ETERNAL PROTECTION
              <Badge variant="outline" className="text-xs bg-primary/5 text-primary border-primary/30 font-mono font-normal">v2.0</Badge>
            </h1>
            <p className="text-xs text-muted-foreground font-mono hidden sm:block">ADVANCED LUA/LUAU OBFUSCATION ENGINE</p>
          </div>
        </div>
        
        <div className="flex items-center gap-4">
          <div className="hidden sm:flex text-xs font-mono text-muted-foreground items-center gap-1">
            <kbd className="px-1.5 py-0.5 border border-border rounded bg-background">Ctrl</kbd>+<kbd className="px-1.5 py-0.5 border border-border rounded bg-background">Enter</kbd>
          </div>
          <Button 
            onClick={handleObfuscate} 
            disabled={obfuscateMutation.isPending || !code.trim()}
            data-testid="button-obfuscate"
            className="gap-2 font-mono text-sm px-6 shadow-[0_0_20px_rgba(0,255,64,0.2)] hover:shadow-[0_0_30px_rgba(0,255,64,0.4)] transition-shadow transition-colors"
          >
            {obfuscateMutation.isPending ? (
              <div className="flex items-center gap-2">
                <span className="animate-pulse">PROCESSING...</span>
              </div>
            ) : (
              <>
                <Play size={16} />
                OBFUSCATE
              </>
            )}
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex overflow-hidden flex-col md:flex-row">
        
        {/* Left Sidebar: Options */}
        <aside className="w-full md:w-80 border-r border-border bg-card/50 flex flex-col overflow-y-auto">
          <div className="p-4 border-b border-border flex items-center gap-2 text-sm font-semibold tracking-wider text-muted-foreground uppercase sticky top-0 bg-card/95 backdrop-blur z-10">
            <Settings2 size={16} />
            Configuration
          </div>
          
          <div className="p-4 border-b border-border space-y-3">
            <Label className="text-xs font-mono text-primary/80 uppercase tracking-widest flex items-center gap-1">
              <Zap size={14} /> Presets
            </Label>
            <div className="grid grid-cols-4 gap-1.5">
              <Button 
                variant={activePreset === "quick" ? "default" : "outline"} 
                size="sm" 
                className="text-xs font-mono px-1"
                onClick={() => handleApplyPreset("quick")}
                data-testid="preset-quick"
              >
                QUICK
              </Button>
              <Button 
                variant={activePreset === "standard" ? "default" : "outline"} 
                size="sm" 
                className="text-xs font-mono px-1"
                onClick={() => handleApplyPreset("standard")}
                data-testid="preset-standard"
              >
                STD
              </Button>
              <Button 
                variant={activePreset === "maximum" ? "default" : "outline"} 
                size="sm" 
                className="text-xs font-mono px-1"
                onClick={() => handleApplyPreset("maximum")}
                data-testid="preset-maximum"
              >
                MAX
              </Button>
              <Button 
                variant={activePreset === "ultra" ? "default" : "outline"} 
                size="sm" 
                className={`text-xs font-mono px-1 ${activePreset === "ultra" ? "bg-red-600 hover:bg-red-700 border-red-500" : "border-red-500/50 text-red-400 hover:border-red-400 hover:text-red-300"}`}
                onClick={() => handleApplyPreset("ultra")}
                data-testid="preset-ultra"
              >
                ULTRA
              </Button>
            </div>
          </div>

          <div className="p-4 space-y-6 pb-12">

            {/* Layer badge helper */}
            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 1: Source Preprocessing (always active)  */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-primary/10 text-primary border border-primary/20 rounded px-1 font-bold text-[9px]">L1</span>
                Source Preprocessing
              </h3>
              <div className="flex flex-col gap-1.5">
                {[
                  { id: "rename-locals", label: "Rename Locals", val: renameLocals, set: setRenameLocals, testId: "switch-rename" },
                  { id: "preserve-globals", label: "Preserve Globals", val: preserveGlobals, set: setPreserveGlobals, testId: "switch-preserve" },
                  { id: "encode-strings", label: "AST String Encoding", val: encodeStrings, set: setEncodeStrings, testId: "switch-encode" },
                  { id: "scramble-cf", label: "AST Control Flow", val: scrambleControlFlow, set: setScrambleControlFlow, testId: "switch-scramble" },
                  { id: "oneline", label: "Minify Output", val: oneLineOutput, set: setOneLineOutput, testId: "switch-minify" },
                ].map(({ id, label, val, set, testId }) => (
                  <div key={id} className="flex items-center justify-between group">
                    <Label htmlFor={id} className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">{label}</Label>
                    <Switch id={id} checked={val} onCheckedChange={(v) => { set(v); markCustom(); }} data-testid={testId} />
                  </div>
                ))}
              </div>
            </div>

            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 2: Multi-Layer String Encryption          */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-primary/10 text-primary border border-primary/20 rounded px-1 font-bold text-[9px]">L2</span>
                String Encryption
              </h3>
              <div className="space-y-3">
                <div className="flex flex-col gap-1 group">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="str-encrypt" className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">XOR Stream Cipher</Label>
                    <Switch id="str-encrypt" checked={stringEncrypt} onCheckedChange={(v) => { setStringEncrypt(v); markCustom(); }} data-testid="switch-str-encrypt" />
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-tight">Rolling-key cipher: c=(m+k)%256, k=(k×37+83)%256. Lua 5.1 compat.</p>
                </div>
              </div>
            </div>

            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 3: Control Flow Scrambling                */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-primary/10 text-primary border border-primary/20 rounded px-1 font-bold text-[9px]">L3</span>
                Control Flow Scrambling
              </h3>
              {vmType !== "none" && (
                <div className="rounded border border-yellow-500/30 bg-yellow-500/5 px-2.5 py-1.5 text-[10px] font-mono text-yellow-400/80 leading-snug">
                  ⚠ VM aktif — L3 yalnızca VM kapalıyken geçerli
                </div>
              )}
              <div className="space-y-2.5">
                {[
                  { id: "obfuscate-numbers", label: "Number MBA", desc: "42 → ((38+4)-0) mixed boolean arithmetic", val: obfuscateNumbers, set: setObfuscateNumbers, testId: "switch-numbers" },
                  { id: "obfuscate-booleans", label: "Boolean Mutation", desc: "true → (1==1), false → (0~=0), not true…", val: obfuscateBooleans, set: setObfuscateBooleans, testId: "switch-booleans" },
                  { id: "proxy-globals", label: "Proxy Globals", desc: "print/type/pairs → _epg_xxx aliased locals", val: proxyGlobals, set: setProxyGlobals, testId: "switch-proxy" },
                ].map(({ id, label, desc, val, set, testId }) => (
                  <div key={id} className={`flex flex-col gap-0.5 group ${vmType !== "none" ? "opacity-40 pointer-events-none" : ""}`}>
                    <div className="flex items-center justify-between">
                      <Label htmlFor={id} className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">{label}</Label>
                      <Switch id={id} checked={val} onCheckedChange={(v) => { set(v); markCustom(); }} data-testid={testId} disabled={vmType !== "none"} />
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-tight">{desc}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 4: Preamble Guards & Super Operators      */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-primary/10 text-primary border border-primary/20 rounded px-1 font-bold text-[9px]">L4</span>
                Super Operators &amp; Guards
              </h3>
              {vmType !== "none" && (
                <div className="rounded border border-yellow-500/30 bg-yellow-500/5 px-2.5 py-1.5 text-[10px] font-mono text-yellow-400/80 leading-snug">
                  ⚠ VM aktif — L4 yalnızca VM kapalıyken geçerli
                </div>
              )}
              <div className="space-y-2.5">
                {[
                  { id: "inject-garbage", label: "String Registry", desc: "stdlib'ler obfuscated local isimlere alınır", val: injectGarbage, set: setInjectGarbage, testId: "switch-junk" },
                  { id: "opaque-preamble", label: "Constant Guards", desc: "k²-k=k(k-1) matematiksel guard zincirleri", val: opaquePreamble, set: setOpaquePreamble, testId: "switch-opaque" },
                  { id: "env-indirection", label: "Env Indirection", desc: "pcall/type/tostring başvuruları local'e alınır", val: envIndirection, set: setEnvIndirection, testId: "switch-env" },
                  { id: "wrap-function", label: "IIFE Wrapper", desc: "Script → anonim self-invoking function", val: wrapFunction, set: setWrapFunction, testId: "switch-wrap" },
                  { id: "dead-code", label: "Dead Code Injection", desc: "Pasif dead branch'ler — overhead yok", val: deadCode, set: setDeadCode, testId: "switch-deadcode" },
                ].map(({ id, label, desc, val, set, testId }) => (
                  <div key={id} className={`flex flex-col gap-0.5 group ${vmType !== "none" ? "opacity-40 pointer-events-none" : ""}`}>
                    <div className="flex items-center justify-between">
                      <Label htmlFor={id} className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">{label}</Label>
                      <Switch id={id} checked={val} onCheckedChange={(v) => { set(v); markCustom(); }} data-testid={testId} disabled={vmType !== "none"} />
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-tight">{desc}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 5: VM Engine                             */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-3">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-primary/10 text-primary border border-primary/20 rounded px-1 font-bold text-[9px]">L5</span>
                <Cpu size={12} /> VM Engine
              </h3>
              
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">VM Type</Label>
                <Select value={vmType} onValueChange={(val: ObfuscateOptionsVmType) => { setVmType(val); markCustom(); }} data-testid="select-vm">
                  <SelectTrigger className="font-mono text-xs bg-background">
                    <SelectValue placeholder="Select VM type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Disabled</SelectItem>
                    <SelectItem value="stack">Stack VM</SelectItem>
                    <SelectItem value="register">Register VM</SelectItem>
                    <SelectItem value="double">⚡ Double VM (MAX)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {vmType !== "none" && (
                <div className="space-y-2 animate-in fade-in slide-in-from-top-2 duration-300">
                  <Label className="text-sm">VM Level</Label>
                  <Select value={vmLevel} onValueChange={(val: ObfuscateOptionsVmLevel) => { setVmLevel(val); markCustom(); }} data-testid="select-vm-level">
                    <SelectTrigger className="font-mono text-xs bg-background">
                      <SelectValue placeholder="Select Level" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="debug">Debug</SelectItem>
                      <SelectItem value="normal">Normal</SelectItem>
                      <SelectItem value="maximum">Maximum</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="space-y-3 pt-2">
                <div className="flex justify-between items-center">
                  <Label className="text-sm">OBFUSCATION PASSES</Label>
                  <span className="font-mono text-xs text-primary bg-primary/10 px-2 py-0.5 rounded border border-primary/20">{passCount}</span>
                </div>
                <Slider 
                  value={[passCount]} 
                  onValueChange={(val) => { setPassCount(val[0]); markCustom(); }} 
                  max={5} 
                  min={1} 
                  step={1}
                  className="py-2"
                  data-testid="slider-passes"
                />
              </div>
            </div>

            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 6: Anti-Debug & Anti-Hook Shields         */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-red-500/20 text-red-400 border border-red-500/30 rounded px-1 font-bold text-[9px]">L6</span>
                <Bug size={12} className="text-red-400" /> Anti-Debug Shields
              </h3>
              <div className="space-y-2.5">
                <div className="flex flex-col gap-0.5 group">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="anti-debug" className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">Anti-Debug</Label>
                    <Switch id="anti-debug" checked={antiDebug} onCheckedChange={(v) => { setAntiDebug(v); markCustom(); }} data-testid="switch-anti-debug" />
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-tight">debug.sethook trap + getinfo validation + pcall integrity</p>
                </div>
                <div className="flex flex-col gap-0.5 group">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="anti-hook" className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">Anti-Hook</Label>
                    <Switch id="anti-hook" checked={antiHook} onCheckedChange={(v) => { setAntiHook(v); markCustom(); }} data-testid="switch-anti-hook" />
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-tight">Metatable __call hook detection on tostring/pairs/type/rawget</p>
                </div>
                <div className="flex flex-col gap-0.5 group">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="anti-dump" className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">Anti-Dump</Label>
                    <Switch id="anti-dump" checked={antiDump} onCheckedChange={(v) => { setAntiDump(v); markCustom(); }} data-testid="switch-anti-dump" />
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-tight">Poisons string.dump + loadstring sanity validation</p>
                </div>
              </div>
            </div>

            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 7: Watermark & Fingerprinting             */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded px-1 font-bold text-[9px]">L7</span>
                <Fingerprint size={12} className="text-blue-400" /> Watermark
              </h3>
              <div className="flex flex-col gap-0.5 group">
                <div className="flex items-center justify-between">
                  <Label htmlFor="watermark" className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">Session Fingerprint</Label>
                  <Switch id="watermark" checked={watermark} onCheckedChange={(v) => { setWatermark(v); markCustom(); }} data-testid="switch-watermark" />
                </div>
                <p className="text-[10px] text-muted-foreground leading-tight">Invisible session ID embedded as dead bytecode — survives decompilation</p>
              </div>
            </div>

            {/* ─────────────────────────────────────────────── */}
            {/* LAYER 8: Anti-Tamper & Integrity Checks         */}
            {/* ─────────────────────────────────────────────── */}
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono text-primary/60 uppercase tracking-widest flex items-center gap-2 pb-1 border-b border-border/30">
                <span className="bg-orange-500/20 text-orange-400 border border-orange-500/30 rounded px-1 font-bold text-[9px]">L8</span>
                <Lock size={12} className="text-orange-400" /> Anti-Tamper
              </h3>
              <div className="space-y-2.5">
                <div className="flex flex-col gap-0.5 group">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="anti-tamper" className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">Math Chain Verification</Label>
                    <Switch id="anti-tamper" checked={antiTamper} onCheckedChange={(v) => { setAntiTamper(v); markCustom(); }} data-testid="switch-tamper" />
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-tight">3 independent quadratic chains + env integrity + self-referential sentinel</p>
                </div>
                <div className="flex flex-col gap-0.5 group">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="dead-code" className="text-sm font-medium group-hover:text-primary transition-colors cursor-pointer">Dead Code Branches</Label>
                    <Switch id="dead-code" checked={deadCode} onCheckedChange={(v) => { setDeadCode(v); markCustom(); }} data-testid="switch-deadcode" />
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-tight">Unreachable branches that confuse static analysis</p>
                </div>
              </div>
            </div>

          </div>
        </aside>

        {/* Center/Right: Editors */}
        <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
          
          {/* Input Panel */}
          <div className="flex-1 flex flex-col border-r border-border min-h-[50dvh] lg:min-h-0 relative">
            <div className="px-4 py-2 border-b border-border bg-card/80 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileCode2 size={16} className="text-muted-foreground" />
                <span className="text-xs font-mono text-muted-foreground uppercase tracking-widest">INPUT.LUA</span>
              </div>
              {code && (
                <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-sm" onClick={clearInput} data-testid="button-clear-input">
                  <Trash2 size={14} />
                </Button>
              )}
            </div>
            
            <div 
              className={`flex-1 relative ${isDragging ? 'bg-primary/5' : 'bg-background'}`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <textarea
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="-- Paste or drop your Lua/Luau script here..."
                className="absolute inset-0 w-full h-full bg-transparent text-foreground font-mono text-sm p-4 resize-none focus:outline-none focus:ring-1 focus:ring-primary/50 placeholder:text-muted-foreground/50 border-none"
                spellCheck={false}
                data-testid="input-code"
              />
              
              {/* Drag overlay */}
              {isDragging && (
                <div className="absolute inset-0 border-2 border-dashed border-primary bg-primary/10 flex flex-col items-center justify-center z-10 pointer-events-none transition-all">
                  <Upload size={48} className="text-primary mb-4 animate-bounce" />
                  <p className="font-mono text-primary font-bold tracking-widest">DROP FILE TO LOAD</p>
                </div>
              )}
            </div>

            {/* Input Footer Stats */}
            <div className="px-4 py-1.5 border-t border-border bg-card/50 text-[10px] font-mono text-muted-foreground flex justify-between">
              <span>{charCount.toLocaleString()} chars · {lineCount} lines</span>
              <span>UTF-8</span>
            </div>
          </div>

          {/* Output Panel */}
          <div className="flex-1 flex flex-col bg-card/30 min-h-[50dvh] lg:min-h-0 relative">
            <div className="px-4 py-2 border-b border-border bg-card/80 flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <FileCode2 size={16} className="text-primary/70" />
                <span className="text-xs font-mono text-primary/70 uppercase tracking-widest">OUTPUT.LUA</span>
              </div>
              
              {output && (
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" onClick={handleCopy} className="h-7 text-[10px] font-mono gap-1 border-primary/20 hover:bg-primary/10" data-testid="button-copy">
                    {copied ? <Check size={12} className="text-primary" /> : <Copy size={12} />} 
                    {copied ? "COPIED" : "COPY"}
                  </Button>
                  <Button variant="outline" size="sm" onClick={handleDownload} className="h-7 text-[10px] font-mono gap-1 border-primary/20 hover:bg-primary/10" data-testid="button-download">
                    <Download size={12} /> DOWNLOAD
                  </Button>
                  <Button 
                    variant="outline" 
                    size="sm" 
                    onClick={handleUploadPaste} 
                    disabled={pasteMutation.isPending}
                    className="h-7 text-[10px] font-mono gap-1 border-primary/20 hover:bg-primary/10"
                    data-testid="button-upload"
                  >
                    <Upload size={12} /> {pasteMutation.isPending ? "UPLOADING..." : "PASTES.DEV"}
                  </Button>
                  <div className="w-px h-4 bg-border mx-1"></div>
                  <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-sm" onClick={clearOutput} data-testid="button-clear-output">
                    <X size={14} />
                  </Button>
                </div>
              )}
            </div>

            {/* Stats Panel & Gauge (shown when stats exist) */}
            {stats && (
              <div className="border-b border-border bg-card/50 flex flex-col animate-in fade-in slide-in-from-top-2">
                {/* Strength Gauge */}
                <div className="px-4 py-3 border-b border-border/50 flex items-center gap-4">
                  <div className="flex items-center gap-2 w-32 shrink-0">
                    <Gauge size={16} className={getStrengthTextColor(stats.strengthScore)} />
                    <span className="text-xs font-mono font-bold">STRENGTH</span>
                  </div>
                  <div className="flex-1 space-y-1.5">
                    <div className="flex justify-between text-[10px] font-mono uppercase">
                      <span className={getStrengthTextColor(stats.strengthScore)}>{getStrengthLabel(stats.strengthScore)}</span>
                      <span className="text-muted-foreground">{stats.strengthScore}/100</span>
                    </div>
                    <Progress value={stats.strengthScore} className="h-1.5" indicatorClassName={getStrengthColor(stats.strengthScore)} />
                  </div>
                </div>
                
                {/* Stats Row */}
                <div className="px-4 py-1.5 flex gap-4 text-[10px] font-mono text-muted-foreground bg-black/20 overflow-x-auto whitespace-nowrap">
                  <span title="Input size">IN: {stats.inputLines}L / {stats.inputChars.toLocaleString()}C</span>
                  <span className="text-border">|</span>
                  <span title="Output size">OUT: {stats.outputLines}L / {stats.outputChars.toLocaleString()}C</span>
                  <span className="text-border">|</span>
                  <span title="Size increase ratio">RATIO: {stats.inputChars > 0 ? (stats.outputChars / stats.inputChars).toFixed(2) : 0}x</span>
                  <span className="text-border">|</span>
                  <span title="Passes applied">PASSES: {stats.passes}</span>
                </div>
              </div>
            )}

            <div className="flex-1 p-0 relative overflow-auto">
              {/* Error Display */}
              {obfuscateMutation.error && (
                <div className="absolute inset-4 z-10 animate-in fade-in zoom-in-95">
                  <Alert variant="destructive" className="bg-destructive/10 border-destructive border-2 text-destructive-foreground shadow-lg">
                    <AlertCircle className="h-5 w-5" />
                    <AlertTitle className="font-mono uppercase text-sm font-bold tracking-widest">Compilation Failed</AlertTitle>
                    <AlertDescription className="font-mono text-xs mt-2 opacity-90 whitespace-pre-wrap bg-black/20 p-2 rounded">
                      {(obfuscateMutation.error as any).error || "An unknown error occurred during obfuscation."}
                    </AlertDescription>
                  </Alert>
                </div>
              )}

              {/* Paste Result Overlay */}
              {pasteMutation.data && !pasteMutation.isPending && (
                <div className="absolute inset-x-4 top-4 z-10 animate-in fade-in slide-in-from-top-2">
                  <Alert className="bg-card border-primary/30 text-foreground shadow-[0_4px_20px_rgba(0,0,0,0.5)]">
                    <Upload className="h-4 w-4 text-primary" />
                    <AlertTitle className="font-mono text-primary uppercase text-sm">Upload Successful</AlertTitle>
                    <AlertDescription className="mt-3 space-y-2">
                      <div className="flex items-center justify-between bg-black/30 p-1.5 rounded border border-border">
                        <a href={pasteMutation.data.pasteUrl} target="_blank" rel="noreferrer" className="text-xs font-mono text-muted-foreground hover:text-primary flex items-center gap-1 transition-colors truncate">
                          <ExternalLink size={12} className="shrink-0" />
                          <span className="truncate">{pasteMutation.data.pasteUrl}</span>
                        </a>
                      </div>
                      <div className="flex items-center justify-between bg-black/30 p-1.5 rounded border border-border">
                        <a href={pasteMutation.data.rawUrl} target="_blank" rel="noreferrer" className="text-xs font-mono text-muted-foreground hover:text-primary flex items-center gap-1 transition-colors truncate">
                          <ExternalLink size={12} className="shrink-0" />
                          <span className="truncate">Raw: {pasteMutation.data.rawUrl}</span>
                        </a>
                        <Button variant="ghost" size="sm" className="h-6 text-[10px] px-2 shrink-0 ml-2" onClick={() => handleCopyPasteUrl(pasteMutation.data!.rawUrl)}>
                          {pasteCopied ? "COPIED" : "COPY RAW"}
                        </Button>
                      </div>
                    </AlertDescription>
                  </Alert>
                </div>
              )}

              {!output && !obfuscateMutation.isPending && !obfuscateMutation.error && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-20">
                  <div className="text-center space-y-4">
                    <TerminalSquare size={48} className="mx-auto" />
                    <p className="font-mono text-sm tracking-widest uppercase">Waiting for input...</p>
                  </div>
                </div>
              )}

              {output && (
                <textarea
                  readOnly
                  value={output}
                  className="absolute inset-0 w-full h-full bg-transparent text-primary/90 font-mono text-sm p-4 resize-none focus:outline-none border-none animate-in fade-in duration-500"
                  spellCheck={false}
                  data-testid="output-code"
                />
              )}
            </div>
            
            {/* Loading Overlay */}
            {obfuscateMutation.isPending && (
              <div className="absolute inset-0 bg-background/80 backdrop-blur-sm flex flex-col items-center justify-center z-20 transition-all animate-in fade-in">
                <div className="w-16 h-16 border-4 border-primary/20 border-t-primary rounded-full animate-spin mb-6 shadow-[0_0_15px_rgba(0,255,64,0.3)]"></div>
                <div className="bg-card px-6 py-3 rounded-full border border-primary/20 shadow-lg">
                  <p className="font-mono text-sm text-primary tracking-widest uppercase flex items-center gap-2">
                    PROCESSING...
                    <span className="bg-primary/20 text-primary px-1.5 py-0.5 rounded text-[10px]">PASS {passCount}</span>
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}