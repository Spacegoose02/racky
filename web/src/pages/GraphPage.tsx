import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type GraphData } from "../api";
import { useStore } from "../store";
import { GraphView, hueOf } from "../components/GraphView";


/** The whole knowledge base as a graph: pages are dots, [[links]] are lines. */
export function GraphPage() {
  const { notebooks, toast } = useStore();
  const [params, setParams] = useSearchParams();
  const nb = params.get("notebook") ?? "";
  const [data, setData] = useState<GraphData | null>(null);
  const [q, setQ] = useState("");
  const [wanted, setWanted] = useState(true);
  const [orphans, setOrphans] = useState(false);
  const [colorBy, setColorBy] = useState<"notebook" | "tag">("notebook");

  useEffect(() => {
    setData(null);
    api.graph(nb || undefined).then(setData).catch((e) => { toast((e as Error).message); setData({ nodes: [], edges: [] }); });
  }, [nb, toast]);

  const legend = useMemo(() => {
    const ids = new Set(data?.nodes.map((n) => n.notebookId).filter(Boolean));
    return notebooks.filter((b) => ids.has(b.id));
  }, [data, notebooks]);
  const pages = data?.nodes.filter((n) => !n.wanted).length ?? 0;

  return (
    <div className="page wide graph-page">
      <div className="page-head">
        <h1>Graph</h1>
        <span className="muted">{data ? `${pages} pages · ${data.edges.length} links` : "Loading…"}</span>
      </div>
      <div className="graph-controls row">
        <select value={nb} onChange={(e) => setParams(e.target.value ? { notebook: e.target.value } : {})}>
          <option value="">All notebooks</option>
          {notebooks.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
        </select>
        <input placeholder="Highlight pages…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={colorBy} onChange={(e) => setColorBy(e.target.value as "notebook" | "tag")}>
          <option value="notebook">Colour by notebook</option>
          <option value="tag">Colour by first tag</option>
        </select>
        <label className="check"><input type="checkbox" checked={wanted} onChange={(e) => setWanted(e.target.checked)} /> Unwritten pages</label>
        <label className="check"><input type="checkbox" checked={!orphans} onChange={(e) => setOrphans(!e.target.checked)} /> Pages without links</label>
      </div>
      {data && <GraphView data={data} height="calc(100vh - 190px)" highlight={q} showWanted={wanted} hideOrphans={orphans} colorBy={colorBy} />}
      {colorBy === "notebook" && legend.length > 1 && (
        <div className="graph-legend">
          {legend.map((b) => <span key={b.id}><i style={{ background: `hsl(${hueOf(b.id)} 62% 56%)` }} />{b.title}</span>)}
        </div>
      )}
      <p className="muted small">Drag to move around, scroll to zoom, drag a dot to pull it, click to open the page. Dashed dots are pages linked with [[…]] but not written yet.</p>
    </div>
  );
}
