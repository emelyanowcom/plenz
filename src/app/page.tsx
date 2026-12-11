/* eslint-disable react-hooks/static-components */
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { supabase } from "@/lib/supabase";
import { CATEGORIES, CATEGORY_NAMES, counterpartyKey, parseAmount, parseDate, type Group } from "@/lib/categories";

type Txn = {
  id: string;
  owner_id?: string;
  upload_id: string | null;
  source: string;
  txn_date: string;
  description: string;
  counterparty: string;
  amount: number;
  category: string | null;
  confidence: number | null;
  categorized_by: string | null;
};
type Rule = { id: string; pattern: string; category: string; pl_group?: string | null; created_at?: string };
type Question = {
  id: string;
  pattern: string;
  question: string;
  options: string[];
  context: string | null;
  total: number | null;
  txn_count: number | null;
  status: string;
};
type Mapping = {
  source_kind: string;
  source_name: string;
  date_col: string;
  description_col: string | null;
  amount_col: string;
  fee_col: string | null;
  invert_sign: boolean;
  default_description: string;
};

const MAX_FILES = 5;
const MAX_ROWS_PER_FILE = 300;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEMO_FILES = ["chase_checking_sep_nov.csv", "stripe_payments_export.csv", "square_sales_summary.csv"];
const fmt = (n: number) =>
  (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 0 });

function heuristicMapping(headers: string[], fileName: string): Mapping {
  const find = (re: RegExp) => headers.find((h) => re.test(h)) || null;
  return {
    source_kind: /stripe|square|paypal|shopify/i.test(fileName) ? "processor" : "bank",
    source_name: fileName.replace(/\.[^.]+$/, ""),
    date_col: find(/date|created|posted/i) || headers[0],
    description_col: find(/^desc/i) || find(/desc|memo|payee|name|detail/i),
    amount_col: find(/^amount$|gross|amount|total/i) || headers[1],
    fee_col: find(/fee/i),
    invert_sign: false,
    default_description: fileName,
  };
}

async function parseFile(file: File): Promise<{ headers: string[]; rows: Record<string, unknown>[] }> {
  if (/\.(xlsx|xls)$/i.test(file.name)) {
    const wb = XLSX.read(await file.arrayBuffer());
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]], { defval: "" });
    return { headers: Object.keys(rows[0] || {}), rows };
  }
  const text = await file.text();
  const res = Papa.parse<Record<string, unknown>>(text, { header: true, skipEmptyLines: true });
  return { headers: res.meta.fields || [], rows: res.data };
}

