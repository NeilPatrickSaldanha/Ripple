import { useMemo } from 'react';
import { ReactFlow, Background, Controls, Handle, Position, MarkerType, type Node, type Edge as FEdge, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Calendar, CheckSquare, FileText, GitCommitHorizontal, User, AlertTriangle } from 'lucide-react';
import { fmt, type Entity, type Memory, type Status } from './engine';

export const STATUS: Record<Status, { ring: string; dot: string; text: string; label: string; pulse: string }> = {
  neutral: { ring: 'border-ink-600', dot: 'bg-ink-400', text: 'text-ink-300', label: 'Unaffected', pulse: 'transparent' },
  review: { ring: 'border-amber-400/70', dot: 'bg-amber-400', text: 'text-amber-300', label: 'Requires review', pulse: '#f59e0b66' },
  conflict: { ring: 'border-rose-500/80', dot: 'bg-rose-500', text: 'text-rose-300', label: 'Conflict / invalidated', pulse: '#f43f5e77' },
  updated: { ring: 'border-emerald-400/70', dot: 'bg-emerald-400', text: 'text-emerald-300', label: 'Updated', pulse: 'transparent' },
};
const ICON = { decision: GitCommitHorizontal, task: CheckSquare, person: User, document: FileText, event: Calendar, requirement: AlertTriangle };
const COL: Record<Entity['kind'], number> = { person: 0, requirement: 320, task: 320, decision: 700, event: 1040, document: 1040 };
const ROW = 128;

function RippleNode({ data }: NodeProps) {
  const e = data.entity as Entity; const s = STATUS[e.status]; const Icon = ICON[e.kind];
  const big = e.kind === 'decision';
  const dist = data.dist as number | undefined; const next = data.next as string | undefined; const wave = data.wave as string;
  const hot = e.status === 'conflict' || e.status === 'review';
  return (
    <div key={wave} className={`relative rounded-xl border ${s.ring} bg-ink-850/95 backdrop-blur px-3 py-2.5 ${big ? 'w-[240px]' : 'w-[220px]'} transition-all duration-500 ${hot ? 'pulse ripple-hit' : ''} ${dist === 0 && hot ? 'ripple-origin' : ''}`}
      style={{ ['--pulse' as string]: s.pulse, ['--d' as string]: `${(dist ?? 0) * 0.32}s`, boxShadow: big ? '0 0 40px -10px #6366f188' : undefined }}>
      <Handle type="target" position={Position.Left} className="!bg-ink-600 !border-0 !w-1.5 !h-1.5" />
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-ink-400">
        <Icon size={12} className={big ? 'text-indigo-400' : ''} /> {e.kind}
        <span className={`ml-auto h-1.5 w-1.5 rounded-full ${s.dot}`} />
      </div>
      <div className={`mt-1 ${big ? 'text-[14px] font-semibold' : 'text-[12.5px] font-medium'} text-ink-100 leading-snug line-clamp-2`} title={e.label}>{e.label}</div>
      {(e.date || e.owner) && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px]">
          {e.date && <span className={`rounded-md bg-ink-700 px-1.5 py-0.5 ${next ? 'text-ink-400 line-through' : s.text}`}>{fmt(e.date)}</span>}
          {next && <span className={`rounded-md bg-ink-700 px-1.5 py-0.5 font-medium ${s.text}`}>→ {fmt(next)}</span>}
          {e.owner && e.kind !== 'person' && <span className="text-ink-400">{e.owner}</span>}
        </div>
      )}
      <Handle type="source" position={Position.Right} className="!bg-ink-600 !border-0 !w-1.5 !h-1.5" />
    </div>
  );
}
const nodeTypes = { ripple: RippleNode };

export default function Graph({ mem, onSelect }: { mem: Memory; onSelect?: (id: string) => void }) {
  const { nodes, edges } = useMemo(() => {
    const ents = Object.values(mem.entities);
    const counters: Record<number, number> = {};
    const order: Entity['kind'][] = ['requirement', 'decision', 'task', 'person', 'event', 'document'];
    const sorted = [...ents].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.date ?? '').localeCompare(b.date ?? ''));
    const colSize: Record<number, number> = {};
    sorted.forEach(e => { colSize[COL[e.kind]] = (colSize[COL[e.kind]] ?? 0) + 1; });
    // ripple wave: BFS distance from the changed item(s) in the latest change set
    const latest = mem.changeSets[mem.changeSets.length - 1];
    const origins = latest?.detections.filter(d => d.type === 'deadline_changed' || d.type === 'reversed_decision').map(d => d.entityId).filter(id => mem.entities[id]) ?? [];
    const dist = new Map<string, number>(origins.map(o => [o, 0]));
    const q = [...origins];
    while (q.length) {
      const cur = q.shift()!;
      for (const ed of mem.edges) {
        const nb = ed.source === cur ? ed.target : ed.target === cur ? ed.source : null;
        if (nb && !dist.has(nb)) { dist.set(nb, dist.get(cur)! + 1); q.push(nb); }
      }
    }
    const pendingDate = new Map<string, string>();
    latest?.proposals.forEach(p => { if ((p.kind === 'update_date' || p.kind === 'calendar_update') && p.after && !p.execution && p.decision !== 'rejected' && p.decision !== 'superseded') pendingDate.set(p.entityId, p.after); });
    const wave = latest?.id ?? 'none';
    const nodes: Node[] = sorted.map(e => {
      const x = COL[e.kind]; const i = counters[x] = (counters[x] ?? -1) + 1;
      const y = (i - (colSize[x] - 1) / 2) * ROW;
      return { id: e.id, type: 'ripple', position: { x, y }, data: { entity: e, dist: dist.get(e.id), next: pendingDate.get(e.id), wave } };
    });
    const edges: FEdge[] = mem.edges.filter(e => mem.entities[e.source] && mem.entities[e.target]).map(e => {
      const hot = [mem.entities[e.source].status, mem.entities[e.target].status].find(s => s === 'conflict' || s === 'review');
      const color = hot === 'conflict' ? '#f43f5e' : hot === 'review' ? '#f59e0b' : mem.entities[e.source].status === 'updated' ? '#34d399' : '#3f414d';
      return { id: e.id, source: e.source, target: e.target, type: 'smoothstep', pathOptions: { borderRadius: 14 }, label: hot || e.suggested ? e.label : undefined, animated: !!hot,
        labelBgPadding: [5, 2] as [number, number], labelBgBorderRadius: 4, zIndex: hot ? 2 : 1,
        style: { stroke: color, strokeWidth: hot ? 1.8 : 1.1, strokeDasharray: e.suggested ? '5 4' : undefined, opacity: hot || mem.entities[e.source].status === 'updated' ? 1 : 0.7 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 } };
    });
    return { nodes, edges };
  }, [mem]);

  if (!nodes.length) return (
    <div className="h-full grid place-items-center text-center text-ink-400 text-sm">
      <div><div className="mx-auto mb-3 h-10 w-10 rounded-full border border-indigo-500/40 grid place-items-center"><div className="h-2 w-2 rounded-full bg-indigo-400 pulse" style={{ ['--pulse' as string]: '#6366f188' }} /></div>
        No decisions yet. Process a meeting to build the impact graph.</div>
    </div>
  );
  return (
    <ReactFlow key={nodes.length} nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.12 }}
      nodesConnectable={false} proOptions={{ hideAttribution: true }} onNodeClick={(_, n) => onSelect?.(n.id)} minZoom={0.3}>
      <Background color="#24252d" gap={22} size={1} />
      <Controls showInteractive={false} position="bottom-right" />
    </ReactFlow>
  );
}
