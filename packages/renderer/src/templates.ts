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
      const r = 23;
      const cy = 43;
      const circ = 2 * Math.PI * r;
      const dash = circ * (pct / 100);
      const bg = escapeXml(visual.bg ?? "#0f131c");
      const color = escapeXml(visual.color);
      const badge = visual.badge
        ? `<text x="66" y="13" text-anchor="end" fill="${color}" font-size="7.2" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.badge)}</text>`
        : "";
      const subFont = visual.subtitle.length >= 7 ? "6.2" : "7.0";
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="${bg}"/>
  <text x="6" y="13" fill="#94a3b8" font-size="8.0" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.title)}</text>
  ${badge}
  <circle cx="36" cy="${cy}" r="${r}" fill="none" stroke="#1e293b" stroke-width="4.5"/>
  <circle cx="36" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="4.5" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}" stroke-linecap="round" transform="rotate(-90 36 ${cy})"/>
  <text x="36" y="${cy + 1}" text-anchor="middle" fill="#f8fafc" font-size="13" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${pct}%</text>
  <text x="36" y="${cy + 11.5}" text-anchor="middle" fill="#94a3b8" font-size="${subFont}" font-family="Menlo, Monaco, monospace">${escapeXml(visual.subtitle)}</text>
</svg>`;
    }

    case "quota_dual_bars": {
      const pctA = clampPct(visual.percentA);
      const pctB = clampPct(visual.percentB);
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="#13111c"/>
  <text x="6" y="14" fill="#fbbf24" font-size="8.2" font-weight="800" font-family="Menlo, Monaco, monospace">${escapeXml(visual.title)}</text>
  <text x="6" y="29" fill="#cbd5e1" font-size="7.8" font-family="Menlo, Monaco, monospace">${escapeXml(visual.labelA)}</text>
  <text x="66" y="29" text-anchor="end" fill="#f8fafc" font-size="8.2" font-weight="700" font-family="Menlo, Monaco, monospace">${pctA}%</text>
  <rect x="6" y="33" width="60" height="6" rx="3" fill="#1e293b"/>
  <rect x="6" y="33" width="${Math.round(0.6 * pctA)}" height="6" rx="3" fill="${escapeXml(visual.colorA)}"/>
  <text x="6" y="52" fill="#cbd5e1" font-size="7.8" font-family="Menlo, Monaco, monospace">${escapeXml(visual.labelB)}</text>
  <text x="66" y="52" text-anchor="end" fill="#f8fafc" font-size="8.2" font-weight="700" font-family="Menlo, Monaco, monospace">${pctB}%</text>
  <rect x="6" y="56" width="60" height="6" rx="3" fill="#1e293b"/>
  <rect x="6" y="56" width="${Math.round(0.6 * pctB)}" height="6" rx="3" fill="${escapeXml(visual.colorB)}"/>
</svg>`;
    }

    case "status": {
      const accent = escapeXml(visual.accent);
      const pill = visual.pill
        ? `<rect x="45" y="7.5" width="22" height="10" rx="3" fill="${accent}" fill-opacity="0.22"/><text x="56" y="14.8" text-anchor="middle" fill="${accent}" font-size="6.4" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.pill)}</text>`
        : "";
      const titleFont = visual.title.length >= 8 ? "10.2" : "11.5";
      const valFont = visual.value.length >= 9 ? "8.5" : "9.5";
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <defs>
    <clipPath id="kclip"><rect width="72" height="72" rx="8"/></clipPath>
  </defs>
  <g clip-path="url(#kclip)">
    <rect width="72" height="72" fill="${escapeXml(visual.bg)}"/>
    <rect x="0" y="0" width="72" height="3.5" fill="${accent}"/>
  </g>
  <text x="6" y="15" fill="${accent}" font-size="7.2" font-weight="800" font-family="Menlo, Monaco, monospace">${escapeXml(visual.tag)}</text>
  ${pill}
  <text x="36" y="37" text-anchor="middle" fill="#f8fafc" font-size="${titleFont}" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${escapeXml(visual.title)}</text>
  <text x="36" y="51" text-anchor="middle" fill="#e2e8f0" font-size="${valFont}" font-weight="700" font-family="Menlo, Monaco, monospace">${escapeXml(visual.value)}</text>
  <text x="36" y="64" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="Menlo, Monaco, monospace">${escapeXml(visual.subtitle)}</text>
</svg>`;
    }

    case "action": {
      const holdPct = visual.holdProgress ? Math.max(0, Math.min(1, visual.holdProgress)) : 0;
      const holdBar =
        holdPct > 0
          ? `<rect x="5" y="63" width="62" height="4.5" rx="2.25" fill="#000000" fill-opacity="0.45"/><rect x="5" y="63" width="${Math.round(62 * holdPct)}" height="4.5" rx="2.25" fill="#ffffff"/>`
          : "";
      const titleFont = visual.title.length >= 8 ? "9.5" : "10.5";
      return `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
  <rect width="72" height="72" rx="8" fill="${escapeXml(visual.bg)}"/>
  <text x="36" y="29" text-anchor="middle" fill="${escapeXml(visual.accent)}" font-size="18" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${escapeXml(visual.icon)}</text>
  <text x="36" y="47" text-anchor="middle" fill="#ffffff" font-size="${titleFont}" font-weight="800" font-family="Helvetica Neue, Arial, sans-serif">${escapeXml(visual.title)}</text>
  <text x="36" y="59" text-anchor="middle" fill="#cbd5e1" font-size="7.2" font-family="Menlo, Monaco, monospace">${escapeXml(visual.subtitle)}</text>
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