export default function Home() {
  const [uid, setUid] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [txns, setTxns] = useState<Txn[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [showTxns, setShowTxns] = useState(false);
  const [drag, setDrag] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [gate, setGate] = useState<null | "demo" | "upload">(null);
  const [emailInput, setEmailInput] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [customFor, setCustomFor] = useState<string | null>(null);
  const [customName, setCustomName] = useState("");
  const [customGroup, setCustomGroup] = useState<Group>("OpEx");

  const addLog = (s: string) => setLog((l) => [...l.slice(-40), s]);
  const authHeaders = async () => {
    const { data } = await supabase.auth.getSession();
    return { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` };
  };

  const loadAll = useCallback(async () => {
    const all: Txn[] = [];
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from("transactions").select("*").order("txn_date").order("id").range(from, from + 999);
      all.push(...((data as Txn[]) || []));
      if (!data || data.length < 1000) break;
    }
    const [r, q] = await Promise.all([
      supabase.from("rules").select("*").order("created_at", { ascending: false }),
      supabase.from("questions").select("*").eq("status", "open").order("total"),
    ]);
    setTxns(all);
    setRules((r.data as Rule[]) || []);
    setQuestions((q.data as Question[]) || []);
  }, []);

  useEffect(() => {
    (async () => {
      let { data } = await supabase.auth.getSession();
      if (!data.session) {
        const res = await supabase.auth.signInAnonymously();
        if (res.error) {
          setAuthError(res.error.message);
          return;
        }
        data = { session: res.data.session };
      }
      setUid(data.session!.user.id);
      const { data: prof } = await supabase.from("profiles").select("email").maybeSingle();
      setUserEmail(prof?.email || null);
      await loadAll();
    })();
  }, [loadAll]);

  async function ingest(file: File): Promise<Txn[]> {
    addLog(`📄 Reading ${file.name}…`);
    if (file.size > MAX_FILE_BYTES) {
      addLog(`⛔ ${file.name} is over 2 MB, skipped (demo limit)`);
      return [];
    }
    const parsed = await parseFile(file);
    const headers = parsed.headers;
    const rows = parsed.rows.slice(0, MAX_ROWS_PER_FILE);
    if (parsed.rows.length > MAX_ROWS_PER_FILE)
      addLog(`✂️ Demo limit: using first ${MAX_ROWS_PER_FILE} of ${parsed.rows.length} rows`);
    addLog(`   ${rows.length} rows, columns: ${headers.join(", ")}`);
    const path = `${uid}/${Date.now()}-${file.name}`;
    await supabase.storage.from("uploads").upload(path, file);

    let mapping: Mapping;
    try {
      const res = await fetch("/api/map", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ fileName: file.name, headers, rows: rows.slice(0, 5) }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      mapping = j.mapping;
      addLog(`🤖 Detected "${mapping.source_name}" (${mapping.source_kind}): date=${mapping.date_col}, amount=${mapping.amount_col}${mapping.fee_col ? ", fee=" + mapping.fee_col : ""}`);
    } catch (e) {
      mapping = heuristicMapping(headers, file.name);
      addLog(`⚠️ AI mapping failed, using heuristics (${String(e).slice(0, 80)})`);
    }

    const uploadId = crypto.randomUUID();
    await supabase.from("uploads").insert({
      id: uploadId,
      file_name: file.name,
      storage_path: path,
      source_type: mapping.source_kind,
      row_count: rows.length,
      mapping,
    });

    const out: Txn[] = [];
    for (const r of rows) {
      const date = parseDate(r[mapping.date_col]);
      let amt = parseAmount(r[mapping.amount_col]);
      if (!date || amt == null || amt === 0) continue;
      if (mapping.invert_sign) amt = -amt;
      const desc = String((mapping.description_col && r[mapping.description_col]) || mapping.default_description || mapping.source_name);
      const description = mapping.source_kind === "bank" ? desc : `${mapping.source_name}: ${desc}`;
      out.push({
        id: crypto.randomUUID(),
        upload_id: uploadId,
        source: mapping.source_name,
        txn_date: date,
        description,
        counterparty: counterpartyKey(description),
        amount: amt,
        category: null,
        confidence: null,
        categorized_by: null,
      });
      if (mapping.fee_col) {
        const fee = parseAmount(r[mapping.fee_col]);
        if (fee) {
          out.push({
            id: crypto.randomUUID(),
            upload_id: uploadId,
            source: mapping.source_name,
            txn_date: date,
            description: `${mapping.source_name} processing fee`,
            counterparty: counterpartyKey(`${mapping.source_name} processing fee`),
            amount: -Math.abs(fee),
            category: "Payment processing fees",
            confidence: 1,
            categorized_by: "system",
          });
        }
      }
    }
    for (let i = 0; i < out.length; i += 500) {
      const { error } = await supabase.from("transactions").insert(out.slice(i, i + 500));
      if (error) addLog(`❌ DB insert: ${error.message}`);
    }
    addLog(`✅ Saved ${out.length} transactions from ${mapping.source_name}`);
    return out;
  }

  async function categorize(all: Txn[]) {
    const pending = all.filter((t) => !t.category);
    if (!pending.length) return all;
    const ruleMap = new Map(rules.map((r) => [r.pattern, r.category]));
    const { data: freshRules } = await supabase.from("rules").select("*");
    (freshRules || []).forEach((r: Rule) => ruleMap.set(r.pattern, r.category));

    let memoryHits = 0;
    for (const t of pending) {
      const c = ruleMap.get(t.counterparty);
      if (c) {
        t.category = c;
        t.confidence = 1;
        t.categorized_by = "memory";
        memoryHits++;
      }
    }
    if (memoryHits) addLog(`🧠 ${memoryHits} transactions categorized from memory (your earlier answers)`);

    const rest = pending.filter((t) => !t.category);
    const groups = new Map<string, { key: string; sample: string; count: number; total: number; source: string; ids: string[] }>();
    for (const t of rest) {
      const g = groups.get(t.counterparty) || { key: t.counterparty, sample: t.description, count: 0, total: 0, source: t.source, ids: [] };
      g.count++;
      g.total = Math.round((g.total + Number(t.amount)) * 100) / 100;
      g.ids.push(t.id);
      groups.set(t.counterparty, g);
    }
    const list = [...groups.values()];
    if (list.length) addLog(`🤖 Asking AI to categorize ${rest.length} transactions in ${list.length} counterparty groups…`);
    const sources = [...new Set(all.map((t) => t.source))];
    const chunks: (typeof list)[] = [];
    for (let i = 0; i < list.length; i += 30) chunks.push(list.slice(i, i + 30));
    const results = await Promise.all(
      chunks.map(async (c) => {
        try {
          const res = await fetch("/api/categorize", {
            method: "POST",
            headers: await authHeaders(),
            body: JSON.stringify({ groups: c.map(({ ids: _ids, ...g }) => g), sources }),
          });
          const j = await res.json();
          if (!res.ok) throw new Error(j.error);
          return j.results as { key: string; category: string; confidence: number; question?: string; options?: string[]; why?: string }[];
        } catch (e) {
          addLog(`❌ AI categorize failed: ${String(e).slice(0, 120)}`);
          return [];
        }
      }),
    );
    const newQs: Question[] = [];
    const { data: openQs } = await supabase.from("questions").select("pattern").eq("status", "open");
    const openPatterns = new Set((openQs || []).map((q: { pattern: string }) => q.pattern));
    for (const r of results.flat()) {
      const g = groups.get(r.key);
      if (!g || !CATEGORY_NAMES.includes(r.category)) continue;
      const confident = r.confidence >= 0.75;
      for (const t of rest) {
        if (t.counterparty !== r.key) continue;
        t.confidence = r.confidence;
        if (confident) {
          t.category = r.category;
          t.categorized_by = "ai";
        }
      }
      if (!confident && !openPatterns.has(r.key)) {
        openPatterns.add(r.key);
        const opts = (r.options || []).filter((o) => CATEGORY_NAMES.includes(o));
        newQs.push({
          id: crypto.randomUUID(),
          pattern: r.key,
          question: r.question || `What is "${g.sample}"?`,
          options: opts.length ? opts : [r.category],
          context: g.sample,
          total: g.total,
          txn_count: g.count,
          status: "open",
        });
      }
    }
    for (let i = 0; i < pending.length; i += 500) {
      await supabase.from("transactions").upsert(pending.slice(i, i + 500));
    }
    if (newQs.length) {
      await supabase.from("questions").insert(newQs);
      addLog(`❓ ${newQs.length} things I couldn't decide on my own. Answer below and I'll remember.`);
    }
    addLog("📊 P&L updated");
    return all;
  }

  async function runFilesFresh(files: File[]) {
    if (!uid) return;
    setBusy(true);
    try {
      const inserted: Txn[] = [];
      for (const f of files) inserted.push(...(await ingest(f)));
      await categorize(inserted);
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function runFiles(files: File[]) {
    if (!uid || !files.length) return;
    if (files.length > MAX_FILES) {
      addLog(`✂️ Demo limit: processing first ${MAX_FILES} of ${files.length} files`);
      files = files.slice(0, MAX_FILES);
    }
    setBusy(true);
    try {
      const inserted: Txn[] = [];
      for (const f of files) inserted.push(...(await ingest(f)));
      const existing = txns;
      await categorize([...existing, ...inserted]);
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  function startDemo() {
    if (!userEmail) return setGate("demo");
    loadDemo();
  }
  function startUpload() {
    if (!userEmail) return setGate("upload");
    fileRef.current?.click();
  }
  async function submitEmail(e: React.FormEvent) {
    e.preventDefault();
    const email = emailInput.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return;
    const action = gate;
    setGate(null);
    if (action === "upload") fileRef.current?.click(); // keep the click gesture so the file picker opens
    setUserEmail(email);
    await supabase.from("profiles").upsert({ user_id: uid, email });
    addLog(`👋 Workspace saved for ${email}`);
    if (action === "demo") loadDemo();
  }

  async function loadDemo() {
    const files = await Promise.all(
      DEMO_FILES.map(async (n) => new File([await (await fetch(`/demo/${n}`)).text()], n, { type: "text/csv" })),
    );
    if (uid) {
      // Demo always starts from a clean slate (memory/rules are kept) so numbers never double up.
      await supabase.from("transactions").delete().eq("owner_id", uid);
      await supabase.from("questions").delete().eq("owner_id", uid);
      await supabase.from("uploads").delete().eq("owner_id", uid);
      setTxns([]);
      setQuestions([]);
    }
    addLog("☕ Loading demo: Tugrin Coffee, Austin TX (Chase + Stripe + Square, Sep–Nov)");
    await runFilesFresh(files);
  }

  async function answer(q: Question, category: string, plGroup?: Group) {
    setQuestions((qs) => qs.filter((x) => x.id !== q.id));
    setCustomFor(null);
    await supabase.from("rules").insert({ pattern: q.pattern, category, note: q.context, pl_group: plGroup ?? null });
    await supabase.from("questions").update({ status: "answered", answer: category }).eq("id", q.id);
    await supabase
      .from("transactions")
      .update({ category, categorized_by: "memory", confidence: 1 })
      .eq("counterparty", q.pattern);
    addLog(`🧠 Remembered: "${q.pattern}" → ${category}`);
    await loadAll();
  }

  async function forgetRule(r: Rule) {
    await supabase.from("rules").delete().eq("id", r.id);
    await loadAll();
  }

  async function clearData() {
    if (!uid) return;
    setBusy(true);
    await supabase.from("transactions").delete().eq("owner_id", uid);
    await supabase.from("questions").delete().eq("owner_id", uid);
    await supabase.from("uploads").delete().eq("owner_id", uid);
    addLog("🧹 Cleared transactions. Memory (rules) kept: re-upload to see it in action.");
    await loadAll();
    setBusy(false);
  }

  const pl = useMemo(() => {
    const months = [...new Set(txns.map((t) => t.txn_date.slice(0, 7)))].sort();
    const byCat = new Map<string, Record<string, number>>();
    for (const t of txns) {
      const cat = t.category || "Needs your answer";
      const m = t.txn_date.slice(0, 7);
      const row = byCat.get(cat) || {};
      row[m] = (row[m] || 0) + Number(t.amount);
      byCat.set(cat, row);
    }
    const sum = (cats: string[], m: string) => cats.reduce((s, c) => s + (byCat.get(c)?.[m] || 0), 0);
    const custom = new Map<string, string>();
    rules.forEach((r) => r.pl_group && !CATEGORY_NAMES.includes(r.category) && custom.set(r.category, r.pl_group));
    const catsOf = (g: string) => [
      ...CATEGORIES.filter((c) => c.group === g && byCat.has(c.name)).map((c) => c.name),
      ...[...custom].filter(([name, grp]) => grp === g && byCat.has(name)).map(([name]) => name),
    ];
    return { months, byCat, sum, catsOf };
  }, [txns, rules]);

  const stats = useMemo(() => {
    const by = (k: string) => txns.filter((t) => t.categorized_by === k).length;
    return { total: txns.length, ai: by("ai"), memory: by("memory"), system: by("system"), pending: txns.filter((t) => !t.category).length };
  }, [txns]);

  const Row = ({ label, vals, cls = "" }: { label: string; vals: (m: string) => number; cls?: string }) => {
    const total = pl.months.reduce((s, m) => s + vals(m), 0);
    return (
      <tr className={cls}>
        <td className="py-1.5 pr-4">{label}</td>
        {pl.months.map((m) => (
          <td key={m} className="py-1.5 px-3 text-right tabular-nums">{fmt(vals(m))}</td>
        ))}
        <td className="py-1.5 pl-3 text-right tabular-nums font-semibold">{fmt(total)}</td>
      </tr>
    );
  };
  const Section = ({ group, sign = 1 }: { group: string; sign?: number }) => (
    <>
      {pl.catsOf(group).map((c) => (
        <Row key={c} label={`   ${c}`} vals={(m) => sign * (pl.byCat.get(c)?.[m] || 0)} cls="text-zinc-600" />
      ))}
    </>
  );

  const rev = pl.catsOf("Revenue"), cogs = pl.catsOf("COGS"), opex = pl.catsOf("OpEx");
  const gross = (m: string) => pl.sum(rev, m) + pl.sum(cogs, m);
  const net = (m: string) => gross(m) + pl.sum(opex, m);

  return (
    <main className="min-h-screen bg-[#f6f5f2] text-[#1c1b22] antialiased">
      <section className="relative overflow-hidden bg-[#0d0e1a] text-white">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_80%_60%_at_70%_0%,rgba(30,120,255,0.42),transparent_60%),radial-gradient(ellipse_60%_50%_at_10%_100%,rgba(84,190,170,0.18),transparent_60%)]" />
        <nav className="relative mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
          <div className="flex items-center gap-2.5">
            <svg width="26" height="26" viewBox="0 0 64 64" aria-hidden><rect width="64" height="64" rx="16" fill="#fff" fillOpacity="0.08"/><rect x="15" y="36" width="8" height="14" rx="2" fill="#3d9bff"/><rect x="28" y="26" width="8" height="24" rx="2" fill="#3d9bff"/><rect x="41" y="16" width="8" height="34" rx="2" fill="#fff"/></svg>
            <span className="text-[17px] font-medium tracking-tight"><span className="text-[#3d9bff]">PL</span>enz</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden rounded-full border border-white/15 px-3 py-1 text-xs text-white/60 md:inline">Built at Supabase Builder Day · Austin</span>
            {userEmail && <span className="text-sm text-white/60">{userEmail}</span>}
          </div>
        </nav>
        <div className="relative mx-auto max-w-6xl px-6 pt-16 pb-24">
          <h1 className="max-w-4xl text-5xl font-light leading-[1.05] tracking-[-0.03em] sm:text-7xl">
            From financial mess
            <br />
            <span className="text-[#3d9bff]">to money you can take home.</span>
          </h1>
          <p className="mt-7 max-w-xl text-lg font-light leading-relaxed text-white/65">
            Drop in every statement and export you have. PLenz builds your P&amp;L, cleans up the chaos, and shows{" "}
            <span className="font-normal text-[#3d9bff]">how much your business can actually pay you</span> each month.
          </p>
          <div className="mt-10 flex flex-wrap items-center gap-3">
            <button
              onClick={startDemo}
              disabled={!uid || busy}
              className="rounded-full bg-white px-6 py-3 text-[15px] font-medium text-[#0d0e1a] transition hover:bg-[#dceaff] disabled:opacity-60"
            >
              {busy ? "Working…" : "Try with a demo coffee shop"}
            </button>
            <button
              onClick={startUpload}
              disabled={!uid || busy}
              className="rounded-full border border-white/20 px-6 py-3 text-[15px] font-medium text-white transition hover:bg-white/10 disabled:opacity-60"
            >
              Upload CSV or XLSX
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".csv,.xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                runFiles([...(e.target.files || [])]);
                e.target.value = "";
              }}
            />
            {txns.length > 0 && (
              <button onClick={clearData} disabled={busy} className="px-3 py-3 text-sm text-white/50 transition hover:text-white">
                Clear data (keep memory)
              </button>
            )}
          </div>
          <div className="mt-14 flex flex-wrap gap-x-10 gap-y-3 text-sm text-white/45">
            <span>✦ Works with any bank or payment export</span>
            <span>✦ No double-counted payouts</span>
            <span>✦ Learns your business</span>
          </div>
          {authError && (
            <p className="mt-6 rounded-xl bg-red-500/15 p-3 text-sm text-red-200">Auth error: {authError}</p>
          )}
        </div>
      </section>


      <section className="relative z-10 mx-auto -mt-12 grid max-w-6xl gap-5 px-6 pb-20 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-1">
          <div
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); if (!userEmail) return setGate("upload"); runFiles([...e.dataTransfer.files]); }}
            className={`rounded-3xl border border-dashed p-8 text-center text-sm text-zinc-500 ${drag ? "border-[#3d9bff] bg-[#eaf3ff]" : "border-zinc-300 bg-white"}`}
          >
            Drag &amp; drop statements and exports here<span className="mt-1 block text-xs text-zinc-400">Up to 5 files, 300 rows each</span>
          </div>

          {questions.length > 0 && (
            <div className="rounded-3xl border border-[#c4dcff] bg-[#eaf3ff] p-6">
              <h2 className="font-medium tracking-tight">❓ Quick questions ({questions.length})</h2>
              <p className="text-xs text-zinc-600">Answer once, applied to every past and future transaction.</p>
              <div className="mt-3 space-y-4">
                {questions.map((q) => (
                  <div key={q.id} className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
                    <p className="text-sm">{q.question}</p>
                    <p className="mt-1 text-xs text-zinc-500">
                      {q.txn_count} txns · {fmt(Number(q.total))} · <span className="font-mono">{q.context?.slice(0, 40)}</span>
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {q.options.map((o) => (
                        <button key={o} onClick={() => answer(q, o)} className="rounded-full bg-[#1c1b22] px-3 py-1 text-xs text-white transition hover:bg-[#1f6bff]">
                          {o}
                        </button>
                      ))}
                      <select
                        value=""
                        onChange={(e) => {
                          if (e.target.value === "__custom") {
                            setCustomFor(q.id);
                            setCustomName("");
                          } else if (e.target.value) answer(q, e.target.value);
                        }}
                        className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs text-zinc-600"
                      >
                        <option value="">Other…</option>
                        {CATEGORY_NAMES.filter((c) => !q.options.includes(c)).map((c) => <option key={c}>{c}</option>)}
                        <option value="__custom">✏️ Type your own…</option>
                      </select>
                    </div>
                    {customFor === q.id && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (customName.trim()) answer(q, customName.trim(), customGroup);
                        }}
                        className="mt-2 flex flex-wrap gap-2"
                      >
                        <input
                          autoFocus
                          value={customName}
                          onChange={(e) => setCustomName(e.target.value)}
                          placeholder="e.g. Barista training"
                          className="min-w-0 flex-1 rounded-full border border-zinc-200 px-3 py-1 text-xs outline-none focus:border-[#3d9bff]"
                        />
                        <select
                          value={customGroup}
                          onChange={(e) => setCustomGroup(e.target.value as Group)}
                          className="rounded-full border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-600"
                        >
                          <option value="Revenue">Income</option>
                          <option value="COGS">Cost of goods</option>
                          <option value="OpEx">Operating expense</option>
                          <option value="Excluded">Not in P&amp;L</option>
                        </select>
                        <button className="rounded-full bg-[#3d9bff] px-3 py-1 text-xs text-white">Save</button>
                      </form>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-3xl border border-black/[0.06] bg-white p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <h2 className="font-medium tracking-tight">🧠 Memory ({rules.length} rules)</h2>
            {rules.length === 0 ? (
              <p className="mt-2 text-xs text-zinc-500">Your answers become rules stored in Supabase.</p>
            ) : (
              <ul className="mt-2 space-y-1 text-xs">
                {rules.map((r) => (
                  <li key={r.id} className="flex justify-between gap-2">
                    <span className="font-mono text-zinc-600">{r.pattern}</span>
                    <span className="whitespace-nowrap">
                      → {r.category}{" "}
                      <button onClick={() => forgetRule(r)} className="text-zinc-400 hover:text-red-600">×</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-3xl bg-[#0d0e1a] p-6 font-mono text-xs leading-relaxed text-white/80">
            <h2 className="mb-3 font-sans text-sm font-medium text-white">Activity</h2>
            {log.length === 0 ? <p className="text-zinc-500">Waiting for files…</p> : log.map((l, i) => <p key={i} className="whitespace-pre-wrap">{l}</p>)}
          </div>
        </div>

        <div className="space-y-6 lg:col-span-2">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Transactions", stats.total],
              ["By AI", stats.ai],
              ["From memory", stats.memory],
              ["Need answer", stats.pending],
            ].map(([k, v]) => (
              <div key={k as string} className="rounded-3xl border border-black/[0.06] bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
                <div className="text-xs text-zinc-500">{k}</div>
                <div className="mt-1 text-3xl font-light tracking-tight tabular-nums">{v}</div>
              </div>
            ))}
          </div>

          <div className="overflow-x-auto rounded-3xl border border-black/[0.06] bg-white p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <h2 className="mb-4 text-2xl font-light tracking-tight">Profit &amp; Loss</h2>
            {pl.months.length === 0 ? (
              <p className="text-sm text-zinc-500">Load the demo or upload files to build your P&amp;L.</p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs text-zinc-500">
                    <th className="py-2 text-left font-medium"></th>
                    {pl.months.map((m) => (
                      <th key={m} className="px-3 text-right font-medium">
                        {new Date(m + "-01T12:00").toLocaleString("en-US", { month: "short", year: "numeric" })}
                      </th>
                    ))}
                    <th className="pl-3 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  <Row label="Revenue" vals={(m) => pl.sum(rev, m)} cls="font-semibold" />
                  <Section group="Revenue" />
                  <Row label="Cost of goods sold" vals={(m) => -pl.sum(cogs, m)} cls="font-semibold" />
                  <Section group="COGS" sign={-1} />
                  <Row label="Gross profit" vals={gross} cls="border-t font-bold" />
                  <Row label="Operating expenses" vals={(m) => -pl.sum(opex, m)} cls="font-semibold" />
                  <Section group="OpEx" sign={-1} />
                  <Row label="Net income" vals={net} cls="border-t-2 border-zinc-900 text-base font-bold" />
                  <Row
                    label="💸 Available to pay yourself"
                    vals={(m) => net(m) + (pl.byCat.get("Loan payment")?.[m] || 0)}
                    cls="bg-[#eaf3ff] text-base font-semibold text-[#0a58e6]"
                  />
                  {pl.byCat.has("Needs your answer") && (
                    <Row label="⚠️ Needs your answer (not in P&L yet)" vals={(m) => pl.byCat.get("Needs your answer")?.[m] || 0} cls="text-amber-700" />
                  )}
                  <tr><td className="pt-4 text-xs text-zinc-400" colSpan={pl.months.length + 2}>Excluded from P&amp;L (balance sheet / double-count protection)</td></tr>
                  <Section group="Excluded" />
                </tbody>
              </table>
            )}
          </div>

          {txns.length > 0 && (
            <div className="rounded-3xl border border-black/[0.06] bg-white p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
              <button onClick={() => setShowTxns((s) => !s)} className="text-sm font-semibold">
                {showTxns ? "▾" : "▸"} Transactions ({txns.length})
              </button>
              {showTxns && (
                <div className="mt-3 max-h-[480px] overflow-auto">
                  <table className="w-full text-xs">
                    <tbody>
                      {txns.slice(0, 600).map((t) => (
                        <tr key={t.id} className="border-b">
                          <td className="py-1 pr-2 whitespace-nowrap">{t.txn_date}</td>
                          <td className="py-1 pr-2">{t.description}</td>
                          <td className="py-1 pr-2 text-right tabular-nums">{fmt(Number(t.amount))}</td>
                          <td className="py-1 pr-2">{t.category || "—"}</td>
                          <td className="py-1 text-zinc-400">{t.categorized_by}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          <p className="text-xs text-zinc-400">
            Data lives in Supabase (Postgres with row-level security, Storage for raw files, anonymous Auth per visitor).
          </p>
        </div>
      </section>
      {gate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm" onClick={() => setGate(null)}>
          <form
            onSubmit={submitEmail}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl border border-white/10 bg-[#0d0e1a] p-7 text-white shadow-2xl"
          >
            <h3 className="text-2xl font-light tracking-tight">Where should we keep your P&amp;L?</h3>
            <p className="mt-2 text-sm text-white/55">
              Enter your email and PLenz saves your workspace, answers and memory to it. No password.
            </p>
            <input
              type="email"
              required
              autoFocus
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="you@business.com"
              className="mt-5 w-full rounded-full border border-white/15 bg-transparent px-5 py-3 text-white outline-none placeholder:text-white/30 focus:border-[#3d9bff]"
            />
            <button type="submit" className="mt-4 w-full rounded-full bg-[#3d9bff] py-3 font-medium text-white transition hover:bg-[#1f6bff]">
              {gate === "demo" ? "Continue to demo" : "Choose files"}
            </button>
          </form>
        </div>
      )}
    </main>
  );
}
