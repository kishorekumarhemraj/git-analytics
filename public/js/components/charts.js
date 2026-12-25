import { escapeHtml, formatNumber } from '../utils.js';

/**
 * Crisp, zero-dependency inline SVG chart components using theme CSS variables.
 */

export function renderActivityChart(timeline = [], { height = 180, color = 'var(--accent)' } = {}) {
  if (!timeline || timeline.length === 0) {
    return `<div class="empty-state" style="padding:24px"><span class="card-subtitle">No commit timeline data available.</span></div>`;
  }
  const w = 680;
  const h = height;
  const padL = 38;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const maxVal = Math.max(1, ...timeline.map(t => t.count));

  const barGap = 2;
  const barW = Math.max(3, (innerW / timeline.length) - barGap);

  const gridLines = [0, 0.5, 1].map(f => {
    const y = padT + innerH * (1 - f);
    const val = Math.round(maxVal * f);
    return `
      <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border-subtle)" stroke-dasharray="3 3"/>
      <text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="var(--text-muted)" font-size="10" font-family="var(--font-mono)">${val}</text>
    `;
  }).join('');

  const bars = timeline.map((t, i) => {
    const x = padL + i * (innerW / timeline.length) + barGap / 2;
    const bh = Math.max(2, (t.count / maxVal) * innerH);
    const y = padT + innerH - bh;
    const labelEvery = Math.max(1, Math.ceil(timeline.length / 8));
    const showLbl = i % labelEvery === 0 || i === timeline.length - 1;
    return `
      <g>
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" fill="${color}" opacity="0.86">
          <title>${escapeHtml(t.month)}: ${t.count} commits</title>
        </rect>
        ${showLbl ? `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="var(--text-muted)" font-size="10" font-family="var(--font-mono)">${escapeHtml(t.month.slice(2))}</text>` : ''}
      </g>
    `;
  }).join('');

  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block" role="img" aria-label="Commit activity chart">${gridLines}${bars}</svg>`;
}

export function renderHeatmap(heatmap = []) {
  if (!heatmap || heatmap.length === 0) return '';
  const maxVal = Math.max(1, ...heatmap.map(d => d.count));
  const cell = 11;
  const gap = 3;
  const step = cell + gap;
  const weeks = Math.ceil(heatmap.length / 7);
  const w = weeks * step + 6;
  const h = 7 * step + 6;

  const rects = heatmap.map((d, i) => {
    const week = Math.floor(i / 7);
    const day = i % 7;
    const ratio = d.count / maxVal;
    const fill = d.count === 0 ? 'var(--heat-0)'
      : ratio < 0.25 ? 'var(--heat-1)'
        : ratio < 0.5 ? 'var(--heat-2)'
          : ratio < 0.78 ? 'var(--heat-3)' : 'var(--heat-4)';
    return `<rect x="${week * step + 3}" y="${day * step + 3}" width="${cell}" height="${cell}" rx="2.5" fill="${fill}"><title>${escapeHtml(d.date)}: ${d.count} commit${d.count === 1 ? '' : 's'}</title></rect>`;
  }).join('');

  return `
    <div style="overflow-x:auto">
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;min-width:540px;max-width:780px;height:auto;display:block" role="img" aria-label="Repository commit activity heatmap">${rects}</svg>
    </div>
    <div style="display:flex;align-items:center;justify-content:flex-end;gap:5px;margin-top:8px;font-size:11px;color:var(--text-muted)">
      <span>Less</span>
      <span style="width:10px;height:10px;border-radius:2px;background:var(--heat-0)"></span>
      <span style="width:10px;height:10px;border-radius:2px;background:var(--heat-1)"></span>
      <span style="width:10px;height:10px;border-radius:2px;background:var(--heat-2)"></span>
      <span style="width:10px;height:10px;border-radius:2px;background:var(--heat-3)"></span>
      <span style="width:10px;height:10px;border-radius:2px;background:var(--heat-4)"></span>
      <span>More</span>
    </div>
  `;
}

