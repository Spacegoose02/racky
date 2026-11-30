import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { GraphData } from "../api";

type N = { id: string; title: string; notebookId?: string; wanted?: boolean; tags?: string[]; x: number; y: number; vx: number; vy: number; deg: number; fixed?: boolean };

/** A well-spread hue for a notebook id or tag (ids that start alike still get different colours). */
export function hueOf(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) % 360;
}

/**
 * Force-directed graph of pages and links, drawn on a canvas.
 * Drag the background to pan, scroll to zoom, drag a dot to move it, click to open the page.
 * With `center`, shows only pages within `depth` links of it (the local graph).
 */
export function GraphView({ data, center, depth = 1, height = 600, highlight, showWanted = true, hideOrphans = false, colorBy = "notebook" }: {
  data: GraphData; center?: string; depth?: number; height?: number | string; highlight?: string; showWanted?: boolean; hideOrphans?: boolean; colorBy?: "notebook" | "tag";
}) {
  const nav = useNavigate();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<N | null>(null);
  const live = useRef({ highlight, colorBy });
  live.current = { highlight, colorBy };

  // Which nodes and edges to show.
  const { nodes, edges } = useMemo(() => {
    let edges = data.edges.filter((e) => showWanted || !e.to.startsWith("wanted:"));
    let ids = new Set(data.nodes.filter((n) => showWanted || !n.wanted).map((n) => n.id));
    if (center) {
      const keep = new Set([center]);
      let frontier = [center];
      for (let d = 0; d < depth; d++) {
        const next: string[] = [];
        for (const e of edges) {
          if (frontier.includes(e.from) && !keep.has(e.to)) { keep.add(e.to); next.push(e.to); }
          if (frontier.includes(e.to) && !keep.has(e.from)) { keep.add(e.from); next.push(e.from); }
        }
        frontier = next;
      }
      ids = new Set([...ids].filter((id) => keep.has(id)));
    }
    edges = edges.filter((e) => ids.has(e.from) && ids.has(e.to));
    const deg = new Map<string, number>();
    for (const e of edges) { deg.set(e.from, (deg.get(e.from) ?? 0) + 1); deg.set(e.to, (deg.get(e.to) ?? 0) + 1); }
    const list = data.nodes.filter((n) => ids.has(n.id) && (!hideOrphans || deg.get(n.id) || n.id === center));
    const r = Math.sqrt(list.length) * 40 + 40;
    const nodes: N[] = list.map((n, i) => {
      const a = i * 2.399963; // golden angle spiral: an even start
      const d = r * Math.sqrt((i + 0.5) / list.length);
      return { ...n, x: Math.cos(a) * d, y: Math.sin(a) * d, vx: 0, vy: 0, deg: deg.get(n.id) ?? 0 };
    });
    return { nodes, edges };
  }, [data, center, depth, showWanted, hideOrphans]);

  const state = useRef({ scale: 1, ox: 0, oy: 0, alpha: 1, drag: null as null | { node?: N; sx: number; sy: number; ox: number; oy: number; moved: boolean } });

  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext("2d")!;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links = edges.map((e) => [byId.get(e.from)!, byId.get(e.to)!] as const).filter(([a, b]) => a && b);
    const neighbors = new Map<string, Set<string>>();
    for (const [a, b] of links) {
      (neighbors.get(a.id) ?? neighbors.set(a.id, new Set()).get(a.id)!).add(b.id);
      (neighbors.get(b.id) ?? neighbors.set(b.id, new Set()).get(b.id)!).add(a.id);
    }
    const st = state.current;
    st.alpha = 1;
    let hovered: N | null = null;
    let raf = 0;
    let fitted = false;

    const css = getComputedStyle(document.documentElement);
    const colors = {
      text: css.getPropertyValue("--text").trim() || "#ddd",
      muted: css.getPropertyValue("--muted").trim() || "#888",
      accent: css.getPropertyValue("--accent").trim() || "#4c9",
      line: css.getPropertyValue("--border").trim() || "#444",
    };
    const nodeColor = (n: N) => {
      if (n.wanted) return colors.muted;
      if (n.id === center) return colors.accent;
      const k = live.current.colorBy === "tag" ? n.tags?.[0]?.split("/")[0] : n.notebookId;
      return k ? `hsl(${hueOf(k)} 62% 56%)` : colors.muted;
    };
    const radius = (n: N) => (n.wanted ? 3 : 4 + Math.min(10, Math.sqrt(n.deg) * 2.2)) + (n.id === center ? 3 : 0);

    const size = () => {
      const dpr = devicePixelRatio || 1;
      const { width, height: h } = cv.getBoundingClientRect();
      cv.width = Math.max(1, width * dpr);
      cv.height = Math.max(1, h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { width, h };
    };
    let view = size();

    const tick = () => {
      const a = st.alpha;
      // Repulsion between nearby nodes, using a grid so big graphs stay fast.
      const cell = 90;
      const grid = new Map<string, N[]>();
      for (const n of nodes) {
        const k = `${Math.floor(n.x / cell)},${Math.floor(n.y / cell)}`;
        (grid.get(k) ?? grid.set(k, []).get(k)!).push(n);
      }
      for (const n of nodes) {
        const gx = Math.floor(n.x / cell), gy = Math.floor(n.y / cell);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          for (const m of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
            if (m === n) continue;
            let x = n.x - m.x, y = n.y - m.y;
            let d2 = x * x + y * y;
            if (d2 === 0) { x = Math.random() - 0.5; y = Math.random() - 0.5; d2 = 0.01; }
            if (d2 > cell * cell) continue;
            const f = (900 / d2) * a;
            n.vx += x * f * 0.05; n.vy += y * f * 0.05;
          }
        }
      }
      for (const [s, t] of links) {
        const x = t.x - s.x, y = t.y - s.y;
        const d = Math.sqrt(x * x + y * y) || 1;
        const f = ((d - 60) / d) * 0.08 * a;
        s.vx += x * f; s.vy += y * f; t.vx -= x * f; t.vy -= y * f;
      }
      for (const n of nodes) {
        n.vx -= n.x * 0.004 * a; n.vy -= n.y * 0.004 * a; // gently toward the middle
        if (n.fixed) { n.vx = n.vy = 0; continue; }
        n.vx *= 0.82; n.vy *= 0.82;
        n.x += n.vx; n.y += n.vy;
      }
      st.alpha = Math.max(0, a * 0.985);
    };

    const fit = () => {
      if (!nodes.length) return;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const n of nodes) { x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y); }
      const s = Math.min(2, Math.min(view.width / (x1 - x0 + 80), view.h / (y1 - y0 + 80)));
      st.scale = s;
      st.ox = view.width / 2 - ((x0 + x1) / 2) * s;
      st.oy = view.h / 2 - ((y0 + y1) / 2) * s;
    };

    const draw = () => {
      ctx.clearRect(0, 0, view.width, view.h);
      ctx.save();
      ctx.translate(st.ox, st.oy);
      ctx.scale(st.scale, st.scale);
      const near = hovered ? neighbors.get(hovered.id) ?? new Set<string>() : null;
      const q = live.current.highlight?.trim().toLowerCase();
      ctx.lineWidth = 1 / st.scale;
      for (const [s, t] of links) {
        const on = hovered && (s === hovered || t === hovered);
        ctx.strokeStyle = on ? colors.accent : colors.line;
        ctx.globalAlpha = hovered && !on ? 0.25 : 0.8;
        ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(t.x, t.y); ctx.stroke();
      }
      for (const n of nodes) {
        const dim = (near && n !== hovered && !near.has(n.id)) || (q && !n.title.toLowerCase().includes(q));
        ctx.globalAlpha = dim ? 0.2 : 1;
        ctx.fillStyle = nodeColor(n);
        ctx.beginPath(); ctx.arc(n.x, n.y, radius(n), 0, Math.PI * 2); ctx.fill();
        if (n.wanted) { ctx.strokeStyle = colors.muted; ctx.setLineDash([2 / st.scale, 2 / st.scale]); ctx.stroke(); ctx.setLineDash([]); }
      }
      // Labels: hovered and its neighbours, big pages, or everything when zoomed in.
      ctx.font = `${12 / st.scale}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      for (const n of nodes) {
        const show = n === hovered || near?.has(n.id) || st.scale > 1.3 || n.deg >= 4 || n.id === center || nodes.length < 25 || (q && n.title.toLowerCase().includes(q));
        if (!show) continue;
        const dim = near && n !== hovered && !near.has(n.id);
        ctx.globalAlpha = dim ? 0.2 : n.wanted ? 0.7 : 0.95;
        ctx.fillStyle = colors.text;
        ctx.fillText(n.title.length > 40 ? n.title.slice(0, 38) + "…" : n.title, n.x, n.y + radius(n) + 13 / st.scale);
      }
      ctx.restore();
    };

    const loop = () => {
      if (st.alpha > 0.004) tick();
      if (!fitted && st.alpha < 0.35) { fit(); fitted = true; }
      draw();
      raf = requestAnimationFrame(loop);
    };
    // Settle a bit before the first frame so it doesn't fly in.
    for (let i = 0; i < 120 && st.alpha > 0.004; i++) tick();
    fit();
    raf = requestAnimationFrame(loop);

    const toWorld = (ev: { clientX: number; clientY: number }) => {
      const r = cv.getBoundingClientRect();
      return { x: (ev.clientX - r.left - st.ox) / st.scale, y: (ev.clientY - r.top - st.oy) / st.scale };
    };
    const hit = (ev: { clientX: number; clientY: number }) => {
      const p = toWorld(ev);
      let best: N | null = null, bd = Infinity;
      for (const n of nodes) {
        const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
        const r = radius(n) + 4 / st.scale;
        if (d < r * r && d < bd) { best = n; bd = d; }
      }
      return best;
    };
    const onDown = (ev: PointerEvent) => {
      cv.setPointerCapture(ev.pointerId);
      const node = hit(ev) ?? undefined;
      st.drag = { node, sx: ev.clientX, sy: ev.clientY, ox: st.ox, oy: st.oy, moved: false };
      if (node) node.fixed = true;
    };
    const onMove = (ev: PointerEvent) => {
      const d = st.drag;
      if (d) {
        if (Math.abs(ev.clientX - d.sx) + Math.abs(ev.clientY - d.sy) > 4) d.moved = true;
        if (d.node) { const p = toWorld(ev); d.node.x = p.x; d.node.y = p.y; st.alpha = Math.max(st.alpha, 0.3); }
        else { st.ox = d.ox + ev.clientX - d.sx; st.oy = d.oy + ev.clientY - d.sy; }
        return;
      }
      const h = hit(ev);
      if (h !== hovered) { hovered = h; setHover(h); cv.style.cursor = h ? "pointer" : "grab"; }
    };
    const onUp = (ev: PointerEvent) => {
      const d = st.drag;
      st.drag = null;
      if (d?.node) d.node.fixed = false;
      if (d && !d.moved && d.node) {
        const n = d.node;
        nav(n.wanted ? `/go?t=${encodeURIComponent(n.title)}` : `/n/${n.id}`);
      }
      void ev;
    };
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const r = cv.getBoundingClientRect();
      const mx = ev.clientX - r.left, my = ev.clientY - r.top;
      const k = Math.exp(-ev.deltaY * 0.0015);
      const s = Math.min(6, Math.max(0.1, st.scale * k));
      st.ox = mx - ((mx - st.ox) * s) / st.scale;
      st.oy = my - ((my - st.oy) * s) / st.scale;
      st.scale = s;
    };
    const onLeave = () => { hovered = null; setHover(null); };
    const ro = new ResizeObserver(() => { view = size(); });
    ro.observe(cv);
    cv.addEventListener("pointerdown", onDown);
    cv.addEventListener("pointermove", onMove);
    cv.addEventListener("pointerup", onUp);
    cv.addEventListener("pointerleave", onLeave);
    cv.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      cv.removeEventListener("pointerdown", onDown);
      cv.removeEventListener("pointermove", onMove);
      cv.removeEventListener("pointerup", onUp);
      cv.removeEventListener("pointerleave", onLeave);
      cv.removeEventListener("wheel", onWheel);
    };
  }, [nodes, edges, nav, center]);

  return (
    <div className="graph-wrap" style={{ height }}>
      <canvas ref={canvas} className="graph-canvas" aria-label="Graph of linked pages" />
      {hover && (
        <div className="graph-tip">
          <b>{hover.title}</b>
          <span className="muted small">{hover.wanted ? "Not written yet · click to create" : `${hover.deg} link${hover.deg === 1 ? "" : "s"}`}</span>
        </div>
      )}
      {!nodes.length && <p className="graph-empty muted">No linked pages yet. Link pages with [[Page title]].</p>}
    </div>
  );
}
