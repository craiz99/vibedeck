import type { LogicalKeyVisual } from "@vibedeck/core";

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function renderVisualToSvg(visual: LogicalKeyVisual): string {
  switch (visual.kind) {
    case "quota_ring": {
      const pct = clampPct(visual.percent);
      const r = 21;
      const circ = 2 * Math.PI * r;
      const dash = circ * (pct / 100);
      const bg = escapeXml(visual.bg ?? "#0f131c");
      const color = escapeXml(visual.color);
      const badge = visual.badge
        ? `<text x="66" y="13" text-anchor="end" fill="${color}" font-size="7.5" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.badge)}</text>`
        : "";
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="${bg}"/>
  <text x="6" y="13" fill="#94a3b8" font-size="8.5" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.title)}</text>
  ${badge}
  <circle cx="36" cy="40" r="${r}" fill="none" stroke="#1e293b" stroke-width="5.5"/>
  <circle cx="36" cy="40" r="${r}" fill="none" stroke="${color}" stroke-width="5.5" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}" stroke-linecap="round" transform="rotate(-90 36 40)"/>
  <text x="36" y="42" text-anchor="middle" fill="#f8fafc" font-size="13" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${pct}%</text>
  <text x="36" y="53" text-anchor="middle" fill="#94a3b8" font-size="7.5" font-family="Menlo, Monaco, monospace">${escapeXml(visual.subtitle)}</text>
</svg>`;
    }

    case "quota_dual_bars": {
      const pctA = clampPct(visual.percentA);
      const pctB = clampPct(visual.percentB);
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="#13111c"/>
  <text x="6" y="14" fill="#fbbf24" font-size="8.5" font-weight="800" font-family="Menlo, Monaco, monospace">${escapeXml(visual.title)}</text>
  <text x="6" y="29" fill="#cbd5e1" font-size="8" font-family="Menlo, Monaco, monospace">${escapeXml(visual.labelA)}</text>
  <text x="66" y="29" text-anchor="end" fill="#f8fafc" font-size="8.5" font-weight="700" font-family="Menlo, Monaco, monospace">${pctA}%</text>
  <rect x="6" y="33" width="60" height="6" rx="3" fill="#1e293b"/>
  <rect x="6" y="33" width="${Math.round(0.6 * pctA)}" height="6" rx="3" fill="${escapeXml(visual.colorA)}"/>
  <text x="6" y="52" fill="#cbd5e1" font-size="8" font-family="Menlo, Monaco, monospace">${escapeXml(visual.labelB)}</text>
  <text x="66" y="52" text-anchor="end" fill="#f8fafc" font-size="8.5" font-weight="700" font-family="Menlo, Monaco, monospace">${pctB}%</text>
  <rect x="6" y="56" width="60" height="6" rx="3" fill="#1e293b"/>
  <rect x="6" y="56" width="${Math.round(0.6 * pctB)}" height="6" rx="3" fill="${escapeXml(visual.colorB)}"/>
</svg>`;
    }

    case "status": {
      const accent = escapeXml(visual.accent);
      const pill = visual.pill
        ? `<rect x="44" y="7" width="23" height="10" rx="3" fill="${accent}" fill-opacity="0.22"/><text x="55.5" y="14.5" text-anchor="middle" fill="${accent}" font-size="6.8" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.pill)}</text>`
        : "";
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="${escapeXml(visual.bg)}"/>
  <rect x="0" y="0" width="72" height="4" fill="${accent}"/>
  <text x="6" y="15" fill="${accent}" font-size="7.8" font-weight="800" font-family="Menlo, Monaco, monospace">${escapeXml(visual.tag)}</text>
  ${pill}
  <text x="36" y="37" text-anchor="middle" fill="#f8fafc" font-size="11.5" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${escapeXml(visual.title)}</text>
  <text x="36" y="51" text-anchor="middle" fill="#e2e8f0" font-size="9.5" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.value)}</text>
  <text x="36" y="64" text-anchor="middle" fill="#94a3b8" font-size="7.5" font-family="Menlo, Monaco, monospace">${escapeXml(visual.subtitle)}</text>
</svg>`;
    }

    case "action": {
      const holdPct = visual.holdProgress ? Math.max(0, Math.min(1, visual.holdProgress)) : 0;
      const holdBar =
        holdPct > 0
          ? `<rect x="4" y="63" width="64" height="5" rx="2.5" fill="#000000" fill-opacity="0.45"/><rect x="4" y="63" width="${Math.round(64 * holdPct)}" height="5" rx="2.5" fill="#ffffff"/>`
          : "";
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="${escapeXml(visual.bg)}"/>
  <text x="36" y="29" text-anchor="middle" fill="${escapeXml(visual.accent)}" font-size="18" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${escapeXml(visual.icon)}</text>
  <text x="36" y="47" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${escapeXml(visual.title)}</text>
  <text x="36" y="59" text-anchor="middle" fill="#cbd5e1" font-size="7.5" font-family="Menlo, Monaco, monospace">${escapeXml(visual.subtitle)}</text>
  ${holdBar}
</svg>`;
    }

    case "blank": {
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="${escapeXml(visual.bg ?? "#090b10")}"/>
</svg>`;
    }
  }
}