export function renderHorizontalBars(items = [], { color = 'var(--cyan)', valueKey = 'value', labelKey = 'label', maxItems = 8, onClickAttr = null } = {}) {
  if (!items || items.length === 0) {
    return `<div class="card-subtitle" style="padding:12px 0">No data available.</div>`;
  }
  const sliced = items.slice(0, maxItems);
  const maxVal = Math.max(1, ...sliced.map(x => Number(x[valueKey]) || 0));
  return `<div class="list-stack" style="gap:8px">${sliced.map((item) => {
    const val = Number(item[valueKey]) || 0;
    const pct = Math.max(3, Math.round((val / maxVal) * 100));
    const fill = item.color || color;
    const dataAttr = onClickAttr ? `data-${onClickAttr}="${escapeHtml(item[labelKey])}" style="cursor:pointer"` : '';
    return `
      <div ${dataAttr}>
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;gap:8px">
          <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text)">${escapeHtml(item[labelKey])}</span>
          <span class="mono" style="color:var(--text-secondary);flex-shrink:0">${formatNumber(val)}</span>
        </div>
        <div style="height:6px;background:var(--bg-elevated);border-radius:3px;overflow:hidden">
          <div style="height:100%;width:${pct}%;background:${fill};border-radius:3px"></div>
        </div>
      </div>
    `;
  }).join('')}</div>`;
}

export function renderDivergenceDiagram({ fromRef, toRef, exclusiveFromCount, exclusiveToCount, sharedCount }) {
  const total = Math.max(1, exclusiveFromCount + exclusiveToCount);
  const leftW = Math.min(240, Math.max(40, Math.round((exclusiveFromCount / total) * 260)));
  const rightW = Math.min(240, Math.max(40, Math.round((exclusiveToCount / total) * 260)));
  return `
    <svg viewBox="0 0 640 120" style="width:100%;max-width:680px;height:auto;display:block;margin:0 auto" role="img" aria-label="Branch divergence diagram">
      <line x1="20" y1="60" x2="210" y2="60" stroke="var(--text-muted)" stroke-width="3" stroke-linecap="round"/>
      <circle cx="210" cy="60" r="8" fill="var(--green)" stroke="var(--surface)" stroke-width="2.5"/>
      <text x="115" y="45" text-anchor="middle" fill="var(--text-secondary)" font-size="11" font-family="var(--font-mono)">${formatNumber(sharedCount)} shared</text>
      <text x="210" y="88" text-anchor="middle" fill="var(--green)" font-size="10.5" font-weight="600" font-family="var(--font-mono)">merge-base</text>

      <path d="M210,60 C260,60 270,26 320,26 L${320 + leftW},26" fill="none" stroke="var(--cyan)" stroke-width="3" stroke-linecap="round"/>
      <circle cx="${320 + leftW}" cy="26" r="6" fill="var(--cyan)"/>
      <text x="320" y="16" fill="var(--cyan)" font-size="11" font-weight="600" font-family="var(--font-mono)">${escapeHtml(fromRef)} (+${formatNumber(exclusiveFromCount)})</text>

      <path d="M210,60 C260,60 270,94 320,94 L${320 + rightW},94" fill="none" stroke="var(--purple)" stroke-width="3" stroke-linecap="round"/>
      <circle cx="${320 + rightW}" cy="94" r="6" fill="var(--purple)"/>
      <text x="320" y="112" fill="var(--purple)" font-size="11" font-weight="600" font-family="var(--font-mono)">${escapeHtml(toRef)} (+${formatNumber(exclusiveToCount)})</text>
    </svg>
  `;
}

export function renderChurnChart(churn = []) {
  if (!churn || churn.length === 0) return '';
  const w = 640;
  const h = 130;
  const mid = 65;
  const maxAdd = Math.max(1, ...churn.map(c => c.additions || 0));
  const maxDel = Math.max(1, ...churn.map(c => c.deletions || 0));
  const maxV = Math.max(maxAdd, maxDel);
  const bw = Math.max(3, (w - 40) / churn.length - 2);

  const bars = churn.map((c, i) => {
    const x = 20 + i * ((w - 40) / churn.length);
    const ah = Math.round(((c.additions || 0) / maxV) * 50);
    const dh = Math.round(((c.deletions || 0) / maxV) * 50);
    return `
      <rect x="${x.toFixed(1)}" y="${mid - ah}" width="${bw.toFixed(1)}" height="${ah}" fill="var(--green)" rx="1.5"><title>${c.date} (${c.sha}): +${c.additions} / -${c.deletions}</title></rect>
      <rect x="${x.toFixed(1)}" y="${mid}" width="${bw.toFixed(1)}" height="${dh}" fill="var(--red)" rx="1.5"><title>${c.date} (${c.sha}): +${c.additions} / -${c.deletions}</title></rect>
    `;
  }).join('');

  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block" role="img" aria-label="Line additions and deletions churn chart"><line x1="16" y1="${mid}" x2="${w - 16}" y2="${mid}" stroke="var(--border)"/>${bars}</svg>`;
}
