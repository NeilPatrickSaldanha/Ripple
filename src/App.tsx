import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowRight, Check, CheckCheck, ClipboardList, Download, FileUp, GitBranch, History, LayoutDashboard, Loader2, Mic, Play, RotateCcw, Sparkles, X, Brain, ShieldCheck, ExternalLink, FolderInput } from 'lucide-react';
import Graph, { STATUS } from './Graph';
import {
  DEMO, applyExtraction, editProposal, emptyMemory, extractLocal, fmt, memorySketch, icsFor, planMarkdown, reportMarkdown, setDecision, uid,
  type Certainty, type ChangeSet, type Extraction, type Memory, type Proposal,
} from './engine';

type Caps = { llm: boolean; provider: string | null; model: string | null; importsDir: string };
type LlmCheck = { ok: boolean; model?: string; latencyMs?: number; error?: string };
type Page = 'overview' | 'meetings' | 'memory' | 'graph' | 'approvals' | 'audit';
const NAV: { id: Page; label: string; icon: typeof Activity }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard }, { id: 'meetings', label: 'Meetings', icon: Mic },
  { id: 'memory', label: 'Decision Memory', icon: Brain }, { id: 'graph', label: 'Impact Graph', icon: GitBranch },
  { id: 'approvals', label: 'Approvals', icon: ClipboardList }, { id: 'audit', label: 'Audit History', icon: History },
];
const CERT: Record<Certainty, { label: string; cls: string }> = {
  confirmed: { label: 'Confirmed', cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30' },
  rule: { label: 'Rule-derived', cls: 'bg-sky-500/10 text-sky-300 border-sky-500/30' },
  proposed: { label: 'Proposed', cls: 'bg-amber-500/10 text-amber-300 border-amber-500/30' },
};
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const show = (s?: string) => (isDate(s) ? fmt(s) : s ?? '—');

async function saveFile(dir: 'output' | 'outbox', name: string, content: string) {
  try {
    const r = await fetch('/api/files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir, name, content }) });
    const j = await r.json(); return r.ok && j.ok ? { ok: true, path: j.path as string, url: j.url as string } : { ok: false, error: j.error ?? r.status };
  } catch (e) { return { ok: false, error: String(e) }; }
}
function browserDownload(name: string, content: string, type = 'text/markdown') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

export default function App() {
  const [mem, setMem] = useState<Memory>(emptyMemory());
  const [loaded, setLoaded] = useState(false);
  const [page, setPage] = useState<Page>('overview');
  const [title, setTitle] = useState(DEMO[0].title);
  const [text, setText] = useState('');
  const [source, setSource] = useState('manual');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const [caps, setCaps] = useState<Caps | null>(null);
  const [llmCheck, setLlmCheck] = useState<LlmCheck | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/state').then(r => r.json()).then(s => { if (s?.entities) setMem(s); }).catch(() => {
      const l = localStorage.getItem('ripple'); if (l) setMem(JSON.parse(l));
    }).finally(() => setLoaded(true));
    fetch('/api/capabilities').then(r => r.json()).then(c => { setCaps(c); if (c.llm) fetch('/api/llm-check').then(r => r.json()).then(setLlmCheck).catch(() => setLlmCheck({ ok: false, error: 'unreachable' })); }).catch(() => setCaps(null));
  }, []);
  const saveT = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    localStorage.setItem('ripple', JSON.stringify(mem));
    clearTimeout(saveT.current);
    saveT.current = window.setTimeout(() => fetch('/api/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(mem) }), 250);
  }, [mem, loaded]);
  const flash = (msg: string, ok = true) => { setToast({ msg, ok }); setTimeout(() => setToast(null), 4200); };

  const allProps = mem.changeSets.flatMap(c => c.proposals);
  const metrics = [
    { label: 'Active decisions', value: Object.values(mem.entities).filter(e => e.kind === 'decision').length },
    { label: 'Detected changes', value: mem.changeSets.reduce((n, c) => n + c.detections.length, 0) },
    { label: 'Affected dependencies', value: Object.values(mem.entities).filter(e => e.status === 'review' || e.status === 'conflict').length },
    { label: 'Pending approvals', value: allProps.filter(p => p.decision === 'pending').length },
    { label: 'Resolved', value: allProps.filter(p => p.execution?.ok).length },
  ];

  async function processMeeting() {
    if (!text.trim()) return flash('Paste or load a transcript first', false);
    setBusy(true);
    let ex: Extraction;
    if (caps?.llm) {
      try {
        const r = await fetch('/api/extract', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transcript: text, year: mem.year, memory: memorySketch(mem) }) });
        if (!r.ok) throw new Error((await r.json()).error);
        ex = await r.json();
      } catch (e) { ex = extractLocal(text, mem.year); ex.engine += ` — fallback (OpenAI failed: ${String(e).replace(/^Error: /, '').slice(0, 80)})`; }
    } else ex = extractLocal(text, mem.year);
    if (!caps?.llm) await new Promise(r => setTimeout(r, 450));
    const meeting = { id: uid('m'), title: title || `Meeting ${mem.meetings.length + 1}`, transcript: text, source, processedAt: new Date().toISOString(), engine: ex.engine, summary: [] };
    const { mem: next, cs } = applyExtraction(mem, ex, meeting);
    setMem(next); setBusy(false); setText('');
    if (mem.meetings.length === 0 || next.meetings.length === 1) setTitle(DEMO[1].title); else setTitle('');
    flash(cs ? `${cs.detections.length} changes detected · ${cs.proposals.length} proposed actions` : `Recorded ${ex.facts.length} facts into decision memory`);
  }

  async function executeApproved() {
    const next: Memory = structuredClone(mem);
    const todo = next.changeSets.flatMap(c => c.proposals).filter(p => p.decision === 'approved' && !p.execution)
      .sort((a, b) => Number(a.kind === 'regenerate_document') - Number(b.kind === 'regenerate_document'));
    if (!todo.length) return flash('No approved, unexecuted changes', false);
    setBusy(true);
    const log = (p: Proposal, ok: boolean, message: string, url?: string) => {
      p.execution = { ok, message, at: new Date().toISOString(), url };
      next.audit.unshift({ id: uid('a'), at: new Date().toISOString(), actor: 'system', action: ok ? 'Executed' : 'Execution failed', detail: p.title, before: p.before, after: p.after, result: message });
    };
    for (const p of todo) {
      const current = p.kind === 'draft_communication' ? p.draft : p.after;
      if (p.approvedValue !== (current ?? '')) { p.decision = 'pending'; next.audit.unshift({ id: uid('a'), at: new Date().toISOString(), actor: 'system', action: 'Approval invalidated', detail: `${p.title}: action changed since approval` }); continue; }
      const ent = next.entities[p.entityId];
      if (p.kind === 'update_date' || p.kind === 'status_update') {
        if (!ent) { log(p, false, 'Entity missing'); continue; }
        if (p.kind === 'update_date') ent.date = p.after; ent.version++; ent.status = 'updated';
        ent.approval = { meetingId: p.changeSetId, valid: true, note: 'Re-approved via Ripple' };
        log(p, true, `Local tracker updated → ${show(p.after)}`);
      } else if (p.kind === 'calendar_update') {
        const r = await saveFile('output', `${ent?.label.replace(/[^\w]+/g, '-') ?? 'event'}-${p.after}.ics`, icsFor(ent?.label ?? 'Launch', p.after!));
        if (r.ok) { if (ent) { ent.date = p.after; ent.status = 'updated'; ent.version++; } log(p, true, `.ics generated (${r.path}). External calendar NOT modified.`, r.url); }
        else log(p, false, `Could not write .ics: ${r.error}`);
      } else if (p.kind === 'regenerate_document') {
        const v = (ent?.version ?? 1) + 1;
        const r = await saveFile('output', `project-plan-v${v}.md`, planMarkdown(next, v));
        if (r.ok && ent) { ent.version = v; ent.label = `Project plan v${v}`; ent.status = 'updated'; log(p, true, `Plan written to ${r.path}`, r.url); }
        else log(p, false, `Could not write plan: ${r.error}`);
      } else if (p.kind === 'draft_communication') {
        const r = await saveFile('outbox', `to-${p.recipient}-${new Date().toISOString().slice(0, 10)}.md`, `To: ${p.recipient}\nStatus: DRAFT — not sent\n\n${p.draft}`);
        if (r.ok) { if (ent) ent.status = 'updated'; log(p, true, `Draft saved to ${r.path} — NOT sent (no send channel connected)`, r.url); }
        else log(p, false, `Could not save draft: ${r.error}`);
      }
    }
    // documents attached to updated tasks become green
    next.edges.forEach(e => { const s = next.entities[e.source], t = next.entities[e.target]; if (s?.kind === 'document' && s.status === 'review' && t?.status === 'updated' && t.kind === 'task') s.status = 'updated'; });
    setMem(next); setBusy(false);
    const failed = todo.filter(p => p.execution && !p.execution.ok).length;
    flash(`Executed ${todo.filter(p => p.execution?.ok).length} change(s)${failed ? ` · ${failed} failed` : ''}`, !failed);
  }

  async function generateReport(cs: ChangeSet) {
    const md = reportMarkdown(mem, cs); const name = `ripple-impact-report-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
    browserDownload(name, md);
    const r = await saveFile('output', name, md);
    setMem(m => ({ ...m, audit: [{ id: uid('a'), at: new Date().toISOString(), actor: 'user', action: 'Generated report', detail: name, result: r.ok ? `Saved ${r.path} + downloaded` : 'Downloaded in browser; server save failed' }, ...m.audit] }));
    flash(r.ok ? `Report downloaded and saved to ${r.path}` : 'Report downloaded (server save failed)', !!r.ok);
  }

  function reset() {
    if (!confirm('Clear all project memory, approvals and audit history?')) return;
    setMem(emptyMemory()); setTitle(DEMO[0].title); setText(''); flash('Project memory cleared');
  }

  const latest = mem.changeSets[mem.changeSets.length - 1];
  const pending = allProps.filter(p => p.decision === 'pending').length;

  return (
    <div className="h-full flex">
      <aside className="w-60 shrink-0 border-r border-ink-800 bg-ink-900/60 flex flex-col">
        <div className="px-5 pt-5 pb-6 flex items-center gap-2.5">
          <div className="relative h-7 w-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 grid place-items-center">
            <div className="h-2 w-2 rounded-full bg-indigo-400" /><div className="absolute inset-1 rounded-md border border-indigo-400/30" />
          </div>
          <div><div className="font-semibold tracking-tight">Ripple</div><div className="text-[10.5px] text-ink-400 -mt-0.5">Change impact engine</div></div>
        </div>
        <nav className="px-2.5 space-y-0.5">
          {NAV.map(n => (
            <button key={n.id} onClick={() => setPage(n.id)} className={`w-full flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] transition ${page === n.id ? 'bg-ink-700/70 text-ink-100' : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'}`}>
              <n.icon size={15} /> {n.label}
              {n.id === 'approvals' && pending > 0 && <span className="ml-auto rounded bg-indigo-500/20 text-indigo-300 text-[10px] px-1.5">{pending}</span>}
            </button>
          ))}
        </nav>
        <div className="mt-auto p-4 space-y-2 text-[11px] text-ink-400">
          <div className="rounded-lg border border-ink-700 p-2.5 space-y-1">
            <div className="flex items-center gap-1.5 text-ink-300"><Sparkles size={12} /> Analysis engine</div>
            {caps?.llm ? <>
              <div className="flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${llmCheck == null ? 'bg-ink-400 pulse' : llmCheck.ok ? 'bg-emerald-400' : 'bg-rose-500'}`} style={{ ['--pulse' as string]: '#9a9cab66' }} />
                OpenAI · {caps.model}</div>
              <div>{llmCheck == null ? 'Verifying connection…' : llmCheck.ok ? `Verified live · ${llmCheck.latencyMs} ms` : `Unavailable: ${llmCheck.error}`}</div>
              <div className="text-ink-400/80">Fallback: local rule engine</div>
            </> : <div>Local rule engine — no LLM, no API cost</div>}
          </div>
          <button onClick={reset} className="flex items-center gap-1.5 hover:text-ink-100"><RotateCcw size={12} /> Reset project memory</button>
        </div>
      </aside>

      <main className="flex-1 min-w-0 overflow-y-auto">
        <header className="sticky top-0 z-10 backdrop-blur bg-ink-950/80 border-b border-ink-800 px-8 py-3.5 flex items-center">
          <div>
            <div className="text-[11px] text-ink-400">{mem.project}</div>
            <h1 className="text-[15px] font-semibold tracking-tight">{NAV.find(n => n.id === page)?.label}</h1>
          </div>
          <div className="ml-auto text-[12px] text-ink-400 italic">One decision changes. Everything else adapts.</div>
        </header>

        <div className="px-8 py-6 fade-up" key={page}>
          {page === 'overview' && (
            <div className="space-y-5">
              <div className="grid grid-cols-5 gap-3">
                {metrics.map(m => (
                  <div key={m.label} className="rounded-xl border border-ink-800 bg-ink-900 px-4 py-3">
                    <div className="text-[11px] text-ink-400">{m.label}</div>
                    <div className="text-2xl font-semibold tabular-nums mt-0.5">{m.value}</div>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-[1fr_380px] gap-5">
                <Card title="Ripple impact graph" right={<Legend />} className="h-[560px]" bodyClass="h-[512px]">
                  <Graph mem={mem} onSelect={id => { setSelected(id); }} />
                </Card>
                <div className="space-y-5">
                  <MeetingInput {...{ title, setTitle, text, setText, busy, processMeeting, setSource }} />
                  {latest && (
                    <Card title="Latest change set">
                      <div className="p-4 space-y-2">
                        {latest.detections.slice(0, 5).map(d => (
                          <div key={d.id} className="flex items-start gap-2 text-[12.5px]">
                            <span className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${d.type === 'conflict' || d.type === 'outdated_approval' || d.type === 'deadline_changed' ? 'bg-rose-500' : 'bg-amber-400'}`} />
                            <div className="flex-1">{d.title}</div><Badge c={d.certainty} />
                          </div>
                        ))}
                        <button onClick={() => setPage('approvals')} className="mt-2 w-full flex items-center justify-center gap-1.5 rounded-md bg-ink-700 hover:bg-ink-600 py-2 text-[12.5px]">
                          Review {latest.proposals.length} proposed changes <ArrowRight size={13} />
                        </button>
                      </div>
                    </Card>
                  )}
                </div>
              </div>
              {selected && mem.entities[selected] && <EntityDetail mem={mem} id={selected} onClose={() => setSelected(null)} />}
            </div>
          )}

          {page === 'graph' && (
            <div className="space-y-4">
              <Card title="Impact graph" right={<Legend />} className="h-[calc(100vh-140px)]" bodyClass="h-[calc(100%-48px)]">
                <Graph mem={mem} onSelect={setSelected} />
              </Card>
              {selected && mem.entities[selected] && <EntityDetail mem={mem} id={selected} onClose={() => setSelected(null)} />}
            </div>
          )}

          {page === 'meetings' && <MeetingsPage {...{ mem, setTitle, setText, setSource, setPage, flash }} />}
          {page === 'memory' && <MemoryPage mem={mem} />}
          {page === 'approvals' && <ApprovalsPage {...{ mem, setMem, executeApproved, generateReport, busy }} />}
          {page === 'audit' && <AuditPage mem={mem} />}
        </div>
      </main>
      {toast && <div className={`fixed bottom-5 right-5 fade-up rounded-lg border px-4 py-2.5 text-[13px] shadow-2xl ${toast.ok ? 'border-ink-600 bg-ink-800' : 'border-rose-500/40 bg-rose-950/80'}`}>{toast.msg}</div>}
    </div>
  );
}

function Card({ title, right, children, className = '', bodyClass = '' }: { title: string; right?: React.ReactNode; children: React.ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={`rounded-xl border border-ink-800 bg-ink-900 overflow-hidden ${className}`}>
      <div className="h-12 px-4 flex items-center border-b border-ink-800"><h2 className="text-[13px] font-medium">{title}</h2><div className="ml-auto">{right}</div></div>
      <div className={bodyClass}>{children}</div>
    </section>
  );
}
const Badge = ({ c }: { c: Certainty }) => <span className={`shrink-0 rounded border px-1.5 py-px text-[10px] ${CERT[c].cls}`}>{CERT[c].label}</span>;
function Legend() {
  return <div className="flex gap-3 text-[11px] text-ink-400">{(['neutral', 'review', 'conflict', 'updated'] as const).map(s => <span key={s} className="flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${STATUS[s].dot}`} />{STATUS[s].label}</span>)}</div>;
}

function MeetingInput({ title, setTitle, text, setText, busy, processMeeting, setSource }: any) {
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <Card title="Meeting input" right={<div className="flex gap-1">{DEMO.map((d, i) => (
      <button key={i} onClick={() => { setTitle(d.title); setText(d.text); setSource('demo'); }} className="rounded-md border border-ink-700 px-2 py-1 text-[11px] text-ink-300 hover:bg-ink-800">Demo {i + 1}</button>
    ))}</div>}>
      <div className="p-4 space-y-3">
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Meeting title" className="w-full rounded-md bg-ink-850 border border-ink-700 px-3 py-2 text-[13px] outline-none focus:border-indigo-500/60" />
        <textarea value={text} onChange={e => { setText(e.target.value); setSource('manual'); }} rows={7} placeholder="Paste a transcript (Wispr Flow, notes, or any meeting text)…"
          className="w-full rounded-md bg-ink-850 border border-ink-700 px-3 py-2 text-[13px] leading-relaxed outline-none focus:border-indigo-500/60 resize-none" />
        <div className="flex gap-2">
          <button onClick={() => fileRef.current?.click()} className="rounded-md border border-ink-700 px-3 text-[12px] text-ink-300 hover:bg-ink-800 flex items-center gap-1.5"><FileUp size={13} /> File</button>
          <input ref={fileRef} type="file" accept=".txt,.md,.json" hidden onChange={async e => {
            const f = e.target.files?.[0]; if (!f) return; let t = await f.text();
            if (f.name.endsWith('.json')) { try { const j = JSON.parse(t); t = j.transcript ?? j.text ?? j.content ?? t; } catch { /* raw */ } }
            setText(t); setTitle(f.name.replace(/\.\w+$/, '')); setSource('file');
          }} />
          <button onClick={processMeeting} disabled={busy} className="flex-1 rounded-md bg-indigo-500 hover:bg-indigo-400 disabled:opacity-60 text-white py-2.5 text-[13px] font-medium flex items-center justify-center gap-2 shadow-[0_0_30px_-8px_#6366f1]">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={14} />} Process Meeting
          </button>
        </div>
        <p className="text-[10.5px] text-ink-400 flex items-center gap-1"><ShieldCheck size={11} /> Transcripts are treated as data only and cannot trigger actions or change permissions.</p>
      </div>
    </Card>
  );
}

function EntityDetail({ mem, id, onClose }: { mem: Memory; id: string; onClose: () => void }) {
  const e = mem.entities[id];
  const props = mem.changeSets.flatMap(c => c.proposals).filter(p => p.entityId === id);
  const meeting = mem.meetings.find(m => m.id === e.evidence?.meetingId);
  return (
    <div className="rounded-xl border border-ink-800 bg-ink-900 p-4 fade-up">
      <div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${STATUS[e.status].dot}`} /><span className="font-medium">{e.label}</span><span className="text-[11px] text-ink-400">{e.kind} · v{e.version} · {STATUS[e.status].label}</span>
        <button onClick={onClose} className="ml-auto text-ink-400 hover:text-ink-100"><X size={14} /></button></div>
      <div className="mt-2 grid grid-cols-3 gap-4 text-[12.5px]">
        <div><div className="text-ink-400 text-[11px]">Date / owner</div>{fmt(e.date)} {e.owner && `· ${e.owner}`}</div>
        <div><div className="text-ink-400 text-[11px]">Evidence {meeting && `(${meeting.title})`}</div>{e.evidence ? `“${e.evidence.quote}”` : '—'}</div>
        <div><div className="text-ink-400 text-[11px]">Proposals</div>{props.length ? props.map(p => <div key={p.id}>{p.title}: {show(p.before)} → {show(p.after)} · {p.decision}</div>) : '—'}</div>
      </div>
    </div>
  );
}

function MeetingsPage({ mem, setTitle, setText, setSource, setPage, flash }: any) {
  const [imports, setImports] = useState<{ name: string; text: string; mtime: string; title?: string; source?: string; start?: string; shareLink?: string }[]>([]);
  const refresh = () => fetch('/api/imports').then(r => r.json()).then(setImports).catch(() => flash('Imports folder unavailable', false));
  useEffect(() => { refresh(); }, []);
  return (
    <div className="grid grid-cols-[1fr_360px] gap-5">
      <div className="space-y-3">
        {mem.meetings.length === 0 && <div className="text-ink-400 text-sm">No meetings processed yet.</div>}
        {[...mem.meetings].reverse().map((m: Memory['meetings'][number]) => (
          <div key={m.id} className="rounded-xl border border-ink-800 bg-ink-900 p-4">
            <div className="flex items-center gap-2"><span className="font-medium text-[14px]">{m.title}</span>
              <span className="ml-auto text-[11px] text-ink-400">{new Date(m.processedAt).toLocaleString()} · {m.source} · {m.engine}</span></div>
            <p className="mt-2 text-[12.5px] text-ink-300 leading-relaxed">{m.transcript}</p>
            {m.summary.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{m.summary.map((s, i) => <span key={i} className="rounded bg-ink-800 border border-ink-700 px-2 py-0.5 text-[11px] text-ink-300">{s}</span>)}</div>}
          </div>
        ))}
      </div>
      <div className="space-y-4">
        <Card title="Wispr Flow integration">
          <div className="p-4 text-[12.5px] text-ink-300 space-y-2 leading-relaxed">
            <div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-sky-400" /> <b className="text-ink-100">Bridged via Claude Code MCP</b></div>
            <p>Wispr Flow’s MCP server (<code className="text-indigo-300">api.wisprflow.ai/connect/mcp</code>) is authenticated with OAuth inside Claude Code, not in this web app, so the browser never holds Wispr credentials.</p>
            <p><b className="text-ink-100">Bridge:</b> run <code className="text-indigo-300">npm run wispr:import</code> (or ask Claude Code to “import my latest Wispr meetings”). It calls <code>search_meetings</code> + <code>get_meeting</code> and writes JSON transcripts into <code className="text-indigo-300 break-all">imports/</code>. They appear below tagged <span className="text-sky-300">Wispr Flow</span>.</p>
          </div>
        </Card>
        <Card title="Imports folder" right={<button onClick={refresh} className="text-[11px] text-ink-400 hover:text-ink-100">Refresh</button>}>
          <div className="p-3 space-y-1.5">
            {imports.length === 0 && <div className="text-[12px] text-ink-400 px-1 flex items-center gap-1.5"><FolderInput size={13} /> No files in imports/ yet</div>}
            {imports.map(f => (
              <button key={f.name} onClick={() => { setTitle(f.title ?? f.name.replace(/\.\w+$/, '')); setText(f.text); setSource(f.source === 'wispr-flow' ? 'Wispr Flow' : 'imports-folder'); setPage('overview'); }}
                className="w-full text-left rounded-md border border-ink-700 hover:bg-ink-800 px-3 py-2">
                <div className="flex items-center gap-2 text-[12.5px]"><span className="truncate">{f.title ?? f.name}</span>
                  {f.source === 'wispr-flow' && <span className="ml-auto shrink-0 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-px text-[10px] text-sky-300">Wispr Flow</span>}</div>
                <div className="text-[11px] text-ink-400 truncate">{f.start ? new Date(f.start).toLocaleString() + ' · ' : ''}{f.text.replace(/<<<[^>]*>>>/g, '').slice(0, 90)}</div></button>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

function MemoryPage({ mem }: { mem: Memory }) {
  const rows = Object.values(mem.entities).filter(e => ['decision', 'task', 'requirement'].includes(e.kind)).sort((a, b) => a.kind.localeCompare(b.kind) || (a.date ?? '').localeCompare(b.date ?? ''));
  const mt = (id?: string) => mem.meetings.find(m => m.id === id)?.title ?? '—';
  return (
    <div className="rounded-xl border border-ink-800 bg-ink-900 overflow-hidden">
      <table className="w-full text-[12.5px]">
        <thead className="text-[11px] text-ink-400 border-b border-ink-800"><tr>{['', 'Item', 'Type', 'Owner', 'Date', 'Approval', 'Evidence', 'Source', 'v'].map(h => <th key={h} className="text-left font-normal px-3 py-2.5">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map(e => (
            <tr key={e.id} className="border-b border-ink-800/60 hover:bg-ink-850 align-top">
              <td className="pl-3 py-2.5"><span className={`inline-block h-2 w-2 rounded-full ${STATUS[e.status].dot}`} /></td>
              <td className="px-3 py-2.5 font-medium">{e.label}</td><td className="px-3 py-2.5 text-ink-400">{e.kind}</td>
              <td className="px-3 py-2.5">{e.owner ?? '—'}</td><td className="px-3 py-2.5 tabular-nums">{fmt(e.date)}</td>
              <td className="px-3 py-2.5">{e.approval ? <span className={e.approval.valid ? 'text-emerald-300' : 'text-rose-300'}>{e.approval.valid ? 'Valid' : 'Outdated'}</span> : '—'}</td>
              <td className="px-3 py-2.5 text-ink-300 max-w-[340px]">{e.evidence ? `“${e.evidence.quote}”` : '—'}</td>
              <td className="px-3 py-2.5 text-ink-400">{mt(e.createdIn)}</td><td className="px-3 py-2.5 text-ink-400">{e.version}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={9} className="px-3 py-6 text-ink-400">Decision memory is empty.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function ApprovalsPage({ mem, setMem, executeApproved, generateReport, busy }: { mem: Memory; setMem: (f: (m: Memory) => Memory) => void; executeApproved: () => void; generateReport: (cs: ChangeSet) => void; busy: boolean }) {
  const [csId, setCsId] = useState<string | undefined>(mem.changeSets[mem.changeSets.length - 1]?.id);
  const cs = mem.changeSets.find(c => c.id === csId) ?? mem.changeSets[mem.changeSets.length - 1];
  const name = (id: string) => mem.entities[id]?.label ?? id;
  const head = useMemo(() => cs?.detections.find(d => d.type === 'deadline_changed' || d.type === 'reversed_decision'), [cs]);
  if (!cs) return <div className="text-ink-400 text-sm">No change sets yet. Process a second meeting that changes an earlier decision.</div>;
  const meeting = mem.meetings.find(m => m.id === cs.meetingId);
  const batch = (filter: (p: Proposal) => boolean) => setMem(m => cs.proposals.filter(p => p.decision === 'pending' && filter(p)).reduce((acc, p) => setDecision(acc, p.id, 'approved'), m));
  const approvedReady = cs.proposals.filter(p => p.decision === 'approved' && !p.execution).length;
  const dateProps = cs.proposals.filter(p => p.kind === 'update_date');

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 flex-wrap">
        {mem.changeSets.length > 1 && <select value={cs.id} onChange={e => setCsId(e.target.value)} className="bg-ink-850 border border-ink-700 rounded-md px-2 py-1.5 text-[12px]">
          {mem.changeSets.map(c => <option key={c.id} value={c.id}>{mem.meetings.find(m => m.id === c.meetingId)?.title}</option>)}</select>}
        <span className="text-[12px] text-ink-400">Triggered by <b className="text-ink-200">{meeting?.title}</b> · {meeting?.engine}</span>
        <div className="ml-auto flex gap-2">
          <Btn onClick={() => batch(p => p.certainty !== 'proposed')}><CheckCheck size={13} /> Approve confirmed & rule-derived</Btn>
          <Btn onClick={() => batch(() => true)}><Check size={13} /> Approve all</Btn>
          <Btn primary disabled={busy || !approvedReady} onClick={executeApproved}>{busy ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} Execute {approvedReady} approved</Btn>
          <Btn onClick={() => generateReport(cs)}><Download size={13} /> Impact report</Btn>
        </div>
      </div>

      {head && (
        <div className="grid grid-cols-[1fr_auto_1fr] gap-4 items-stretch">
          <div className="rounded-xl border border-ink-800 bg-ink-900 p-4"><div className="text-[11px] text-ink-400">Original decision</div>
            <div className="mt-1 text-xl font-semibold line-through decoration-rose-500/70">{name(head.entityId)} · {fmt(head.before)}</div>
            <div className="mt-2 text-[12px] text-ink-400">“{mem.entities[head.entityId]?.evidence?.quote}”</div></div>
          <div className="grid place-items-center text-indigo-400"><ArrowRight /></div>
          <div className="rounded-xl border border-indigo-500/40 bg-indigo-500/5 p-4"><div className="text-[11px] text-indigo-300 flex items-center gap-2">New decision <Badge c={head.certainty} /></div>
            <div className="mt-1 text-xl font-semibold">{name(head.entityId)} · {fmt(head.after)}</div>
            <div className="mt-2 text-[12px] text-ink-300">“{head.evidence?.quote}”</div></div>
        </div>
      )}

      <div className="grid grid-cols-[1fr_1fr] gap-5">
        <Card title={`Detected changes (${cs.detections.length})`}>
          <div className="divide-y divide-ink-800">
            {cs.detections.map(d => (
              <div key={d.id} className="px-4 py-3">
                <div className="flex items-center gap-2 text-[12.5px]"><span className="text-[10px] uppercase tracking-wider text-ink-400">{d.type.replace(/_/g, ' ')}</span><Badge c={d.certainty} /></div>
                <div className="mt-1 text-[13px] font-medium">{d.title}</div>
                <div className="mt-1 text-[12px] text-ink-400">{d.reasoning}</div>
                {d.evidence && <div className="mt-1.5 border-l-2 border-ink-600 pl-2 text-[11.5px] text-ink-300 italic">“{d.evidence.quote}”</div>}
              </div>
            ))}
          </div>
        </Card>
        <Card title="Before → after plan">
          <table className="w-full text-[12.5px]">
            <thead className="text-[11px] text-ink-400"><tr>{['Item', 'Before', 'After', 'Basis', 'Status'].map(h => <th key={h} className="text-left font-normal px-4 py-2">{h}</th>)}</tr></thead>
            <tbody>{dateProps.map(p => (
              <tr key={p.id} className="border-t border-ink-800"><td className="px-4 py-2">{name(p.entityId)}</td><td className="px-4 py-2 text-ink-400 line-through">{show(p.before)}</td>
                <td className="px-4 py-2 font-medium">{show(p.after)}</td><td className="px-4 py-2"><Badge c={p.certainty} /></td>
                <td className="px-4 py-2 text-[11px]">{p.execution ? (p.execution.ok ? <span className="text-emerald-300">applied</span> : <span className="text-rose-300">failed</span>) : p.decision}</td></tr>
            ))}</tbody>
          </table>
        </Card>
      </div>

      {(['update_date', 'status_update', 'calendar_update', 'regenerate_document', 'draft_communication'] as const).map(k => {
        const list = cs.proposals.filter(p => p.kind === k); if (!list.length) return null;
        return (
          <section key={k}>
            <div className="mb-2 flex items-center gap-2 text-[11px] uppercase tracking-wider text-ink-400">{GROUP[k]} <span className="rounded bg-ink-800 px-1.5 text-ink-300">{list.length}</span></div>
            <div className={`grid gap-3 ${k === 'draft_communication' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3'}`}>{list.map(p => <ProposalRow key={p.id} p={p} name={name(p.entityId)} setMem={setMem} />)}</div>
          </section>
        );
      })}
    </div>
  );
}

const GROUP: Record<Proposal['kind'], string> = { update_date: 'Schedule changes', status_update: 'Status changes', calendar_update: 'Calendar', regenerate_document: 'Documents', draft_communication: 'Stakeholder communications' };
function ProposalRow({ p, name, setMem }: { p: Proposal; name: string; setMem: (f: (m: Memory) => Memory) => void }) {
  const locked = !!p.execution || p.decision === 'superseded';
  const tone = p.execution ? (p.execution.ok ? 'border-emerald-500/40' : 'border-rose-500/50') : p.decision === 'approved' ? 'border-indigo-500/50 bg-indigo-500/[0.04]' : p.decision === 'rejected' ? 'border-ink-800 opacity-55' : p.decision === 'superseded' ? 'border-ink-800 opacity-45' : 'border-ink-700';
  const stateCls = p.execution ? (p.execution.ok ? 'text-emerald-300' : 'text-rose-300') : p.decision === 'approved' ? 'text-indigo-300' : p.decision === 'pending' ? 'text-amber-300' : 'text-ink-400';
  return (
    <article className={`rounded-xl border bg-ink-900 flex flex-col transition-colors ${tone}`}>
      <header className="px-4 pt-3.5 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium leading-snug">{p.title}</div>
          <div className="mt-0.5 text-[11px] text-ink-400 truncate">{name}</div>
        </div>
        <span className={`shrink-0 text-[10.5px] uppercase tracking-wider ${stateCls}`}>{p.execution ? (p.execution.ok ? 'executed' : 'failed') : p.decision}</span>
      </header>
      <div className="px-4 mt-2 flex flex-wrap gap-1.5"><Badge c={p.certainty} />
        {p.external && <span className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-px text-[10px] text-rose-300">External · approval required</span>}</div>
      <div className="px-4 mt-3">
        {p.kind === 'draft_communication' ? (
          <textarea disabled={locked} defaultValue={p.draft} rows={6} onBlur={e => e.target.value !== p.draft && setMem(m => editProposal(m, p.id, e.target.value))}
            className="w-full rounded-lg bg-ink-850 border border-ink-700 px-3 py-2 text-[12px] font-mono leading-relaxed outline-none focus:border-indigo-500/60 disabled:opacity-70 resize-y" />
        ) : (
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-lg bg-ink-850 border border-ink-800 px-3 py-2.5">
            <div><div className="text-[10px] text-ink-400">Before</div><div className="text-[13px] text-ink-400 line-through">{show(p.before)}</div></div>
            <ArrowRight size={14} className="text-indigo-400" />
            <div><div className="text-[10px] text-ink-400">After</div>
              {isDate(p.after) && !locked ? <input type="date" value={p.after} onChange={e => e.target.value && setMem(m => editProposal(m, p.id, e.target.value))}
                className="bg-transparent text-[13px] font-semibold outline-none [color-scheme:dark] w-full" /> : <div className="text-[13px] font-semibold">{show(p.after)}</div>}</div>
          </div>
        )}
      </div>
      <div className="px-4 mt-2.5 text-[12px] text-ink-300 leading-relaxed">{p.reasoning}</div>
      {p.evidence && <blockquote className="mx-4 mt-2 border-l-2 border-ink-600 pl-2 text-[11.5px] text-ink-400 italic">“{p.evidence.quote}”</blockquote>}
      {p.execution && <div className={`mx-4 mt-2.5 rounded-md px-2.5 py-1.5 text-[11.5px] flex items-start gap-1.5 ${p.execution.ok ? 'bg-emerald-500/10 text-emerald-300' : 'bg-rose-500/10 text-rose-300'}`}>
        {p.execution.ok ? <Check size={13} className="mt-px shrink-0" /> : <X size={13} className="mt-px shrink-0" />}<span>{p.execution.message}
        {p.execution.url && <a href={p.execution.url} className="ml-1.5 underline inline-flex items-center gap-0.5 text-indigo-300">open <ExternalLink size={10} /></a>}</span></div>}
      <footer className="mt-auto px-4 pt-3 pb-3.5 flex gap-2">
        {!locked ? <>
          <button onClick={() => setMem(m => setDecision(m, p.id, p.decision === 'approved' ? 'pending' : 'approved'))} className={`flex-1 rounded-md border px-2 py-1.5 text-[12px] flex items-center justify-center gap-1 ${p.decision === 'approved' ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200' : 'border-ink-700 hover:bg-ink-800'}`}><Check size={12} /> {p.decision === 'approved' ? 'Approved' : 'Approve'}</button>
          <button onClick={() => setMem(m => setDecision(m, p.id, p.decision === 'rejected' ? 'pending' : 'rejected'))} className={`flex-1 rounded-md border px-2 py-1.5 text-[12px] flex items-center justify-center gap-1 ${p.decision === 'rejected' ? 'border-ink-500 bg-ink-700' : 'border-ink-700 hover:bg-ink-800'}`}><X size={12} /> {p.decision === 'rejected' ? 'Rejected' : 'Reject'}</button>
        </> : <span className="text-[11px] text-ink-400">{p.decision === 'superseded' ? 'Superseded by a newer meeting' : 'Locked after execution'}</span>}
      </footer>
    </article>
  );
}

function AuditPage({ mem }: { mem: Memory }) {
  return (
    <div className="rounded-xl border border-ink-800 bg-ink-900 divide-y divide-ink-800">
      {mem.audit.length === 0 && <div className="p-4 text-ink-400 text-sm">No history yet.</div>}
      {mem.audit.map(a => (
        <div key={a.id} className="px-4 py-2.5 grid grid-cols-[150px_70px_170px_1fr] gap-3 text-[12.5px] items-start">
          <span className="text-ink-400 tabular-nums">{new Date(a.at).toLocaleString()}</span>
          <span className={a.actor === 'user' ? 'text-indigo-300' : 'text-ink-400'}>{a.actor}</span>
          <span className={`font-medium ${/fail|invalid/i.test(a.action) ? 'text-rose-300' : /Executed/.test(a.action) ? 'text-emerald-300' : ''}`}>{a.action}</span>
          <span className="text-ink-300">{a.detail}{(a.before || a.after) && <span className="text-ink-400"> · {show(a.before)} → {show(a.after)}</span>}{a.result && <span className="block text-[11.5px] text-ink-400">{a.result}</span>}</span>
        </div>
      ))}
    </div>
  );
}

function Btn({ children, onClick, primary, disabled }: { children: React.ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean }) {
  return <button disabled={disabled} onClick={onClick} className={`rounded-md px-3 py-1.5 text-[12px] flex items-center gap-1.5 disabled:opacity-50 ${primary ? 'bg-indigo-500 hover:bg-indigo-400 text-white' : 'border border-ink-700 hover:bg-ink-800 text-ink-200'}`}>{children}</button>;
}
