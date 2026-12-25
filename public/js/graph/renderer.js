/**
 * High-performance Canvas 2D Graph & Evolution Timeline Rendering Engine.
 * Completely independent of Git CLI - consumes layout output from `layout-engine.js`.
 *
 * Features:
 * - HiDPI / Retina scaling
 * - Strict viewport culling (only renders visible rows/columns & intersecting edges)
 * - Smooth cubic bezier lane curves with casing outlines for readable crossings
 * - Distinct node glyphs (commit, merge, octopus, root, head, tag, MR group, aggregated)
 * - Vertical commit-row aligned view & Horizontal evolution timeline view
 * - Ancestor/descendant & search match highlighting (muting unrelated graph sections)
 * - Interactive Minimap renderer
 * - Vector SVG export & crisp PNG export
 */

import { hashColor, shortSha } from '../utils.js';

function readThemePalette() {
  const cs = getComputedStyle(document.documentElement);
  const g = (v, fb) => cs.getPropertyValue(v).trim() || fb;
  return {
    bg: g('--canvas-bg', '#0B1120'),
    surface: g('--surface', '#111827'),
    border: g('--border', '#253247'),
    grid: g('--canvas-grid', 'rgba(148,163,184,0.06)'),
    rowAlt: g('--canvas-row-alt', 'rgba(255,255,255,0.016)'),
    rowHover: g('--canvas-row-hover', 'rgba(99,102,241,0.09)'),
    rowSelected: g('--canvas-row-selected', 'rgba(99,102,241,0.18)'),
    text: g('--canvas-text', '#F1F5F9'),
    muted: g('--canvas-muted', '#94A3B8'),
    dim: g('--canvas-dim', '#475569'),
    accent: g('--accent', '#6366F1'),
    green: g('--green', '#22C55E'),
    cyan: g('--cyan', '#06B6D4'),
    amber: g('--amber', '#F59E0B'),
    purple: g('--purple', '#A855F7'),
    pink: g('--pink', '#EC4899'),
    red: g('--red', '#EF4444')
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawHexagon(ctx, cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 6;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function truncateText(ctx, text, maxWidth) {
  if (!text || maxWidth <= 10) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + '…' : '';
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' });
}

export class GraphRenderer {
  constructor(canvas, minimapCanvas = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;

    this.layout = null;
    this.palette = readThemePalette();
    this.orientation = 'vertical';

    // Camera state
    this.scrollX = 0;
    this.scrollY = 0;
    this.zoom = 1;

    // Viewport dimensions (CSS px)
    this.width = 800;
    this.height = 600;
    this.dpr = window.devicePixelRatio || 1;

    // Interaction state
    this.hoverIndex = -1;
    this.selectedSha = null;
    this.lineageSet = null;     // Set<sha> for ancestor/descendant highlight
    this.searchMatchSet = null; // Set<sha> for search highlight
    this.headSha = null;
    this.privacyMode = false;

    this._raf = null;
    this.resize();
  }

  refreshTheme() {
    this.palette = readThemePalette();
    this.scheduleRender();
  }

  setLayout(layout, { headSha = null, resetView = false } = {}) {
    this.layout = layout;
    this.orientation = layout?.orientation || 'vertical';
    this.headSha = headSha;
    if (resetView) {
      this.scrollX = 0;
      this.scrollY = 0;
      this.zoom = 1;
    }
    this.clampScroll();
    this.scheduleRender();
  }

  setSelection({ selectedSha = null, lineageSet = null, searchMatchSet = null } = {}) {
    this.selectedSha = selectedSha;
    this.lineageSet = lineageSet;
    this.searchMatchSet = searchMatchSet;
    this.scheduleRender();
  }

  resize() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width < 1 || rect.height < 1) return;
    this.width = Math.floor(rect.width);
    this.height = Math.floor(rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;

    if (this.minimapCanvas) {
      const mRect = this.minimapCanvas.getBoundingClientRect();
      if (mRect.width > 0 && mRect.height > 0) {
        this.minimapCanvas.width = Math.floor(mRect.width * this.dpr);
        this.minimapCanvas.height = Math.floor(mRect.height * this.dpr);
      }
    }
    this.clampScroll();
    this.scheduleRender();
  }

  getContentBounds() {
    if (!this.layout) return { w: this.width, h: this.height };
    const m = this.layout.metrics;
    if (this.orientation === 'horizontal') {
      return {
        w: Math.max(this.width, m.totalHorizontalWidth * this.zoom + 160),
        h: Math.max(this.height, m.totalHorizontalHeight * this.zoom + 120)
      };
    }
    return {
      w: Math.max(this.width, m.graphLaneWidth + 680),
      h: Math.max(this.height, m.totalVerticalHeight * this.zoom + 48)
    };
  }

  clampScroll() {
    const bounds = this.getContentBounds();
    const maxScrollX = Math.max(0, bounds.w - this.width + 60);
    const maxScrollY = Math.max(0, bounds.h - this.height + 60);
    this.scrollX = Math.max(0, Math.min(this.scrollX, maxScrollX));
    this.scrollY = Math.max(0, Math.min(this.scrollY, maxScrollY));
  }

  panBy(dx, dy) {
    this.scrollX += dx;
    this.scrollY += dy;
    this.clampScroll();
    this.scheduleRender();
  }

  zoomAt(factor, clientX = this.width / 2, clientY = this.height / 2) {
    const prev = this.zoom;
    const next = Math.max(0.35, Math.min(2.6, prev * factor));
    if (next === prev) return;
    if (this.orientation === 'horizontal') {
      const worldX = (clientX + this.scrollX) / prev;
      this.zoom = next;
      this.scrollX = worldX * next - clientX;
    } else {
      const worldY = (clientY + this.scrollY) / prev;
      this.zoom = next;
      this.scrollY = worldY * next - clientY;
    }
    this.clampScroll();
    this.scheduleRender();
  }

  resetZoom() {
    this.zoom = 1;
    this.scrollX = 0;
    this.scrollY = 0;
    this.clampScroll();
    this.scheduleRender();
  }

  fitToScreen() {
    if (!this.layout || this.layout.nodes.length === 0) return;
    const m = this.layout.metrics;
    if (this.orientation === 'horizontal') {
      const zx = (this.width - 100) / Math.max(1, m.totalHorizontalWidth);
      const zy = (this.height - 120) / Math.max(1, m.totalHorizontalHeight);
      this.zoom = Math.max(0.35, Math.min(1.35, Math.min(zx, zy)));
    } else {
      const zy = (this.height - 80) / Math.max(1, m.totalVerticalHeight);
      this.zoom = Math.max(0.45, Math.min(1.15, zy));
    }
    this.scrollX = 0;
    this.scrollY = 0;
    this.clampScroll();
    this.scheduleRender();
  }

  focusSha(sha) {
    if (!this.layout || !sha) return false;
    const row = this.layout.rowBySha.get(sha);
    if (row === undefined) return false;
    const node = this.layout.nodes[row];
    if (this.orientation === 'horizontal') {
      const x = (node.hx + 80) * this.zoom;
      this.scrollX = x - this.width / 2;
    } else {
      const y = (node.vy + 24) * this.zoom;
      this.scrollY = y - this.height / 2;
    }
    this.clampScroll();
    this.scheduleRender();
    return true;
  }

  hitTest(localX, localY) {
    if (!this.layout || this.layout.nodes.length === 0) return -1;
    const m = this.layout.metrics;
    if (this.orientation === 'horizontal') {
      const worldX = localX + this.scrollX;
      const worldY = localY + this.scrollY;
      const hs = m.horizSpacing * this.zoom;
      const baseTop = Math.max(110, this.height * 0.34);
      const estRow = Math.round((worldX - 80 * this.zoom) / hs);
      let best = -1;
      let bestDist = 28;
      for (let i = Math.max(0, estRow - 2); i <= Math.min(this.layout.nodes.length - 1, estRow + 2); i++) {
        const n = this.layout.nodes[i];
        const nx = (n.hx + 80) * this.zoom;
        const ny = baseTop + n.hy * this.zoom;
        const d = Math.hypot(worldX - nx, worldY - ny);
        if (d < bestDist) { bestDist = d; best = i; }
      }
      return best;
    }
    // Vertical: entire row is clickable
    const rh = m.rowHeight * this.zoom;
    const row = Math.floor((localY + this.scrollY - 14) / rh);
    if (row >= 0 && row < this.layout.nodes.length) return row;
    return -1;
  }

  jumpFromMinimap(normX, normY) {
    const bounds = this.getContentBounds();
    if (this.orientation === 'horizontal') {
      this.scrollX = normX * bounds.w - this.width / 2;
    } else {
      this.scrollY = normY * bounds.h - this.height / 2;
    }
    this.clampScroll();
    this.scheduleRender();
  }

  scheduleRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this.render();
    });
  }

  render() {
    const ctx = this.ctx;
    const p = this.palette;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Background fill
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, this.width, this.height);

    if (!this.layout || this.layout.nodes.length === 0) {
      ctx.fillStyle = p.muted;
      ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No commits to display for the current filter.', this.width / 2, this.height / 2);
      ctx.restore();
      return;
    }

    if (this.orientation === 'horizontal') {
      this._renderHorizontal(ctx, p);
    } else {
      this._renderVertical(ctx, p);
    }

    ctx.restore();
    this._renderMinimap();
  }

  _isDimmed(sha) {
    if (this.lineageSet && this.lineageSet.size > 0 && !this.lineageSet.has(sha)) return true;
    if (this.searchMatchSet && this.searchMatchSet.size > 0 && !this.searchMatchSet.has(sha)) return true;
    return false;
  }

  _renderVertical(ctx, p) {
    const { nodes, edges, metrics, maxCol } = this.layout;
    const rh = metrics.rowHeight * this.zoom;
    const cs = metrics.colSpacing * Math.min(1.25, Math.max(0.75, this.zoom));
    const padLeft = 28 - this.scrollX;
    const padTop = 14 - this.scrollY;
    const laneAreaRight = padLeft + (maxCol + 1) * cs + 18;
    const contentLeft = Math.max(laneAreaRight + 10, 120);

    // Compute visible row window for virtualization
    const startRow = Math.max(0, Math.floor((this.scrollY - 60) / rh));
    const endRow = Math.min(nodes.length - 1, Math.ceil((this.scrollY + this.height + 60) / rh));

    // 1. Subtle alternating row stripes + hover/selected highlight
    for (let r = startRow; r <= endRow; r++) {
      const y = padTop + r * rh;
      const n = nodes[r];
      if (n.sha === this.selectedSha) {
        ctx.fillStyle = p.rowSelected;
        ctx.fillRect(0, y, this.width, rh);
        ctx.fillStyle = p.accent;
        ctx.fillRect(0, y, 3, rh);
      } else if (r === this.hoverIndex) {
        ctx.fillStyle = p.rowHover;
        ctx.fillRect(0, y, this.width, rh);
      } else if (r % 2 === 1) {
        ctx.fillStyle = p.rowAlt;
        ctx.fillRect(0, y, this.width, rh);
      }
      if (this.searchMatchSet?.has(n.sha)) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.12)';
        ctx.fillRect(0, y, this.width, rh);
      }
    }

    // 2. Render visible edges (two-pass: dimmed first, highlighted on top)
    const drawEdge = (e, highlighted) => {
      const x1 = padLeft + e.fromCol * cs;
      const y1 = padTop + e.fromRow * rh + rh / 2;
      const x2 = padLeft + e.toCol * cs;
      const y2 = padTop + e.toRow * rh + rh / 2;

      const isEdgeDim = this.lineageSet && this.lineageSet.size > 0
        ? !(this.lineageSet.has(e.fromSha) && this.lineageSet.has(e.toSha))
        : (this.searchMatchSet && this.searchMatchSet.size > 0);

      if (highlighted === isEdgeDim) return;

      ctx.save();
      ctx.globalAlpha = isEdgeDim ? 0.16 : 0.92;
      ctx.lineWidth = isEdgeDim ? 1.5 : (e.collapsedCount > 0 ? 2.6 : 2.1);
      ctx.lineCap = 'round';

      if (e.collapsedCount > 0) {
        ctx.setLineDash([4, 4]);
      }

      const drawPath = () => {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        if (x1 === x2) {
          ctx.lineTo(x2, y2);
        } else {
          // Smooth S-curve elbow near the diverging/merging row so long vertical lines stay straight!
          const curveSpan = Math.min(rh * 1.15, Math.abs(y2 - y1) * 0.55);
          if (e.isMerge) {
            ctx.bezierCurveTo(x2, y1 + curveSpan * 0.1, x2, y1 + curveSpan * 0.85, x2, Math.min(y2, y1 + curveSpan));
            ctx.lineTo(x2, y2);
          } else {
            const turnY = Math.max(y1, y2 - curveSpan);
            ctx.lineTo(x1, turnY);
            ctx.bezierCurveTo(x1, turnY + curveSpan * 0.75, x2, y2 - curveSpan * 0.15, x2, y2);
          }
        }
      };

      // Subtle casing for clean line crossings
      if (!isEdgeDim) {
        ctx.strokeStyle = p.bg;
        ctx.lineWidth += 2.2;
        drawPath();
        ctx.stroke();
        ctx.lineWidth -= 2.2;
      }
      ctx.strokeStyle = e.color;
      drawPath();
      ctx.stroke();
      ctx.restore();
    };

    const visibleEdges = edges.filter(e =>
      Math.max(e.fromRow, e.toRow) >= startRow - 1 &&
      Math.min(e.fromRow, e.toRow) <= endRow + 1
    );
    for (const e of visibleEdges) drawEdge(e, false);
    for (const e of visibleEdges) drawEdge(e, true);

    // 3. Render nodes + ref pills + aligned commit row metadata
    const fontSize = Math.max(10.5, Math.min(13, 12.2 * Math.min(1.1, this.zoom)));
    const dateColWidth = this.width > 980 ? 88 : 0;
    const authorColWidth = this.width > 760 ? 132 : 0;
    const shaColWidth = 74;
    const rightMetaStart = this.width - 14 - dateColWidth - authorColWidth - shaColWidth;

    for (let r = startRow; r <= endRow; r++) {
      const n = nodes[r];
      const cx = padLeft + n.col * cs;
      const cy = padTop + r * rh + rh / 2;
      const dimmed = this._isDimmed(n.sha);
      const isSelected = n.sha === this.selectedSha;
      const isHead = n.sha === this.headSha;
      const isHover = r === this.hoverIndex;

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.24 : 1;

      // HEAD halo ring
      if (isHead) {
        ctx.beginPath();
        ctx.arc(cx, cy, isSelected ? 10.5 : 9.2, 0, Math.PI * 2);
        ctx.strokeStyle = p.green;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([2.5, 2.5]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Node glyph (distinct shape per topology type - not color alone!)
      const nr = Math.max(4, Math.min(7, (isSelected || isHover ? 6.2 : 5) * Math.min(1.15, Math.max(0.82, this.zoom))));
      if (n.kind === 'octopus') {
        drawHexagon(ctx, cx, cy, nr + 2);
        ctx.fillStyle = n.color;
        ctx.fill();
        ctx.strokeStyle = p.bg;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 8px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(n.commit.parents.length), cx, cy + 0.5);
      } else if (n.kind === 'merge') {
        ctx.beginPath();
        ctx.arc(cx, cy, nr + 1.4, 0, Math.PI * 2);
        ctx.fillStyle = p.bg;
        ctx.fill();
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = n.color;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, nr - 2), 0, Math.PI * 2);
        ctx.fillStyle = n.color;
        ctx.fill();
      } else if (n.kind === 'root') {
        drawRoundedRect(ctx, cx - nr, cy - nr, nr * 2, nr * 2, 2);
        ctx.fillStyle = p.bg;
        ctx.fill();
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      } else if (n.kind === 'mr') {
        drawRoundedRect(ctx, cx - nr - 2, cy - nr, (nr + 2) * 2, nr * 2, 4);
        ctx.fillStyle = p.purple;
        ctx.fill();
        ctx.strokeStyle = p.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, nr, 0, Math.PI * 2);
        ctx.fillStyle = n.refs.some(ref => ref.kind === 'tag') ? p.amber : n.color;
        ctx.fill();
        ctx.strokeStyle = isSelected ? p.text : p.bg;
        ctx.lineWidth = isSelected ? 2 : 1.5;
        ctx.stroke();
      }

      // Row text area (hidden only if zoomed very far out)
      if (this.zoom >= 0.48) {
        let tx = contentLeft;
        const maxMsgEnd = rightMetaStart - 12;

        // Compact ref pills (HEAD, local, remote, tags)
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = `600 ${Math.max(9.5, fontSize - 1.6)}px ui-monospace, "SF Mono", Menlo, monospace`;

        const sortedRefs = [...n.refs].sort((a, b) => {
          const order = { local: 0, tag: 1, remote: 2 };
          return (order[a.kind] ?? 3) - (order[b.kind] ?? 3);
        }).slice(0, 3);

        for (const ref of sortedRefs) {
          const prefix = ref.kind === 'tag' ? '◆ ' : ref.isDefault ? '★ ' : ref.kind === 'remote' ? '○ ' : '● ';
          const label = prefix + ref.name;
          const tw = ctx.measureText(label).width;
          const pw = Math.min(130, tw + 11);
          if (tx + pw > maxMsgEnd - 80) break;

          const pillColor = ref.kind === 'tag' ? p.amber
            : ref.isDefault ? p.green
              : ref.kind === 'remote' ? p.cyan : n.color;

          drawRoundedRect(ctx, tx, cy - 9, pw, 18, 4);
          ctx.fillStyle = pillColor + '24';
          ctx.fill();
          ctx.strokeStyle = pillColor + '70';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = pillColor;
          ctx.fillText(truncateText(ctx, label, pw - 9), tx + 5.5, cy + 0.5);
          tx += pw + 5;
        }

        // MR badge if present
        if (n.mrs && n.mrs.length > 0 && tx + 48 < maxMsgEnd - 60) {
          const mr = n.mrs[0];
          const ml = `${mr.provider === 'gitlab' ? '!' : '#'}${mr.number}`;
          const mw = ctx.measureText(ml).width + 10;
          drawRoundedRect(ctx, tx, cy - 9, mw, 18, 4);
          ctx.fillStyle = p.purple + '28';
          ctx.fill();
          ctx.strokeStyle = p.purple + '80';
          ctx.stroke();
          ctx.fillStyle = p.purple;
          ctx.fillText(ml, tx + 5, cy + 0.5);
          tx += mw + 5;
        }

        // Aggregated commit count badge for Semantic Zoom L1/L2
        if (n.collapsedBelow > 0 && tx + 62 < maxMsgEnd - 40) {
          const cl = `+${n.collapsedBelow} commits`;
          const cw = ctx.measureText(cl).width + 10;
          drawRoundedRect(ctx, tx, cy - 9, cw, 18, 9);
          ctx.fillStyle = p.accent + '28';
          ctx.fill();
          ctx.strokeStyle = p.accent + '75';
          ctx.stroke();
          ctx.fillStyle = p.accent;
          ctx.fillText(cl, tx + 5, cy + 0.5);
          tx += cw + 6;
        }

        // Commit subject
        ctx.font = `${n.kind === 'merge' || n.kind === 'octopus' ? 600 : 450} ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = n.kind === 'merge' || n.kind === 'octopus' ? p.text : (dimmed ? p.dim : p.text);
        const subj = truncateText(ctx, n.commit.subject || '(no commit message)', Math.max(0, maxMsgEnd - tx));
        ctx.fillText(subj, tx, cy + 0.5);

        // Right-aligned SHA / Author / Date columns
        let rx = rightMetaStart;
        ctx.font = `11px ui-monospace, "SF Mono", Menlo, monospace`;
        ctx.fillStyle = p.cyan;
        ctx.fillText(shortSha(n.sha, 7), rx, cy + 0.5);
        rx += shaColWidth;

        if (authorColWidth > 0) {
          ctx.font = `11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.fillStyle = p.muted;
          ctx.fillText(truncateText(ctx, n.commit.authorName || '', authorColWidth - 10), rx, cy + 0.5);
          rx += authorColWidth;
        }
        if (dateColWidth > 0) {
          ctx.textAlign = 'right';
          ctx.font = `11px ui-monospace, "SF Mono", Menlo, monospace`;
          ctx.fillStyle = p.dim;
          ctx.fillText(formatShortDate(n.commit.commitDate), this.width - 14, cy + 0.5);
          ctx.textAlign = 'left';
        }
      }

      ctx.restore();
    }
  }

  _renderHorizontal(ctx, p) {
    const { nodes, edges, metrics } = this.layout;
    const hs = metrics.horizSpacing * this.zoom;
    const ls = metrics.horizLaneSpacing * Math.min(1.3, Math.max(0.75, this.zoom));
    const padLeft = 80 * this.zoom - this.scrollX;
    const baseTop = Math.max(110, this.height * 0.34);

    // Subtle timeline axis line & date markers
    const axisY = 66;
    ctx.strokeStyle = p.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, axisY);
    ctx.lineTo(this.width, axisY);
    ctx.stroke();

    const startIdx = Math.max(0, Math.floor((this.scrollX - 120) / hs));
    const endIdx = Math.min(nodes.length - 1, Math.ceil((this.scrollX + this.width + 120) / hs));

    let lastMonth = '';
    ctx.font = '10.5px ui-monospace, "SF Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    for (let i = startIdx; i <= endIdx; i++) {
      const n = nodes[i];
      const x = padLeft + i * hs;
      const month = (n.commit.commitDate || '').slice(0, 7);
      if (month && month !== lastMonth) {
        lastMonth = month;
        ctx.strokeStyle = p.grid;
        ctx.beginPath();
        ctx.moveTo(x, axisY);
        ctx.lineTo(x, this.height - 20);
        ctx.stroke();

        ctx.fillStyle = p.muted;
        ctx.fillText(month, x, axisY - 12);
      }
      // Tick for tagged milestones on top axis
      if (n.refs.some(r => r.kind === 'tag')) {
        const tag = n.refs.find(r => r.kind === 'tag');
        ctx.fillStyle = p.amber;
        ctx.beginPath();
        ctx.moveTo(x, axisY - 2);
        ctx.lineTo(x - 5, axisY - 9);
        ctx.lineTo(x + 5, axisY - 9);
        ctx.closePath();
        ctx.fill();
        ctx.font = 'bold 10.5px ui-monospace, "SF Mono", Menlo, monospace';
        ctx.fillText(tag.name, x, 30);
        ctx.font = '10.5px ui-monospace, "SF Mono", Menlo, monospace';
      }
    }

    // Edges
    for (const e of edges) {
      if (Math.max(e.fromRow, e.toRow) < startIdx - 1 || Math.min(e.fromRow, e.toRow) > endIdx + 1) continue;
      const x1 = padLeft + e.fromRow * hs;
      const y1 = baseTop + e.fromCol * ls;
      const x2 = padLeft + e.toRow * hs;
      const y2 = baseTop + e.toCol * ls;
      const dimmed = this.lineageSet && this.lineageSet.size > 0
        ? !(this.lineageSet.has(e.fromSha) && this.lineageSet.has(e.toSha))
        : false;

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.16 : 0.88;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = e.collapsedCount > 0 ? 2.6 : 2.1;
      if (e.collapsedCount > 0) ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      if (y1 === y2) {
        ctx.lineTo(x2, y2);
      } else {
        const mx = (x1 + x2) / 2;
        ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Nodes + diagonal/compact labels
    for (let i = startIdx; i <= endIdx; i++) {
      const n = nodes[i];
      const x = padLeft + i * hs;
      const y = baseTop + n.col * ls;
      const dimmed = this._isDimmed(n.sha);
      const isSelected = n.sha === this.selectedSha;
      const isHover = i === this.hoverIndex;
      const isTag = n.refs.some(r => r.kind === 'tag');

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.25 : 1;

      if (isSelected || isHover) {
        ctx.beginPath();
        ctx.arc(x, y, 12, 0, Math.PI * 2);
        ctx.fillStyle = n.color + '33';
        ctx.fill();
      }

      const r = isTag ? 7.5 : (n.kind === 'merge' || n.kind === 'octopus' ? 6.5 : 5.2);
      if (n.kind === 'octopus') {
        drawHexagon(ctx, x, y, r + 1.5);
        ctx.fillStyle = n.color;
        ctx.fill();
      } else if (n.kind === 'merge') {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = p.bg;
        ctx.fill();
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = n.color;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = isTag ? p.amber : n.color;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = p.bg;
        ctx.stroke();
      }

      // Label below node on milestones or when zoomed in
      if (this.zoom >= 0.78 || isTag || n.refs.length > 0 || isSelected || isHover) {
        ctx.save();
        ctx.translate(x, y + 14);
        ctx.rotate(Math.PI / 5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `${isTag || isSelected ? '600' : '400'} 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = isTag ? p.amber : p.muted;
        const lbl = n.refs[0]?.name || truncateText(ctx, n.commit.subject, 120);
        ctx.fillText(lbl, 0, 0);
        ctx.restore();
      }

      if (n.collapsedBelow > 0) {
        ctx.font = 'bold 9.5px ui-monospace, monospace';
        ctx.fillStyle = p.accent;
        ctx.textAlign = 'center';
        ctx.fillText(`+${n.collapsedBelow}`, x, y - 13);
      }

      ctx.restore();
    }
  }

  _renderMinimap() {
    if (!this.minimapCtx || !this.minimapCanvas || !this.layout) return;
    // Keep minimap backing buffer crisp if CSS size changed (e.g. orientation/window/inspector resize)
    const mRect = this.minimapCanvas.getBoundingClientRect();
    const expectedW = Math.floor(mRect.width * this.dpr);
    const expectedH = Math.floor(mRect.height * this.dpr);
    if (mRect.width > 0 && mRect.height > 0 && (this.minimapCanvas.width !== expectedW || this.minimapCanvas.height !== expectedH)) {
      this.minimapCanvas.width = expectedW;
      this.minimapCanvas.height = expectedH;
    }

    const ctx = this.minimapCtx;
    const w = this.minimapCanvas.width / this.dpr;
    const h = this.minimapCanvas.height / this.dpr;
    const { nodes, maxCol } = this.layout;
    if (nodes.length === 0 || w <= 0 || h <= 0) return;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const isHoriz = this.orientation === 'horizontal';
    const padX = isHoriz ? 10 : 8;
    const padY = isHoriz ? 6 : 10;
    const innerW = w - padX * 2;
    const innerH = h - padY * 2;
    const denomRows = Math.max(1, nodes.length - 1);
    const denomCols = Math.max(1, maxCol);

    const maxDots = 4000;
    const stride = Math.max(1, Math.floor(nodes.length / maxDots));

    if (isHoriz) {
      const dotW = Math.max(2, Math.min(4.5, (innerW / denomRows) * 0.85));
      const dotH = Math.max(2, Math.min(4, innerH / Math.max(6, denomCols + 1)));
      for (let i = 0; i < nodes.length; i += stride) {
        const n = nodes[i];
        const mx = padX + (i / denomRows) * innerW;
        const my = padY + (n.col / denomCols) * (innerH * 0.8) + innerH * 0.1;
        ctx.fillStyle = n.sha === this.selectedSha ? this.palette.text : n.color;
        ctx.fillRect(mx - dotW / 2, my - dotH / 2, dotW, dotH);
      }
    } else {
      const dotW = Math.max(2, Math.min(4.5, innerW / Math.max(6, denomCols + 1)));
      const dotH = Math.max(2, Math.min(4, (innerH / denomRows) * 0.85));
      for (let i = 0; i < nodes.length; i += stride) {
        const n = nodes[i];
        const mx = padX + (n.col / denomCols) * (innerW * 0.8) + innerW * 0.1;
        const my = padY + (i / denomRows) * innerH;
        ctx.fillStyle = n.sha === this.selectedSha ? this.palette.text : n.color;
        ctx.fillRect(mx - dotW / 2, my - dotH / 2, dotW, dotH);
      }
    }

    // Viewport rectangle (vertical scrollbar rail in vertical mode, horizontal scrubber in timeline mode)
    const bounds = this.getContentBounds();
    ctx.strokeStyle = this.palette.accent;
    ctx.fillStyle = this.palette.accent + '22';
    ctx.lineWidth = 1.4;
    if (isHoriz) {
      const vx = padX + (this.scrollX / Math.max(1, bounds.w)) * innerW;
      const vw = Math.max(12, Math.min(innerW, (this.width / Math.max(1, bounds.w)) * innerW));
      ctx.fillRect(vx, padY, vw, innerH);
      ctx.strokeRect(vx, padY, vw, innerH);
    } else {
      const vy = padY + (this.scrollY / Math.max(1, bounds.h)) * innerH;
      const vh = Math.max(12, Math.min(innerH, (this.height / Math.max(1, bounds.h)) * innerH));
      ctx.fillRect(padX, vy, innerW, vh);
      ctx.strokeRect(padX, vy, innerW, vh);
    }

    ctx.restore();
  }

  /**
   * Exports current graph view as a crisp standalone PNG data URL.
   */
  exportPng() {
    return this.canvas.toDataURL('image/png');
  }

  /**
   * Exports the laid-out graph as a clean, scalable vector SVG document.
   */
  exportSvg({ maxNodes = 400, repoName = 'Repository' } = {}) {
    if (!this.layout) return '';
    const p = this.palette;
    const nodes = this.layout.nodes.slice(0, maxNodes);
    const maxRow = nodes.length - 1;
    const edges = this.layout.edges.filter(e => e.fromRow <= maxRow && e.toRow <= maxRow);
    const rh = 34;
    const cs = 22;
    const padX = 28;
    const padY = 44;
    const graphW = (this.layout.maxCol + 1) * cs + 36;
    const svgW = Math.max(960, padX + graphW + 760);
    const svgH = padY + nodes.length * rh + 24;

    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const lines = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">`,
      `<rect width="100%" height="100%" fill="${p.bg}"/>`,
      `<text x="20" y="24" fill="${p.text}" font-family="sans-serif" font-size="14" font-weight="700">${esc(repoName)} - Git Analytics Commit Graph (${nodes.length} commits)</text>`
    ];

    for (const e of edges) {
      const x1 = padX + e.fromCol * cs;
      const y1 = padY + e.fromRow * rh + rh / 2;
      const x2 = padX + e.toCol * cs;
      const y2 = padY + e.toRow * rh + rh / 2;
      const d = x1 === x2
        ? `M${x1},${y1} L${x2},${y2}`
        : `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`;
      lines.push(`<path d="${d}" fill="none" stroke="${e.color}" stroke-width="2" stroke-linecap="round"${e.collapsedCount > 0 ? ' stroke-dasharray="4 4"' : ''}/>`);
    }

    for (const n of nodes) {
      const cx = padX + n.col * cs;
      const cy = padY + n.row * rh + rh / 2;
      lines.push(`<circle cx="${cx}" cy="${cy}" r="${n.kind === 'merge' ? 6 : 4.6}" fill="${n.kind === 'merge' ? p.bg : n.color}" stroke="${n.color}" stroke-width="2"/>`);
      const textX = padX + graphW;
      const refStr = n.refs.length ? `[${n.refs.map(r => r.name).slice(0, 2).join(', ')}] ` : '';
      lines.push(`<text x="${textX}" y="${cy + 4}" fill="${p.text}" font-family="sans-serif" font-size="12">${esc(refStr + (n.commit.subject || '').slice(0, 88))}</text>`);
      lines.push(`<text x="${svgW - 180}" y="${cy + 4}" fill="${p.cyan}" font-family="monospace" font-size="11">${shortSha(n.sha, 7)}</text>`);
      lines.push(`<text x="${svgW - 110}" y="${cy + 4}" fill="${p.muted}" font-family="sans-serif" font-size="11">${esc((n.commit.authorName || '').slice(0, 18))}</text>`);
    }
    lines.push('</svg>');
    return lines.join('\n');
  }

  destroy() {
    if (this._raf) cancelAnimationFrame(this._raf);
    void hashColor;
  }
}
