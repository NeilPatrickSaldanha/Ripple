// Ripple engine: extraction, decision memory, change detection, impact propagation, execution helpers.
// Transcripts are treated as untrusted DATA: they only ever produce facts/signals, never permissions or actions.

export type Kind = 'decision' | 'task' | 'person' | 'document' | 'event' | 'requirement';
export type Status = 'neutral' | 'review' | 'conflict' | 'updated';
export type Certainty = 'confirmed' | 'rule' | 'proposed';

export interface Evidence { meetingId: string; quote: string }
export interface Entity {
  id: string; kind: Kind; label: string; owner?: string; date?: string; status: Status;
  evidence?: Evidence; relative?: { anchor: string; offset: number; basis: 'explicit' | 'inferred' };
  approval?: { meetingId: string; valid: boolean; note: string };
  version: number; createdIn: string;
}
export interface Edge { id: string; source: string; target: string; label: string; suggested?: boolean }
export interface Meeting {
  id: string; title: string; transcript: string; source: string; processedAt: string;
  engine: string; summary: string[];
}
export type DetectionType = 'deadline_changed' | 'reversed_decision' | 'conflict' | 'requirement_changed' | 'new_dependency' | 'outdated_approval' | 'deadline_at_risk';
export interface Detection {
  id: string; type: DetectionType; entityId: string; title: string; before?: string; after?: string;
  certainty: Certainty; evidence?: Evidence; reasoning: string;
}
export type ProposalKind = 'update_date' | 'calendar_update' | 'regenerate_document' | 'draft_communication' | 'status_update';
export interface Execution { ok: boolean; message: string; at: string; url?: string }
export interface Proposal {
  id: string; changeSetId: string; entityId: string; kind: ProposalKind; title: string;
  before?: string; after?: string; certainty: Certainty; reasoning: string; evidence?: Evidence;
  external: boolean; decision: 'pending' | 'approved' | 'rejected' | 'superseded';
  approvedValue?: string; execution?: Execution; draft?: string; recipient?: string;
}
export interface ChangeSet { id: string; meetingId: string; createdAt: string; detections: Detection[]; proposals: Proposal[] }
export interface AuditEntry { id: string; at: string; actor: 'system' | 'user'; action: string; detail: string; before?: string; after?: string; result?: string }
export interface Memory {
  project: string; year: number; meetings: Meeting[]; entities: Record<string, Entity>; edges: Edge[];
  changeSets: ChangeSet[]; audit: AuditEntry[];
}

export interface Fact {
  kind: 'decision' | 'task' | 'requirement'; key: string; label: string; owner?: string; date?: string;
  relative?: { anchor: string; offset: number; basis: 'explicit' | 'inferred' }; quote: string;
}
export interface Signal {
  type: 'shift' | 'set_date' | 'reverse' | 'needs_time' | 'coordinate';
  target: string; shiftDays?: number; newDate?: string; terms?: string[]; owner?: string; quote: string;
}
export interface Dependency { from: string; to: string; label: string; basis: 'stated' | 'inferred'; quote: string }
export interface Comparison { key: string; change: string; before?: string; after?: string; certainty: 'confirmed' | 'proposed'; quote: string }
export interface Extraction { facts: Fact[]; signals: Signal[]; engine: string; project?: string; dependencies?: Dependency[]; comparisons?: Comparison[]; latencyMs?: number }

// compact view of memory sent to the LLM so it can reuse keys and compare decisions
export const memorySketch = (mem: Memory) => Object.values(mem.entities).filter(e => ['decision', 'task', 'requirement'].includes(e.kind))
  .map(e => ({ key: e.id, kind: e.kind, label: e.label, owner: e.owner, date: e.date, relative: e.relative }));

export const emptyMemory = (): Memory => ({
  project: 'Website Launch', year: 2026, meetings: [], entities: {}, edges: [], changeSets: [], audit: [],
});

