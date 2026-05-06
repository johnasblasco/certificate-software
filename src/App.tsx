import { useState, useRef, useCallback, useEffect, type DragEvent } from "react";
import {
  Upload, Download, Trash2, Plus, X, Loader2,
  CheckCircle, AlertCircle, ImageIcon, Archive,
  ChevronDown, ChevronUp, ChevronLeft, ChevronRight,
  RefreshCw, Settings2, Users, Type, Layers, Underline,
  FileText, Eye, FileDown,
} from "lucide-react";
import defaultTemplate from "/bg.png";

// ─── Types ────────────────────────────────────────────────────────────────────

interface NameEntry {
  id: string;
  name: string;
}

interface TextConfig {
  x: number;
  y: number;
  fontSize: number;
  fontFamily: string;
  bold: boolean;
  textColor: string;
  coverEnabled: boolean;
  coverColor: string;
  coverW: number;
  coverH: number;
  underlineEnabled: boolean;
  underlineColor: string;
  underlineW: number;
  underlineThick: number;
  underlineGap: number;
  maxW: number;
}

type Status = "idle" | "generating" | "done" | "error";
type ExportFormat = "png" | "pdf";

interface Toast {
  type: "success" | "error" | "info";
  msg: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const FONT_OPTIONS = [
  "Cinzel",
  "EB Garamond",
  "Playfair Display",
  "Oswald",
  "Libre Baskerville",
  "Roboto",
  "Georgia",
  "Arial",
  "Times New Roman",
];

const DEFAULT_CONFIG: TextConfig = {
  x: 50,
  y: 45,
  fontSize: 68,
  fontFamily: "Cinzel",
  bold: true,
  textColor: "#0a0a0a",
  coverEnabled: true,
  coverColor: "#ffffff",
  coverW: 72,
  coverH: 13,
  underlineEnabled: false,
  underlineColor: "#0a0a0a",
  underlineW: 55,
  underlineThick: 2,
  underlineGap: 8,
  maxW: 68,
};

let _uid = 0;
const genId = () => `${++_uid}_${Math.random().toString(36).slice(2, 7)}`;

// ─── CRC32 + ZIP Builder ──────────────────────────────────────────────────────

const CRC_TBL = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(d: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < d.length; i++) c = CRC_TBL[(c ^ d[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(files: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const cdirs: Uint8Array[] = [];
  let off = 0;
  const now = new Date();
  const dt = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const tm = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;

  for (const f of files) {
    const nb = enc.encode(f.name);
    const crc = crc32(f.data);
    const sz = f.data.length;

    const lh = new Uint8Array(30 + nb.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(10, tm, true);
    lv.setUint16(12, dt, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, sz, true);
    lv.setUint32(22, sz, true);
    lv.setUint16(26, nb.length, true);
    lh.set(nb, 30);
    parts.push(lh, f.data);

    const ce = new Uint8Array(46 + nb.length);
    const cv = new DataView(ce.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(12, tm, true);
    cv.setUint16(14, dt, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, sz, true);
    cv.setUint32(24, sz, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, off, true);
    ce.set(nb, 46);
    cdirs.push(ce);
    off += lh.length + f.data.length;
  }

  const cdsz = cdirs.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdsz, true);
  ev.setUint32(16, off, true);

  const all = [...parts, ...cdirs, eocd];
  const total = all.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of all) { out.set(p, pos); pos += p.length; }
  return new Blob([out], { type: "application/zip" });
}

// ─── PDF Builder ──────────────────────────────────────────────────────────────

function buildPDF(pages: { data: Uint8Array; w: number; h: number }[]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const objOff: number[] = [];
  let off = 0;

  const wr = (s: string) => { const b = enc.encode(s); parts.push(b); off += b.length; };
  const wb = (b: Uint8Array) => { parts.push(b); off += b.length; };
  const startObj = (n: number) => { objOff[n] = off; wr(`${n} 0 obj\n`); };
  const endObj = () => wr(`endobj\n`);

  wr("%PDF-1.4\n");
  startObj(1);
  wr(`<< /Type /Catalog /Pages 2 0 R >>\n`);
  endObj();

  startObj(2);
  wr(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] /Count ${pages.length} >>\n`);
  endObj();

  for (let i = 0; i < pages.length; i++) {
    const { data, w, h } = pages[i];
    const aspect = w / h;
    const ptW = aspect >= 1 ? 841.89 : 841.89 * aspect;
    const ptH = aspect >= 1 ? 841.89 / aspect : 841.89;
    const pn = 3 + i * 3, imgn = 4 + i * 3, ctn = 5 + i * 3;

    startObj(pn);
    wr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW.toFixed(2)} ${ptH.toFixed(2)}]\n`);
    wr(`/Resources << /XObject << /Im${i} ${imgn} 0 R >> >> /Contents ${ctn} 0 R >>\n`);
    endObj();

    startObj(imgn);
    wr(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h}\n`);
    wr(`/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n`);
    wb(data);
    wr(`\nendstream\n`);
    endObj();

    const cm = enc.encode(`q ${ptW.toFixed(2)} 0 0 ${ptH.toFixed(2)} 0 0 cm /Im${i} Do Q`);
    startObj(ctn);
    wr(`<< /Length ${cm.length} >>\nstream\n`);
    wb(cm);
    wr(`\nendstream\n`);
    endObj();
  }

  const xref = off;
  const totalObjs = 2 + pages.length * 3;
  wr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= totalObjs; i++) wr(`${String(objOff[i]).padStart(10, "0")} 00000 n \n`);
  wr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const chunk of parts) { out.set(chunk, p); p += chunk.length; }
  return new Blob([out], { type: "application/pdf" });
}

// ─── CSV Parser ───────────────────────────────────────────────────────────────

function parseCSVRow(row: string): string[] {
  const result: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '"') {
      if (inQ && row[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === "," && !inQ) {
      result.push(cur); cur = "";
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}

function parseCSVNames(text: string): string[] {
  const lines = text.replace(/\r/g, "").split("\n").filter(l => l.trim());
  if (!lines.length) return [];
  const cols = parseCSVRow(lines[0]).map(c => c.trim().toLowerCase().replace(/^"|"$/g, ""));
  const ni = cols.findIndex(c => c === "name");
  if (ni >= 0) {
    return lines.slice(1).map(l => parseCSVRow(l)[ni]?.trim().replace(/^"|"$/g, "") || "").filter(Boolean);
  }
  return lines.map(l => parseCSVRow(l)[0]?.trim().replace(/^"|"$/g, "") || "").filter(Boolean);
}

// ─── Canvas Drawing ───────────────────────────────────────────────────────────

function drawCert(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  name: string,
  cfg: TextConfig,
  w: number,
  h: number
) {
  const s = w / 1000;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const cx = (cfg.x / 100) * w;
  const cy = (cfg.y / 100) * h;
  const maxW = (cfg.maxW / 100) * w;

  if (cfg.coverEnabled) {
    const cw = (cfg.coverW / 100) * w;
    const ch = (cfg.coverH / 100) * h;
    ctx.fillStyle = cfg.coverColor;
    ctx.fillRect(cx - cw / 2, cy - ch / 2, cw, ch);
  }

  const upper = name.toUpperCase();
  const wt = cfg.bold ? "bold" : "normal";
  let fs = cfg.fontSize * s;

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  while (fs > 4 * s) {
    ctx.font = `${wt} ${fs}px "${cfg.fontFamily}", "Times New Roman", serif`;
    if (ctx.measureText(upper).width <= maxW) break;
    fs -= 0.5;
  }
  ctx.font = `${wt} ${fs}px "${cfg.fontFamily}", "Times New Roman", serif`;

  ctx.fillStyle = cfg.textColor;
  ctx.fillText(upper, cx, cy);

  if (cfg.underlineEnabled) {
    const tw = Math.min(ctx.measureText(upper).width, (cfg.underlineW / 100) * w);
    const uy = cy + fs * 0.58 + cfg.underlineGap * s;
    ctx.strokeStyle = cfg.underlineColor;
    ctx.lineWidth = cfg.underlineThick * s;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - tw / 2, uy);
    ctx.lineTo(cx + tw / 2, uy);
    ctx.stroke();
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function safeFilename(n: string) {
  return n.replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim();
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ─── UI Components ────────────────────────────────────────────────────────────

function Sect({
  title, icon, children, collapsible = false, badge,
}: {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  collapsible?: boolean;
  badge?: number | string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div className="border-b border-slate-100">
      <button
        className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-slate-50 transition-colors"
        onClick={() => collapsible && setOpen(o => !o)}
      >
        <span className="text-slate-400">{icon}</span>
        <span className="flex-1 text-xs font-semibold text-slate-600 tracking-wide uppercase">{title}</span>
        {badge !== undefined && (
          <span className="bg-blue-100 text-blue-700 text-xs font-semibold px-1.5 py-0.5 rounded-full">{badge}</span>
        )}
        {collapsible && (
          <span className="text-slate-400 ml-1">
            {open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </span>
        )}
      </button>
      {(!collapsible || open) && <div className="px-4 pb-4 space-y-2">{children}</div>}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <label className="text-xs text-slate-500 w-24 flex-shrink-0 leading-tight">{label}</label>
      <div className="flex-1 min-w-0">{children}</div>
    </div>
  );
}

function NumIn({
  value, min, max, step = 1, onChange,
}: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  return (
    <input
      type="number"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={e => onChange(Number(e.target.value))}
      className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-400"
    />
  );
}

function SliderIn({
  value, min, max, step = 1, onChange, unit = "",
}: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; unit?: string }) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={e => onChange(Number(e.target.value))}
        className="flex-1 h-1.5 accent-blue-500 cursor-pointer"
      />
      <span className="text-xs text-slate-500 w-10 text-right tabular-nums">{value}{unit}</span>
    </div>
  );
}

function ColIn({
  value, onChange,
}: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="color"
        value={value}
        onChange={e => onChange(e.target.value)}
        className="w-8 h-7 border border-slate-200 rounded cursor-pointer bg-white p-0.5"
      />
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value)}
        className="flex-1 px-2 py-1 text-xs border border-slate-200 rounded bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-400 font-mono"
        maxLength={7}
      />
    </div>
  );
}

function Toggle({
  value, onChange, label,
}: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      onClick={() => onChange(!value)}
      className={`relative inline-flex items-center h-5 w-9 rounded-full transition-colors focus:outline-none ${value ? "bg-blue-500" : "bg-slate-300"}`}
    >
      <span className={`inline-block w-3.5 h-3.5 rounded-full bg-white shadow transition-transform ${value ? "translate-x-4" : "translate-x-0.5"}`} />
      {label && <span className="sr-only">{label}</span>}
    </button>
  );
}

function SelIn({
  value, options, onChange,
}: { value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-400"
    >
      {options.map(o => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

function Btn({
  onClick, disabled, loading, variant = "primary", children, className = "",
}: {
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  children: React.ReactNode;
  className?: string;
}) {
  const base = "inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3 py-2 rounded transition-all focus:outline-none focus:ring-2 focus:ring-offset-1";
  const variants = {
    primary: "bg-blue-600 text-white hover:bg-blue-700 focus:ring-blue-500 disabled:opacity-50",
    secondary: "bg-slate-100 text-slate-700 hover:bg-slate-200 focus:ring-slate-400 border border-slate-200",
    danger: "bg-red-50 text-red-600 hover:bg-red-100 focus:ring-red-400 border border-red-200",
    ghost: "text-slate-500 hover:bg-slate-100 focus:ring-slate-400",
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled || loading}
      className={`${base} ${variants[variant]} ${className}`}
    >
      {loading && <Loader2 className="w-3 h-3 animate-spin" />}
      {children}
    </button>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────

export default function App() {
  const [template, setTemplate] = useState<HTMLImageElement | null>(null);
  const [names, setNames] = useState<NameEntry[]>([]);
  const [pasteText, setPasteText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editVal, setEditVal] = useState("");
  const [cfg, setCfg] = useState<TextConfig>(DEFAULT_CONFIG);
  const [status, setStatus] = useState<Status>("idle");
  const [progress, setProgress] = useState(0);
  const [generatedCount, setGeneratedCount] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("png");
  const [previewIdx, setPreviewIdx] = useState(0);
  const [dragOver, setDragOver] = useState<"template" | "csv" | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [activeTab, setActiveTab] = useState<"controls" | "preview">("controls");

  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewContainerRef = useRef<HTMLDivElement>(null);
  const templateInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((type: Toast["type"], msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 4500);
  }, []);

  const updateCfg = useCallback((updates: Partial<TextConfig>) => {
    setCfg(prev => ({ ...prev, ...updates }));
  }, []);

  // Load default template on mount
  useEffect(() => {
    const img = new Image();
    img.onload = () => setTemplate(img);
    img.src = defaultTemplate;
  }, []);

  // Redraw preview
  const drawPreview = useCallback(() => {
    const canvas = previewCanvasRef.current;
    const container = previewContainerRef.current;
    if (!canvas || !container || !template) return;

    const padding = window.innerWidth < 640 ? 16 : 32;
    const cw = container.clientWidth - padding;
    const ch = container.clientHeight - padding;
    if (!cw || !ch) return;

    const aspect = template.naturalWidth / template.naturalHeight;
    let dw: number, dh: number;
    if (cw / ch > aspect) { dh = ch; dw = ch * aspect; }
    else { dw = cw; dh = cw / aspect; }

    canvas.width = dw;
    canvas.height = dh;

    const ctx = canvas.getContext("2d")!;
    const previewName = names[previewIdx]?.name || "Sample Participant Name";
    drawCert(ctx, template, previewName, cfg, dw, dh);
  }, [template, names, cfg, previewIdx]);

  useEffect(() => {
    drawPreview();
  }, [drawPreview]);

  useEffect(() => {
    document.fonts.ready.then(drawPreview);
  }, [drawPreview]);

  useEffect(() => {
    const handler = () => drawPreview();
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, [drawPreview]);

  // Template upload
  const handleTemplateFile = useCallback((file: File) => {
    if (!file.type.startsWith("image/")) {
      showToast("error", "Please upload a PNG or JPG image.");
      return;
    }
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        setTemplate(img);
        showToast("success", `Template loaded: ${file.name}`);
      };
      img.src = e.target!.result as string;
    };
    reader.readAsDataURL(file);
  }, [showToast]);

  // CSV upload
  const handleCSVFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = e => {
      const text = e.target!.result as string;
      const parsed = parseCSVNames(text);
      if (!parsed.length) {
        showToast("error", 'No names found. Ensure the CSV has a "name" column.');
        return;
      }
      const entries = parsed.map(n => ({ id: genId(), name: n }));
      setNames(prev => [...prev, ...entries]);
      showToast("success", `${parsed.length} names imported from CSV.`);
    };
    reader.readAsText(file);
  }, [showToast]);

  const applyPaste = useCallback(() => {
    const lines = pasteText.split("\n").map(l => l.trim()).filter(Boolean);
    if (!lines.length) return;
    const entries = lines.map(n => ({ id: genId(), name: n }));
    setNames(prev => [...prev, ...entries]);
    setPasteText("");
    showToast("success", `${lines.length} name${lines.length !== 1 ? "s" : ""} added.`);
  }, [pasteText, showToast]);

  const removeName = useCallback((id: string) => {
    setNames(prev => {
      const next = prev.filter(n => n.id !== id);
      setPreviewIdx(pi => Math.min(pi, Math.max(0, next.length - 1)));
      return next;
    });
  }, []);

  const commitEdit = useCallback((id: string) => {
    if (editVal.trim()) {
      setNames(prev => prev.map(n => n.id === id ? { ...n, name: editVal.trim() } : n));
    }
    setEditingId(null);
    setEditVal("");
  }, [editVal]);

  const clearAll = useCallback(() => {
    setNames([]);
    setPreviewIdx(0);
  }, []);

  // Drop handlers
  const onDrop = useCallback((e: DragEvent<HTMLDivElement>, type: "template" | "csv") => {
    e.preventDefault();
    setDragOver(null);
    const file = e.dataTransfer.files[0];
    if (!file) return;
    if (type === "template") handleTemplateFile(file);
    else handleCSVFile(file);
  }, [handleTemplateFile, handleCSVFile]);

  // Batch generation
  const generateAll = useCallback(async () => {
    if (!template || !names.length) {
      showToast("error", "Please add a template and at least one name.");
      return;
    }

    setStatus("generating");
    setProgress(0);
    setGeneratedCount(0);

    try {
      const offscreen = document.createElement("canvas");
      offscreen.width = template.naturalWidth;
      offscreen.height = template.naturalHeight;
      const ctx = offscreen.getContext("2d")!;

      if (exportFormat === "png") {
        const files: { name: string; data: Uint8Array }[] = [];

        for (let i = 0; i < names.length; i++) {
          drawCert(ctx, template, names[i].name, cfg, offscreen.width, offscreen.height);
          const blob = await new Promise<Blob>(res => offscreen.toBlob(b => res(b!), "image/png"));
          const buf = await blob.arrayBuffer();
          files.push({
            name: `Certificate - ${safeFilename(names[i].name.toUpperCase())}.png`,
            data: new Uint8Array(buf),
          });
          setGeneratedCount(i + 1);
          setProgress(Math.round(((i + 1) / names.length) * 100));
          if (i % 8 === 0) await new Promise(r => setTimeout(r, 0));
        }

        const zip = buildZip(files);
        triggerDownload(zip, "Certificates.zip");
        showToast("success", `${names.length} certificates exported as ZIP.`);

      } else {
        const pages: { data: Uint8Array; w: number; h: number }[] = [];

        for (let i = 0; i < names.length; i++) {
          drawCert(ctx, template, names[i].name, cfg, offscreen.width, offscreen.height);
          const blob = await new Promise<Blob>(res => offscreen.toBlob(b => res(b!), "image/jpeg", 0.93));
          const buf = await blob.arrayBuffer();
          pages.push({ data: new Uint8Array(buf), w: offscreen.width, h: offscreen.height });
          setGeneratedCount(i + 1);
          setProgress(Math.round(((i + 1) / names.length) * 100));
          if (i % 8 === 0) await new Promise(r => setTimeout(r, 0));
        }

        const pdf = buildPDF(pages);
        triggerDownload(pdf, "Certificates.pdf");
        showToast("success", `${names.length} certificates exported as PDF.`);
      }

      setStatus("done");
    } catch (err) {
      console.error(err);
      showToast("error", "Generation failed. Please try again.");
      setStatus("error");
    }
  }, [template, names, cfg, exportFormat, showToast]);

  // Generate single preview download
  const downloadSingle = useCallback(async () => {
    if (!template || !names.length) return;
    const canvas = document.createElement("canvas");
    canvas.width = template.naturalWidth;
    canvas.height = template.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    const name = names[previewIdx]?.name || "Sample";
    drawCert(ctx, template, name, cfg, canvas.width, canvas.height);
    const blob = await new Promise<Blob>(res => canvas.toBlob(b => res(b!), "image/png"));
    triggerDownload(blob, `Certificate - ${safeFilename(name.toUpperCase())}.png`);
  }, [template, names, previewIdx, cfg]);

  const visibleNames = showAll ? names : names.slice(0, 50);
  const isGenerating = status === "generating";

  return (
    <div className="flex flex-col h-screen bg-slate-100 overflow-hidden" style={{ fontFamily: "'Inter', system-ui, sans-serif" }}>

      {/* Header */}
      <header className="flex-none h-[52px] bg-slate-900 text-white flex items-center px-4 sm:px-5 gap-3 shadow-lg z-20">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 bg-blue-600 rounded-md flex items-center justify-center flex-shrink-0">
            <ImageIcon className="w-3.5 h-3.5 text-white" />
          </div>
          <div>
            <p className="text-sm font-semibold leading-none">Certificate Generator</p>
            <p className="hidden sm:block text-[10px] text-slate-400 leading-none mt-0.5">Batch automation tool</p>
          </div>
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>
            <span className="text-white font-semibold">{names.length}</span>
            <span className="hidden sm:inline"> participant{names.length !== 1 ? "s" : ""}</span>
          </span>
          {template && (
            <span className="flex items-center gap-1 text-emerald-400">
              <CheckCircle className="w-3 h-3" />
              <span className="hidden sm:inline">Template ready</span>
            </span>
          )}
        </div>
      </header>

      {/* Toast */}
      {toast && (
        <div className={`fixed bottom-20 left-4 right-4 sm:bottom-auto sm:top-4 sm:left-auto sm:right-4 sm:max-w-sm z-50 flex items-center gap-2 px-4 py-3 rounded-lg shadow-2xl text-sm font-medium ${toast.type === "success" ? "bg-emerald-600 text-white" :
            toast.type === "error" ? "bg-red-600 text-white" :
              "bg-blue-600 text-white"
          }`}>
          {toast.type === "success" && <CheckCircle className="w-4 h-4 flex-shrink-0" />}
          {toast.type === "error" && <AlertCircle className="w-4 h-4 flex-shrink-0" />}
          <span>{toast.msg}</span>
          <button onClick={() => setToast(null)} className="ml-2 opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Body */}
      <div className="flex flex-1 flex-col lg:flex-row overflow-hidden">

        {/* ── Sidebar ── */}
        <aside className={`bg-white border-slate-200 overflow-y-auto flex-col w-full lg:w-[380px] lg:flex-none lg:border-r ${activeTab === "controls" ? "flex" : "hidden lg:flex"}`}>

          {/* Template */}
          <Sect title="Certificate Template" icon={<ImageIcon className="w-3.5 h-3.5" />}>
            <div
              onDrop={e => onDrop(e, "template")}
              onDragOver={e => { e.preventDefault(); setDragOver("template"); }}
              onDragLeave={() => setDragOver(null)}
              onClick={() => templateInputRef.current?.click()}
              className={`cursor-pointer border-2 border-dashed rounded-lg p-5 text-center transition-colors ${dragOver === "template" ? "border-blue-400 bg-blue-50" : "border-slate-200 hover:border-blue-300 hover:bg-slate-50"
                }`}
            >
              <Upload className="w-6 h-6 mx-auto mb-2 text-slate-400" />
              <p className="text-xs font-medium text-slate-600">Drop PNG/JPG here or click to upload</p>
              <p className="text-[10px] text-slate-400 mt-1">Replaces the default template</p>
              {template && (
                <div className="mt-3 flex items-center justify-center gap-1.5 text-emerald-600">
                  <CheckCircle className="w-3.5 h-3.5" />
                  <span className="text-xs font-medium">Template loaded</span>
                </div>
              )}
            </div>
            <input
              ref={templateInputRef}
              type="file"
              accept="image/png,image/jpeg,image/jpg"
              className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) handleTemplateFile(f); e.target.value = ""; }}
            />
          </Sect>

          {/* Add Names */}
          <Sect title="Add Names" icon={<Plus className="w-3.5 h-3.5" />}>
            <textarea
              value={pasteText}
              onChange={e => setPasteText(e.target.value)}
              placeholder={"Paste names here, one per line:\nJuan Dela Cruz\nMaria Santos\nJose Reyes"}
              className="w-full px-3 py-2.5 text-xs border border-slate-200 rounded-lg bg-slate-50 text-slate-800 resize-none focus:outline-none focus:ring-1 focus:ring-blue-400 leading-relaxed"
              rows={5}
            />
            <div className="flex gap-2 pt-1">
              <Btn
                variant="primary"
                onClick={applyPaste}
                disabled={!pasteText.trim()}
                className="flex-1"
              >
                <Plus className="w-3 h-3" />
                Add Names
              </Btn>
              <div
                onDrop={e => onDrop(e, "csv")}
                onDragOver={e => { e.preventDefault(); setDragOver("csv"); }}
                onDragLeave={() => setDragOver(null)}
                className="flex-1"
              >
                <Btn
                  variant="secondary"
                  onClick={() => csvInputRef.current?.click()}
                  className={`w-full ${dragOver === "csv" ? "bg-blue-50 border-blue-300" : ""}`}
                >
                  <FileText className="w-3 h-3" />
                  Upload CSV
                </Btn>
              </div>
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) handleCSVFile(f); e.target.value = ""; }}
              />
            </div>
            <p className="text-[10px] text-slate-400 leading-relaxed">
              CSV must have a <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-600">name</code> column header.
            </p>
          </Sect>

          {/* Name List */}
          <Sect
            title="Participants"
            icon={<Users className="w-3.5 h-3.5" />}
            collapsible
            badge={names.length || undefined}
          >
            {names.length === 0 ? (
              <p className="text-xs text-slate-400 italic py-2">No names added yet.</p>
            ) : (
              <>
                <div className="max-h-52 overflow-y-auto -mx-1">
                  {visibleNames.map((entry, i) => (
                    <div
                      key={entry.id}
                      className={`flex items-center gap-1.5 px-1 py-1 rounded hover:bg-slate-50 group ${i === previewIdx ? "bg-blue-50" : ""
                        }`}
                    >
                      <button
                        onClick={() => setPreviewIdx(names.findIndex(n => n.id === entry.id))}
                        className="flex-shrink-0 w-5 h-5 flex items-center justify-center text-[10px] text-slate-400 hover:text-blue-500"
                        title="Preview this name"
                      >
                        <Eye className="w-3 h-3" />
                      </button>
                      {editingId === entry.id ? (
                        <input
                          autoFocus
                          value={editVal}
                          onChange={e => setEditVal(e.target.value)}
                          onBlur={() => commitEdit(entry.id)}
                          onKeyDown={e => {
                            if (e.key === "Enter") commitEdit(entry.id);
                            if (e.key === "Escape") { setEditingId(null); setEditVal(""); }
                          }}
                          className="flex-1 text-xs px-1.5 py-0.5 border border-blue-400 rounded bg-white focus:outline-none"
                        />
                      ) : (
                        <span
                          className="flex-1 text-xs text-slate-700 cursor-pointer truncate"
                          onDoubleClick={() => { setEditingId(entry.id); setEditVal(entry.name); }}
                          title="Double-click to edit"
                        >
                          {entry.name}
                        </span>
                      )}
                      <button
                        onClick={() => removeName(entry.id)}
                        className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-500 transition-opacity flex-shrink-0"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
                {names.length > 50 && (
                  <button
                    onClick={() => setShowAll(s => !s)}
                    className="text-xs text-blue-500 hover:underline mt-1"
                  >
                    {showAll ? "Show less" : `Show all ${names.length} names`}
                  </button>
                )}
                <div className="flex gap-2 pt-1 border-t border-slate-100 mt-2">
                  <span className="flex-1 text-[10px] text-slate-400">Double-click a name to edit</span>
                  <Btn variant="danger" onClick={clearAll}>
                    <Trash2 className="w-3 h-3" />
                    Clear All
                  </Btn>
                </div>
              </>
            )}
          </Sect>

          {/* Text Settings */}
          <Sect title="Text Settings" icon={<Type className="w-3.5 h-3.5" />} collapsible>
            <Row label="X Position">
              <SliderIn value={cfg.x} min={0} max={100} onChange={v => updateCfg({ x: v })} unit="%" />
            </Row>
            <Row label="Y Position">
              <SliderIn value={cfg.y} min={0} max={100} onChange={v => updateCfg({ y: v })} unit="%" />
            </Row>
            <Row label="Font Size">
              <div className="flex gap-2">
                <SliderIn value={cfg.fontSize} min={12} max={200} onChange={v => updateCfg({ fontSize: v })} />
                <NumIn value={cfg.fontSize} min={12} max={200} onChange={v => updateCfg({ fontSize: v })} />
              </div>
            </Row>
            <Row label="Font Family">
              <SelIn value={cfg.fontFamily} options={FONT_OPTIONS} onChange={v => updateCfg({ fontFamily: v })} />
            </Row>
            <Row label="Bold">
              <Toggle value={cfg.bold} onChange={v => updateCfg({ bold: v })} label="Bold text" />
            </Row>
            <Row label="Text Color">
              <ColIn value={cfg.textColor} onChange={v => updateCfg({ textColor: v })} />
            </Row>
            <Row label="Max Width">
              <SliderIn value={cfg.maxW} min={10} max={95} onChange={v => updateCfg({ maxW: v })} unit="%" />
            </Row>
          </Sect>

          {/* Cover Area */}
          <Sect title="Cover Area" icon={<Layers className="w-3.5 h-3.5" />} collapsible>
            <Row label="Enable Cover">
              <div className="flex items-center gap-2">
                <Toggle value={cfg.coverEnabled} onChange={v => updateCfg({ coverEnabled: v })} label="Enable cover rectangle" />
                <span className="text-[10px] text-slate-400">Hides original placeholder text</span>
              </div>
            </Row>
            {cfg.coverEnabled && (
              <>
                <Row label="Cover Color">
                  <ColIn value={cfg.coverColor} onChange={v => updateCfg({ coverColor: v })} />
                </Row>
                <Row label="Width">
                  <SliderIn value={cfg.coverW} min={5} max={100} onChange={v => updateCfg({ coverW: v })} unit="%" />
                </Row>
                <Row label="Height">
                  <SliderIn value={cfg.coverH} min={1} max={30} onChange={v => updateCfg({ coverH: v })} unit="%" />
                </Row>
              </>
            )}
          </Sect>

          {/* Underline */}
          <Sect title="Underline" icon={<Underline className="w-3.5 h-3.5" />} collapsible>
            <Row label="Enable">
              <Toggle value={cfg.underlineEnabled} onChange={v => updateCfg({ underlineEnabled: v })} label="Show underline" />
            </Row>
            {cfg.underlineEnabled && (
              <>
                <Row label="Color">
                  <ColIn value={cfg.underlineColor} onChange={v => updateCfg({ underlineColor: v })} />
                </Row>
                <Row label="Width">
                  <SliderIn value={cfg.underlineW} min={5} max={90} onChange={v => updateCfg({ underlineW: v })} unit="%" />
                </Row>
                <Row label="Thickness">
                  <SliderIn value={cfg.underlineThick} min={1} max={10} onChange={v => updateCfg({ underlineThick: v })} />
                </Row>
                <Row label="Gap">
                  <SliderIn value={cfg.underlineGap} min={0} max={30} onChange={v => updateCfg({ underlineGap: v })} />
                </Row>
              </>
            )}
          </Sect>

          {/* Export */}
          <Sect title="Export" icon={<Download className="w-3.5 h-3.5" />}>
            <Row label="Format">
              <div className="flex gap-2">
                {(["png", "pdf"] as ExportFormat[]).map(fmt => (
                  <button
                    key={fmt}
                    onClick={() => setExportFormat(fmt)}
                    className={`flex-1 py-2 text-xs font-semibold rounded border transition-colors ${exportFormat === fmt
                        ? "bg-blue-600 text-white border-blue-600"
                        : "bg-white text-slate-600 border-slate-200 hover:border-blue-300"
                      }`}
                  >
                    {fmt === "png" ? "PNG + ZIP" : "Combined PDF"}
                  </button>
                ))}
              </div>
            </Row>

            {isGenerating && (
              <div className="mt-2 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <span>Generating certificates…</span>
                  <span className="tabular-nums font-semibold text-slate-700">{generatedCount} / {names.length}</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-500 rounded-full transition-all duration-300"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <p className="text-[10px] text-slate-400 text-right">{progress}%</p>
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <Btn
                variant="primary"
                onClick={generateAll}
                loading={isGenerating}
                disabled={!template || !names.length}
                className="flex-1"
              >
                {!isGenerating && (exportFormat === "png" ? <Archive className="w-3 h-3" /> : <FileDown className="w-3 h-3" />)}
                {isGenerating ? "Generating…" : `Generate ${names.length || ""} Certificates`}
              </Btn>
            </div>

            {names.length > 0 && template && (
              <Btn
                variant="secondary"
                onClick={downloadSingle}
                className="w-full"
              >
                <Eye className="w-3 h-3" />
                Download Preview Certificate
              </Btn>
            )}

            {status === "done" && (
              <div className="flex items-center gap-1.5 text-emerald-600 text-xs font-medium">
                <CheckCircle className="w-3.5 h-3.5" />
                Export complete — check your downloads.
              </div>
            )}

            <p className="text-[10px] text-slate-400 leading-relaxed">
              All processing happens in your browser. No files are uploaded to any server.
            </p>
          </Sect>

          <div className="flex-1" />
        </aside>

        {/* ── Preview ── */}
        <main className={`flex-1 flex-col overflow-hidden ${activeTab === "preview" ? "flex" : "hidden lg:flex"}`}>
          <div className="flex-none flex items-center justify-between px-4 sm:px-5 py-2 sm:py-2.5 bg-white border-b border-slate-200 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Eye className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <span className="text-xs font-semibold text-slate-600 flex-shrink-0">Preview</span>
              {names.length > 0 && (
                <span className="text-[10px] text-slate-400 truncate hidden sm:block">
                  — {names[previewIdx]?.name || "Sample"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {names.length > 0 && (
                <>
                  <button
                    onClick={() => setPreviewIdx(i => Math.max(0, i - 1))}
                    disabled={previewIdx === 0}
                    className="p-1.5 rounded hover:bg-slate-100 text-slate-500 disabled:opacity-30 transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-xs text-slate-500 tabular-nums w-12 text-center">
                    {previewIdx + 1}/{names.length}
                  </span>
                  <button
                    onClick={() => setPreviewIdx(i => Math.min(names.length - 1, i + 1))}
                    disabled={previewIdx >= names.length - 1}
                    className="p-1.5 rounded hover:bg-slate-100 text-slate-500 disabled:opacity-30 transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </>
              )}
              <button
                onClick={drawPreview}
                className="p-1.5 rounded hover:bg-slate-100 text-slate-500 transition-colors"
                title="Refresh preview"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              {template && (
                <span className="hidden sm:block text-[10px] text-slate-400 pl-2 border-l border-slate-200">
                  {template.naturalWidth}×{template.naturalHeight}
                </span>
              )}
            </div>
          </div>

          <div
            ref={previewContainerRef}
            className="flex-1 flex items-center justify-center p-2 sm:p-4 bg-slate-100 overflow-hidden"
            style={{ backgroundImage: "radial-gradient(circle, #cbd5e1 1px, transparent 1px)", backgroundSize: "24px 24px" }}
          >
            {template ? (
              <canvas
                ref={previewCanvasRef}
                className="shadow-2xl ring-1 ring-black/10"
                style={{ maxWidth: "100%", maxHeight: "100%", display: "block" }}
              />
            ) : (
              <div className="text-center">
                <ImageIcon className="w-14 h-14 mx-auto mb-4 text-slate-300" />
                <p className="text-sm font-medium text-slate-500">No template loaded</p>
                <p className="text-xs text-slate-400 mt-1">Upload a certificate image to get started</p>
              </div>
            )}
          </div>

          {/* Info bar */}
          <div className="flex-none flex items-center gap-2 px-4 sm:px-5 py-2 bg-white border-t border-slate-100 text-[10px] text-slate-400">
            <span className="flex items-center gap-1 truncate">
              <Settings2 className="w-3 h-3 flex-shrink-0" />
              <span className="truncate">X: {cfg.x}% · Y: {cfg.y}% · {cfg.fontFamily} {cfg.fontSize}px</span>
            </span>
            <span className="hidden sm:flex flex-1 justify-end">
              Auto font-sizing active — fits within {cfg.maxW}% width
            </span>
          </div>
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav className="lg:hidden flex-none flex bg-white border-t border-slate-200 z-10">
        <button
          onClick={() => setActiveTab("controls")}
          className={`relative flex-1 flex flex-col items-center justify-center py-2.5 gap-1 text-[11px] font-semibold transition-colors ${activeTab === "controls" ? "text-blue-600" : "text-slate-400"
            }`}
        >
          <Settings2 className="w-5 h-5" />
          Controls
          {activeTab === "controls" && <span className="absolute bottom-0 left-[10%] right-[60%] h-0.5 bg-blue-600 rounded-full" />}
        </button>
        <button
          onClick={() => { setActiveTab("preview"); setTimeout(drawPreview, 50); }}
          className={`flex-1 flex flex-col items-center justify-center py-2.5 gap-1 text-[11px] font-semibold transition-colors relative ${activeTab === "preview" ? "text-blue-600" : "text-slate-400"
            }`}
        >
          <Eye className="w-5 h-5" />
          Preview
          {names.length > 0 && (
            <span className="absolute top-1.5 right-[calc(50%-18px)] w-4 h-4 bg-blue-600 text-white text-[9px] font-bold rounded-full flex items-center justify-center">
              {Math.min(names.length, 99)}
            </span>
          )}
          {activeTab === "preview" && <span className="absolute bottom-0 left-[60%] right-[10%] h-0.5 bg-blue-600 rounded-full" />}
        </button>
      </nav>
    </div>
  );
}