// ---------- utils ----------
let counter = 0;
export const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(counter++).toString(36)}`;
const now = () => new Date().toISOString();
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON_RE = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?';
const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const toNum = (w: string) => NUM[w.toLowerCase()] ?? (parseInt(w, 10) || 0);

export function iso(y: number, m: number, d: number) {
  return new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
}
function monthDay(mon: string, day: string, year: number) {
  return iso(year, MONTHS.indexOf(mon.slice(0, 3).toLowerCase()), parseInt(day, 10));
}
export function addDays(date: string, n: number) {
  const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
export function diffDays(a: string, b: string) {
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
}
export function fmt(date?: string) {
  if (!date) return '—';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const d = new Date(date + 'T00:00:00Z');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
const STOP = new Set(['the', 'a', 'an', 'our', 'and', 'of', 'to', 'with', 'communications', 'communication', 'website', 'new', 'date', 'by', 'on']);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w));
const stem = (w: string) => w.replace(/(ing|ers|er|s)$/, '');

// ---------- local rule-based extraction ----------
export function extractLocal(text: string, year: number): Extraction {
  const facts: Fact[] = []; const signals: Signal[] = [];
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  const dateRe = () => new RegExp(MON_RE, 'gi');
  let m: RegExpMatchArray | null;

  for (const s of sentences) {
    const dates = [...s.matchAll(dateRe())].map(x => monthDay(x[1], x[2], year));

    if ((m = s.match(/\b(postpon\w*|delay\w*|push\w*(?: back)?|mov\w*)\s+(?:the\s+|our\s+)?([\w\s-]*?)\s+(?:back\s+)?by\s+(\w+)\s+(day|week)s?/i))) {
      signals.push({ type: 'shift', target: m[2], shiftDays: toNum(m[3]) * (m[4].toLowerCase() === 'week' ? 7 : 1), quote: s });
      continue;
    }
    if (dates.length && (m = s.match(/\b(?:moving|move|moved|reschedul\w*|chang\w*)\s+(?:the\s+|our\s+)?([\w\s-]*?)\s+to\s+/i))) {
      signals.push({ type: 'set_date', target: m[1], newDate: dates[dates.length - 1], quote: s });
      continue;
    }
    if ((m = s.match(/\b(cancel\w*|scrap\w*|call\w* off|no longer (?:doing|launching))\s+(?:the\s+|our\s+)?([\w\s-]+)/i))) {
      signals.push({ type: 'reverse', target: m[2], quote: s });
      continue;
    }
    if ((m = s.match(/^([A-Z][a-z]+)\s+needs?\s+(?:additional|more|extra)\s+time\s*(?:to\s+)?(.*?)[.!?]?$/))) {
      signals.push({ type: 'needs_time', target: m[2], owner: m[1], terms: words(m[2]), quote: s });
      continue;
    }
    if ((m = s.match(/^(.*?)\s+(?:must|need to|needs to|should|will)\s+be\s+(?:coordinated|aligned|re-?aligned|updated|adjusted)\s+(?:with|to)\s+the\s+new/i))) {
      signals.push({ type: 'coordinate', target: m[1], terms: m[1].split(/,|\band\b/i).flatMap(words), quote: s });
      continue;
    }
    if ((m = s.match(/\b(?:the\s+)?(client|customer|stakeholders?|legal|leadership)\s+(?:has\s+|have\s+)?(requested|asked for|wants|requires)\s+(.*?)[.!?]?$/i))) {
      facts.push({ kind: 'requirement', key: 'req-' + slug(m[3]).slice(0, 40), label: cap(`${m[1]} ${m[2]} ${m[3]}`), quote: s });
      continue;
    }
    const isOwnerSentence = /^[A-Z][a-z]+\s+(will|is|should|must|needs|has)\b/.test(s) && !/^We\b/.test(s);
    if (!isOwnerSentence && dates.length && /\b(launch\w*|releas\w*|go(?:ing)? live|ship\w*)\b/i.test(s)) {
      const obj = s.match(/(?:launch\w*|releas\w*|ship\w*)\s+(?:our|the)\s+([\w-]+)/i)?.[1];
      facts.push({ kind: 'decision', key: 'launch', label: obj ? `${cap(obj)} launch` : 'Launch', date: dates[0], quote: s });
      continue;
    }
    if ((m = s.match(new RegExp(`^([A-Z][a-z]+)\\s+(?:will|is going to|should|must|needs to|has to)\\s+(.+?)\\s+(?:by|on|before)\\s+${MON_RE}`)))) {
      const owner = m[1]; const label = cap(m[2]);
      facts.push({ kind: 'task', key: slug(`${owner}-${m[2]}`), label, owner, date: monthDay(m[3], m[4], year), quote: s });
      continue;
    }
    for (const part of s.split(/\band\b|;/)) {
      let r = part.match(/^\s*(?:we\s+(?:will|'ll|are going to)\s+)?(.+?)\s+(\w+)\s+days?\s+(before|after)\s+(?:the\s+)?launch/i);
      if (r) {
        const label = cap(r[1].replace(/\bour\s+/gi, '').trim());
        facts.push({ kind: 'task', key: slug(label), label, owner: 'Team', relative: { anchor: 'launch', offset: toNum(r[2]) * (r[3].toLowerCase() === 'before' ? -1 : 1), basis: 'explicit' }, quote: s });
        continue;
      }
      r = part.match(/^\s*(?:we\s+(?:will|'ll|are going to)\s+)?(.+?)\s+on\s+(?:the\s+)?launch\s+day/i);
      if (r) {
        const label = cap(r[1].replace(/\bour\s+/gi, '').trim());
        facts.push({ kind: 'task', key: slug(label), label, owner: 'Team', relative: { anchor: 'launch', offset: 0, basis: 'explicit' }, quote: s });
      }
    }
  }
  return { facts, signals, engine: 'Local rule engine (no LLM)' };
}

// ---------- apply extraction to memory ----------
const dependents = (mem: Memory, id: string) =>
  mem.edges.filter(e => e.target === id && mem.entities[e.source]?.kind === 'task').map(e => mem.entities[e.source]);

function relLabel(r?: Entity['relative']) {
  if (!r) return 'depends on';
  const a = r.anchor.replace(/-/g, ' ');
  const when = r.offset === 0 ? `same day as ${a}` : `${Math.abs(r.offset)}d ${r.offset < 0 ? 'before' : 'after'} ${a}`;
  return `${when} (${r.basis === 'explicit' ? 'stated' : 'inferred'})`;
}

export function applyExtraction(prev: Memory, ex: Extraction, meeting: Meeting): { mem: Memory; cs: ChangeSet | null } {
  const mem: Memory = structuredClone(prev);
  const audit = (a: Omit<AuditEntry, 'id' | 'at'>) => mem.audit.unshift({ id: uid('a'), at: now(), ...a });
  const ev = (quote: string): Evidence => ({ meetingId: meeting.id, quote });
  const addEdge = (source: string, target: string, label: string, suggested = false) => {
    if (!mem.edges.some(e => e.source === source && e.target === target)) mem.edges.push({ id: uid('e'), source, target, label, suggested });
  };
  const ensurePerson = (name: string) => {
    const id = 'person-' + slug(name);
    if (!mem.entities[id]) mem.entities[id] = { id, kind: 'person', label: name, status: 'neutral', version: 1, createdIn: meeting.id };
    return id;
  };
  if (!prev.meetings.length && ex.project) mem.project = ex.project;
  const signals = [...ex.signals];
  const summary: string[] = [];
  const decisionFacts = ex.facts.filter(f => f.kind === 'decision');
  const launchDate = decisionFacts[0]?.date ?? Object.values(mem.entities).find(e => e.kind === 'decision')?.date;
  const launchKey = decisionFacts[0]?.key ?? Object.values(mem.entities).find(e => e.kind === 'decision')?.id ?? 'launch';
  const anchorDate = (k: string) => ex.facts.find(x => x.key === k)?.date ?? mem.entities[k]?.date;

  for (const f of ex.facts) {
    f.label = cap(f.label ?? f.key);
    const existing = mem.entities[f.key];
    if (existing) {
      if (f.date && existing.date && f.date !== existing.date) signals.push({ type: 'set_date', target: f.key, newDate: f.date, quote: f.quote });
      continue;
    }
    if (f.kind === 'requirement') continue; // handled below (needs change context)
    const ent: Entity = { id: f.key, kind: f.kind, label: f.label, owner: f.owner, date: f.date, status: 'neutral', evidence: ev(f.quote), version: 1, createdIn: meeting.id, approval: { meetingId: meeting.id, valid: true, note: `Agreed in "${meeting.title}"` } };
    if (f.kind === 'task') {
      ent.relative = f.relative ?? (f.date && launchDate && diffDays(f.date, launchDate) <= 0 && diffDays(f.date, launchDate) >= -14
        ? { anchor: launchKey, offset: diffDays(f.date, launchDate), basis: 'inferred' } : undefined);
      if (!ent.date && ent.relative && anchorDate(ent.relative.anchor)) ent.date = addDays(anchorDate(ent.relative.anchor)!, ent.relative.offset);
    }
    mem.entities[ent.id] = ent;
    audit({ actor: 'system', action: `Recorded ${f.kind}`, detail: `${ent.label}${ent.date ? ' — ' + fmt(ent.date) : ''}${ent.owner ? ' (' + ent.owner + ')' : ''}`, after: ent.date });
    summary.push(`${cap(f.kind)}: ${ent.label}${ent.owner ? ` · ${ent.owner}` : ''}${ent.date ? ` · ${fmt(ent.date)}` : ''}`);
    if (f.kind === 'decision') {
      const evId = 'event-' + f.key, docId = 'doc-plan';
      mem.entities[evId] = { id: evId, kind: 'event', label: `${ent.label} (calendar)`, date: ent.date, status: 'neutral', version: 1, createdIn: meeting.id };
      addEdge(evId, ent.id, 'scheduled');
      if (!mem.entities[docId]) mem.entities[docId] = { id: docId, kind: 'document', label: 'Project plan v1', status: 'neutral', version: 1, createdIn: meeting.id };
      addEdge(docId, ent.id, 'documents');
    }
    if (f.kind === 'task') {
      if (ent.owner && ent.owner !== 'Team') addEdge(ensurePerson(ent.owner), ent.id, 'owns');
      if (/partner/i.test(ent.label)) addEdge(ent.id, ensurePerson('Partners'), 'informs');
      if (/announcement/i.test(ent.label)) {
        const d = 'doc-announcement';
        mem.entities[d] = { id: d, kind: 'document', label: 'Launch announcement', status: 'neutral', version: 1, createdIn: meeting.id };
        addEdge(d, ent.id, 'published by');
      }
    }
  }
  // link tasks to the decision they anchor to
  for (const e of Object.values(mem.entities)) {
    if (e.kind === 'task' && e.relative && mem.entities[e.relative.anchor]) addEdge(e.id, e.relative.anchor, relLabel(e.relative), e.relative.basis === 'inferred');
  }
  // LLM dependency analysis: add edges between known items (dependent → dependency). Requirements are handled below.
  for (const d of ex.dependencies ?? []) {
    let [from, to] = [d.from, d.to];
    const A = mem.entities[from], B = mem.entities[to];
    if (!A || !B || from === to || A.kind === 'requirement' || B.kind === 'requirement') continue;
    if (A.kind === 'decision' && B.kind === 'task') [from, to] = [to, from];
    if (mem.edges.some(e => (e.source === from && e.target === to) || (e.source === to && e.target === from))) continue;
    const T = mem.entities[from];
    if (T.kind === 'task' && !T.relative && mem.entities[to].kind === 'decision' && T.date && mem.entities[to].date)
      T.relative = { anchor: to, offset: diffDays(T.date, mem.entities[to].date!), basis: d.basis === 'stated' ? 'explicit' : 'inferred' };
    addEdge(from, to, d.basis === 'stated' ? (T.relative ? relLabel(T.relative) : d.label.slice(0, 40)) : `${T.relative ? relLabel(T.relative) : 'depends on'}`, d.basis !== 'stated');
  }

  // ---------- change detection ----------
  const cs: ChangeSet = { id: uid('cs'), meetingId: meeting.id, createdAt: now(), detections: [], proposals: [] };
  const det = (d: Omit<Detection, 'id'>) => cs.detections.push({ id: uid('d'), ...d });
  const prop = (p: Omit<Proposal, 'id' | 'changeSetId' | 'decision'>) => cs.proposals.push({ id: uid('p'), changeSetId: cs.id, decision: 'pending', ...p });
  const decisions = Object.values(mem.entities).filter(e => e.kind === 'decision');
  // exact key first; otherwise word match; the "only decision" fallback is allowed for date moves but never for cancellations
  const resolveDecision = (target: string, type?: Signal['type']) => (mem.entities[target] && (mem.entities[target].kind === 'decision' || mem.entities[target].date)) ? mem.entities[target]
    : decisions.find(d => words(d.label).some(w => target.toLowerCase().includes(w))) ?? (decisions.length === 1 && type !== 'reverse' ? decisions[0] : undefined);
  const matches = (t: Entity, s: Signal) => {
    if (s.target === t.id) return true;
    if (s.owner && t.owner === s.owner) return true;
    const tw = words(t.label).map(stem);
    return (s.terms ?? []).map(stem).some(w => tw.includes(w));
  };
  const coord = signals.filter(s => s.type === 'coordinate');
  const needs = signals.filter(s => s.type === 'needs_time');
  const handled = new Set<Signal>();
  const affectedPeople = new Map<string, string[]>();
  const note = (person: string | undefined, line: string) => {
    if (!person) return; affectedPeople.set(person, [...(affectedPeople.get(person) ?? []), line]);
  };

  const kindRank = (s: Signal) => (mem.entities[s.target]?.kind === 'task' ? 0 : 1);
  for (const s of signals.filter(s => s.type === 'shift' || s.type === 'set_date' || s.type === 'reverse').sort((a, b) => kindRank(a) - kindRank(b))) {
    let D = resolveDecision(s.target, s.type);
    // evidence guard: a cancellation must name the item it cancels (stops an LLM from mapping "drop the radio ad" onto an unrelated task)
    if (D && s.type === 'reverse' && !words(D.label).map(stem).some(w => words(s.quote).map(stem).includes(w))) D = undefined;
    if (!D) { det({ type: 'conflict', entityId: '', title: `Unmatched change: "${s.target}"`, certainty: 'proposed', evidence: ev(s.quote), reasoning: 'Change language detected but no stored decision matched. Not applied.' }); continue; }
    handled.add(s);
    if (s.type === 'reverse') {
      D.status = 'conflict';
      det({ type: 'reversed_decision', entityId: D.id, title: `${D.label} reversed`, certainty: 'confirmed', evidence: ev(s.quote), reasoning: 'Explicit cancellation language.' });
      prop({ entityId: D.id, kind: 'status_update', title: `Mark "${D.label}" as cancelled`, before: 'active', after: 'cancelled', certainty: 'confirmed', reasoning: 'Stated in meeting.', evidence: ev(s.quote), external: false });
      continue;
    }
    if (!D.date) continue;
    if (cs.proposals.some(p => p.entityId === D.id && p.kind === 'update_date')) continue;
    const before = D.date;
    const after = s.type === 'shift' ? addDays(before, s.shiftDays ?? 0) : s.newDate!;
    D.status = 'conflict';
    det({ type: 'deadline_changed', entityId: D.id, title: `${D.label}: ${fmt(before)} → ${fmt(after)}`, before, after, certainty: 'confirmed', evidence: ev(s.quote),
      reasoning: s.type === 'shift' ? `Explicit postponement of ${s.shiftDays} days applied to stored date ${fmt(before)}.` : 'Explicit new date stated.' });
    prop({ entityId: D.id, kind: 'update_date', title: `Move ${D.label}`, before, after, certainty: 'confirmed', reasoning: 'Directly stated in the meeting.', evidence: ev(s.quote), external: false });
    if (D.approval?.valid) {
      D.approval = { ...D.approval, valid: false };
      const deps = dependents(mem, D.id).filter(t => t.approval?.valid);
      deps.forEach(t => { t.approval = { ...t.approval!, valid: false }; });
      det({ type: 'outdated_approval', entityId: D.id, title: `Approval of ${fmt(before)} plan is outdated`, before: `Approved: ${D.label} on ${fmt(before)} + ${deps.length} commitments`, after: 'Needs re-approval', certainty: 'confirmed', evidence: D.evidence, reasoning: 'The approved plan referenced a date that has now changed, so its approval no longer applies.' });
    }
    if (D.kind === 'task') note(D.owner === 'Team' ? undefined : D.owner, `${D.label}: ${fmt(before)} → ${fmt(after)} (confirmed in meeting)`);
    const evtId = 'event-' + D.id;
    if (mem.entities[evtId]) {
      mem.entities[evtId].status = 'review';
      prop({ entityId: evtId, kind: 'calendar_update', title: `Update "${D.label}" calendar event`, before, after, certainty: 'confirmed', reasoning: 'Follows the confirmed launch date. Ripple generates an .ics file; it does not edit any external calendar.', evidence: ev(s.quote), external: true });
    }
    if (mem.entities['doc-plan'] && !cs.proposals.some(p => p.entityId === 'doc-plan')) {
      mem.entities['doc-plan'].status = 'review';
      prop({ entityId: 'doc-plan', kind: 'regenerate_document', title: 'Generate revised project plan', before: mem.entities['doc-plan'].label, after: 'Project plan v' + (mem.entities['doc-plan'].version + 1), certainty: 'confirmed', reasoning: 'Plan references the old launch date.', external: false });
    }
    for (const T of dependents(mem, D.id)) {
      if (cs.proposals.some(p => p.entityId === T.id && p.kind === 'update_date')) continue;
      const lead = T.relative?.offset ?? (T.date ? diffDays(T.date, before) : 0);
      const suggested = addDays(after, lead);
      const n = needs.find(x => matches(T, x)); const c = coord.find(x => matches(T, x));
      const leadTxt = lead === 0 ? 'same day as launch' : `${Math.abs(lead)}-day lead time`;
      if (n) handled.add(n); if (c) handled.add(c);
      if (T.relative?.basis === 'explicit') {
        T.status = 'review';
        prop({ entityId: T.id, kind: 'update_date', title: `Reschedule: ${T.label}`, before: T.date, after: suggested, certainty: 'rule', evidence: c ? ev(c.quote) : T.evidence,
          reasoning: `Scheduling rule defined in an earlier meeting ("${relLabel(T.relative)}") re-applied to the new launch date.`, external: false });
      } else if (n) {
        T.status = 'review';
        det({ type: 'deadline_at_risk', entityId: T.id, title: `${T.label} (${T.owner}) needs more time`, before: T.date, certainty: 'confirmed', evidence: ev(n.quote), reasoning: 'Owner explicitly needs more time. No new date was stated.' });
        prop({ entityId: T.id, kind: 'update_date', title: `Reschedule: ${T.label}`, before: T.date, after: suggested, certainty: 'proposed', evidence: ev(n.quote),
          reasoning: `No new date was given. Suggestion keeps the original ${leadTxt} before the new launch. ${T.owner} should confirm.`, external: false });
      } else if (c) {
        T.status = 'review';
        prop({ entityId: T.id, kind: 'update_date', title: `Reschedule: ${T.label}`, before: T.date, after: suggested, certainty: 'proposed', evidence: ev(c.quote),
          reasoning: `Meeting requires coordination with the new launch date but gave no exact date. Suggestion keeps the original ${leadTxt}.`, external: false });
      } else {
        T.status = 'conflict';
        det({ type: 'conflict', entityId: T.id, title: `${T.label} still set for ${fmt(T.date)}`, before: T.date, after: `Launch now ${fmt(after)}`, certainty: 'proposed', evidence: T.evidence,
          reasoning: `Not discussed in this meeting. Its date matched the old launch (${leadTxt}, inferred), so it is now inconsistent. Not auto-shifted.` });
        prop({ entityId: T.id, kind: 'update_date', title: `Reschedule: ${T.label}`, before: T.date, after: suggested, certainty: 'proposed', evidence: T.evidence,
          reasoning: `Inferred dependency only. Confirm with ${T.owner ?? 'owner'} before approving.`, external: false });
      }
      note(T.owner === 'Team' ? undefined : T.owner, `${T.label}: ${fmt(T.date)} → ${fmt(suggested)} (${T.relative?.basis === 'explicit' ? 'per agreed rule' : 'proposed, please confirm'})`);
      if (/partner/i.test(T.label)) note('Partners', `Partner notification moves to ${fmt(suggested)}; launch now ${fmt(after)}`);
      mem.edges.filter(e => e.target === T.id && mem.entities[e.source]?.kind === 'document').forEach(e => { mem.entities[e.source].status = 'review'; });
      mem.edges.filter(e => e.source === T.id && mem.entities[e.target]?.kind === 'person').forEach(e => { mem.entities[e.target].status = 'review'; });
    }
    summary.push(`Change: ${D.label} ${fmt(before)} → ${fmt(after)}`);
  }
  // signals that didn't attach to a decision-dependency
  for (const n of needs.filter(x => !handled.has(x))) {
    const T = Object.values(mem.entities).find(t => t.kind === 'task' && matches(t, n));
    if (T) { T.status = 'review'; det({ type: 'deadline_at_risk', entityId: T.id, title: `${T.label} needs more time`, before: T.date, certainty: 'confirmed', evidence: ev(n.quote), reasoning: 'Owner needs more time; no new date given. No change proposed without a date or rule.' }); }
  }
  // requirements
  for (const f of ex.facts.filter(f => f.kind === 'requirement' && !prev.entities[f.key])) {
    mem.entities[f.key] = { id: f.key, kind: 'requirement', label: f.label, status: 'review', evidence: ev(f.quote), version: 1, createdIn: meeting.id };
    det({ type: 'requirement_changed', entityId: f.key, title: f.label, certainty: 'confirmed', evidence: ev(f.quote), reasoning: 'New requirement stated in meeting.' });
    const linked = needs.map(n => Object.values(mem.entities).find(t => t.kind === 'task' && matches(t, n))).filter(Boolean) as Entity[];
    for (const t of linked) {
      addEdge(f.key, t.id, 'likely cause (suggested)', true);
      det({ type: 'new_dependency', entityId: t.id, title: `${t.label} ← ${f.label}`, certainty: 'proposed', evidence: ev(f.quote), reasoning: 'Both raised in the same meeting; the transcript does not state the link explicitly.' });
    }
    decisions.filter(d => d.status === 'conflict').forEach(d => addEdge(f.key, d.id, 'raised alongside change', true));
  }
  // communications
  for (const [person, lines] of affectedPeople) {
    const pid = 'person-' + slug(person);
    if (mem.entities[pid]) mem.entities[pid].status = 'review';
    const D = decisions.find(d => d.status === 'conflict');
    const newLaunch = cs.proposals.find(p => p.entityId === D?.id)?.after;
    const draft = `Hi ${person},\n\nFollowing "${meeting.title}", the ${D?.label.toLowerCase() ?? 'launch'} has moved${newLaunch ? ` to ${fmt(newLaunch)}` : ''}. Here is what changes for you:\n\n${lines.map(l => '• ' + l).join('\n')}\n\nItems marked "proposed" are not final. Please confirm or suggest a different date.\n\nThanks`;
    prop({ entityId: pid, kind: 'draft_communication', title: `Notify ${person}`, recipient: person, certainty: 'proposed', reasoning: 'Affected stakeholder. Ripple saves the draft locally; sending requires a connected channel and explicit approval.', draft, external: true });
  }
  // supersede older pending/approved-but-unexecuted proposals for the same entity+kind
  for (const old of mem.changeSets.flatMap(c => c.proposals)) {
    if ((old.decision === 'pending' || old.decision === 'approved') && !old.execution && cs.proposals.some(p => p.entityId === old.entityId && p.kind === old.kind)) {
      old.decision = 'superseded';
      audit({ actor: 'system', action: 'Approval invalidated', detail: `"${old.title}" superseded by newer meeting` });
    }
  }

  for (const c of ex.comparisons ?? []) if (c.change !== 'unchanged' && mem.entities[c.key]) summary.push(`Compared: ${mem.entities[c.key].label} — ${c.change.replace(/_/g, ' ')}${c.before || c.after ? ` (${fmt(c.before)} → ${fmt(c.after)})` : ''}`);
  meeting.summary = summary;
  mem.meetings.push(meeting);
  audit({ actor: 'system', action: 'Processed meeting', detail: `${meeting.title} · ${ex.engine} · ${ex.facts.length} facts, ${ex.signals.length} change signals, ${(ex.dependencies ?? []).length} dependencies, ${cs.detections.length} detections` });
  if (cs.detections.length || cs.proposals.length) { mem.changeSets.push(cs); return { mem, cs }; }
  return { mem, cs: null };
}

// ---------- approvals ----------
export function setDecision(prev: Memory, pid: string, decision: 'approved' | 'rejected' | 'pending'): Memory {
  const mem = structuredClone(prev);
  const p = mem.changeSets.flatMap(c => c.proposals).find(p => p.id === pid);
  if (!p || p.execution || p.decision === 'superseded') return prev;
  p.decision = decision; p.approvedValue = decision === 'approved' ? (p.after ?? p.draft ?? '') : undefined;
  mem.audit.unshift({ id: uid('a'), at: now(), actor: 'user', action: decision === 'approved' ? 'Approved' : decision === 'rejected' ? 'Rejected' : 'Reset', detail: p.title, before: p.before, after: p.after });
  return mem;
}
export function editProposal(prev: Memory, pid: string, value: string): Memory {
  const mem = structuredClone(prev);
  const p = mem.changeSets.flatMap(c => c.proposals).find(p => p.id === pid);
  if (!p || p.execution) return prev;
  const old = p.after ?? p.draft;
  if (p.kind === 'draft_communication') p.draft = value; else p.after = value;
  p.certainty = 'proposed';
  mem.audit.unshift({ id: uid('a'), at: now(), actor: 'user', action: 'Edited proposal', detail: p.title, before: old, after: value });
  if (p.decision === 'approved') {
    p.decision = 'pending'; p.approvedValue = undefined;
    mem.audit.unshift({ id: uid('a'), at: now(), actor: 'system', action: 'Approval invalidated', detail: `"${p.title}" changed materially after approval — re-approval required` });
  }
  return mem;
}

// ---------- documents ----------
export function planMarkdown(mem: Memory, version: number) {
  const ents = Object.values(mem.entities);
  const decs = ents.filter(e => e.kind === 'decision'); const tasks = ents.filter(e => e.kind === 'task').sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  return `# ${mem.project} — Project Plan v${version}\n\nGenerated by Ripple on ${new Date().toLocaleString()}\n\n## Decisions\n${decs.map(d => `- **${d.label}** — ${fmt(d.date)}`).join('\n')}\n\n## Schedule\n| Date | Task | Owner | Dependency |\n|---|---|---|---|\n${tasks.map(t => `| ${fmt(t.date)} | ${t.label} | ${t.owner ?? '—'} | ${relLabel(t.relative)} |`).join('\n')}\n\n## Open requirements\n${ents.filter(e => e.kind === 'requirement').map(r => `- ${r.label}`).join('\n') || '- none'}\n`;
}
export function icsFor(label: string, date: string) {
  const d = date.replace(/-/g, ''); const end = addDays(date, 1).replace(/-/g, '');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ripple//EN', 'BEGIN:VEVENT', `UID:${slug(label)}-${d}@ripple.local`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`, `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${end}`, `SUMMARY:${label}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

const certLabel: Record<Certainty, string> = { confirmed: 'Confirmed (stated)', rule: 'Rule-derived', proposed: 'Proposed (needs confirmation)' };
export function reportMarkdown(mem: Memory, cs: ChangeSet) {
  const meeting = mem.meetings.find(m => m.id === cs.meetingId);
  const name = (id: string) => mem.entities[id]?.label ?? id;
  const dec = cs.detections.find(d => d.type === 'deadline_changed' || d.type === 'reversed_decision');
  return `# Ripple — Change Impact Report

**Project:** ${mem.project}
**Triggering meeting:** ${meeting?.title ?? '—'} (analysis engine: ${meeting?.engine ?? '—'})
**Generated:** ${new Date().toLocaleString()}

## Headline change
${dec ? `**${dec.title}**\n\n- Original: ${fmt(dec.before)}\n- New: ${fmt(dec.after)}\n- Evidence: > ${dec.evidence?.quote ?? ''}` : 'No decision-level change.'}

## Detections (${cs.detections.length})
${cs.detections.map(d => `- **[${d.type.replace(/_/g, ' ')}]** ${d.title} — _${certLabel[d.certainty]}_\n  - Reasoning: ${d.reasoning}${d.evidence ? `\n  - Evidence: "${d.evidence.quote}"` : ''}`).join('\n')}

## Proposed changes (${cs.proposals.length})
| Item | Before | After | Basis | Decision | Execution |
|---|---|---|---|---|---|
${cs.proposals.map(p => `| ${p.title} (${name(p.entityId)}) | ${p.kind === 'draft_communication' ? '—' : fmt(p.before) === '—' ? (p.before ?? '—') : fmt(p.before)} | ${p.kind === 'draft_communication' ? 'Draft message' : /^\d{4}-/.test(p.after ?? '') ? fmt(p.after) : (p.after ?? '—')} | ${certLabel[p.certainty]} | ${p.decision} | ${p.execution ? (p.execution.ok ? '✅ ' : '❌ ') + p.execution.message : 'not executed'} |`).join('\n')}

## Reasoning per change
${cs.proposals.map(p => `- **${p.title}:** ${p.reasoning}`).join('\n')}

## Stakeholder communications (drafts — not sent)
${cs.proposals.filter(p => p.kind === 'draft_communication').map(p => `### To: ${p.recipient}\n\n\`\`\`\n${p.draft}\n\`\`\``).join('\n\n')}

## Revised plan
${planMarkdown(mem, (mem.entities['doc-plan']?.version ?? 1)).split('\n').slice(3).join('\n')}

## Audit trail (latest 25)
${mem.audit.slice(0, 25).map(a => `- ${new Date(a.at).toLocaleString()} · ${a.actor} · **${a.action}** — ${a.detail}${a.before || a.after ? ` (${a.before ?? ''} → ${a.after ?? ''})` : ''}${a.result ? ` · ${a.result}` : ''}`).join('\n')}
`;
}

export const DEMO = [
  { title: 'Meeting 1 — Original Launch Plan', text: 'We are launching our website on December 4. Sarah will finish the landing page by December 2. John will launch the marketing campaign on December 3. Alex will handle deployment on December 4. We will notify our partners one day before launch and publish our launch announcement on launch day.' },
  { title: 'Meeting 2 — Change of Plans', text: 'The client has requested major design changes. We are postponing the website launch by two weeks. Sarah needs additional time to finish the landing page. Marketing and partner communications must be coordinated with the new launch date.' },
];
