export type ReportSectionKind =
  | 'verdict'
  | 'calories'
  | 'macros'
  | 'activity'
  | 'action_plan'
  | 'generic';

export interface ParsedReportSection {
  index: number;
  title: string;
  kind: ReportSectionKind;
  paragraphs: string[];
  bullets: string[];
}

export interface StructuredReportVerdict {
  badge: string;
  tone: 'positive' | 'neutral' | 'attention';
  headline: string;
  summary: string;
}

export interface StructuredReportHighlight {
  type: 'win' | 'focus';
  label: string;
  text: string;
}

export interface StructuredReportBlock {
  id: 'calories' | 'macros' | 'activity' | string;
  title: string;
  status: 'good' | 'warn' | 'info';
  metric_tag: string;
  takeaway: string;
  points: string[];
}

export interface StructuredReportActionStep {
  title: string;
  detail: string;
  impact: string;
}

export interface StructuredReportV2 {
  version: 2;
  verdict: StructuredReportVerdict;
  highlights: StructuredReportHighlight[];
  blocks: StructuredReportBlock[];
  action_plan: StructuredReportActionStep[];
}

export function tryParseStructuredReport(raw: string): StructuredReportV2 | null {
  const trimmed = (raw || '').trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<StructuredReportV2>;
    if (parsed?.version !== 2 || !parsed.verdict) return null;
    return {
      version: 2,
      verdict: {
        badge: parsed.verdict.badge || 'Итоги периода',
        tone:
          parsed.verdict.tone === 'positive' || parsed.verdict.tone === 'attention'
            ? parsed.verdict.tone
            : 'neutral',
        headline: parsed.verdict.headline || '',
        summary: parsed.verdict.summary || '',
      },
      highlights: Array.isArray(parsed.highlights) ? parsed.highlights : [],
      blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
      action_plan: Array.isArray(parsed.action_plan) ? parsed.action_plan : [],
    };
  } catch {
    return null;
  }
}

export function extractVerdictBadge(
  raw: string,
): { badge: string; tone: 'positive' | 'neutral' | 'attention' } | null {
  const v2 = tryParseStructuredReport(raw);
  if (!v2?.verdict.badge) return null;
  return { badge: v2.verdict.badge, tone: v2.verdict.tone };
}

function classifySection(title: string, index: number): ReportSectionKind {
  const low = title.toLowerCase();
  if (low.includes('план') || low.includes('действ') || low.includes('шаг') || low.includes('рекоменд')) {
    return 'action_plan';
  }
  if (low.includes('оценк') || low.includes('вердикт') || low.includes('итог') || index === 1) {
    return 'verdict';
  }
  if (low.includes('калор') || low.includes('стабильн') || low.includes('паттерн')) {
    return 'calories';
  }
  if (low.includes('бжу') || low.includes('белок') || low.includes('макро')) {
    return 'macros';
  }
  if (low.includes('активн') || low.includes('тренир')) {
    return 'activity';
  }
  return 'generic';
}

function stripMarkdownDecorators(s: string): string {
  return s
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/^__|__$/g, '')
    .trim();
}

const HEADING_RE = /^(?:#{1,4}\s*)?(?:\*\*)?(\d+)\.\s+([^\n*]+?)(?:\*\*)?:?\s*$/;
const BULLET_RE = /^(?:[•\-*–—]\s+|\d+\)\s+)(.+)$/;

export function parseReportContent(raw: string): ParsedReportSection[] {
  const normalized = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const sections: ParsedReportSection[] = [];
  let current: ParsedReportSection | null = null;

  const ensureSection = () => {
    if (!current) {
      current = {
        index: sections.length + 1,
        title: '',
        kind: 'generic',
        paragraphs: [],
        bullets: [],
      };
      sections.push(current);
    }
    return current;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch && line.length <= 95 && !line.endsWith('.')) {
      const idx = Number(headingMatch[1]) || sections.length + 1;
      const cleanTitle = stripMarkdownDecorators(headingMatch[2]);
      current = {
        index: idx,
        title: cleanTitle,
        kind: classifySection(cleanTitle, idx),
        paragraphs: [],
        bullets: [],
      };
      sections.push(current);
      continue;
    }

    if (/^#{1,4}\s+/.test(line) && line.length <= 95) {
      const idx = sections.length + 1;
      const cleanTitle = stripMarkdownDecorators(line);
      current = {
        index: idx,
        title: cleanTitle,
        kind: classifySection(cleanTitle, idx),
        paragraphs: [],
        bullets: [],
      };
      sections.push(current);
      continue;
    }

    const bulletMatch = line.match(BULLET_RE);
    if (bulletMatch) {
      ensureSection().bullets.push(bulletMatch[1].trim());
      continue;
    }

    ensureSection().paragraphs.push(line);
  }

  return sections.filter((s) => s.title || s.paragraphs.length > 0 || s.bullets.length > 0);
}

export function extractVerdictExcerpt(raw: string, maxLen = 135): string {
  const v2 = tryParseStructuredReport(raw);
  if (v2) {
    const text = [v2.verdict.headline, v2.verdict.summary].filter(Boolean).join(' — ');
    if (text.length <= maxLen) return text;
    return `${text.slice(0, maxLen).trimEnd()}…`;
  }
  const sections = parseReportContent(raw);
  const firstText =
    sections[0]?.paragraphs[0] ||
    sections[0]?.bullets[0] ||
    raw.replace(/\s+/g, ' ').trim();
  const plain = firstText.replace(/\*\*(.*?)\*\*/g, '$1').replace(/[*_`#]/g, '').trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen).trimEnd()}…`;
}

export function splitInlineBold(text: string): Array<{ text: string; bold: boolean }> {
  const parts: Array<{ text: string; bold: boolean }> = [];
  const regex = /\*\*(.+?)\*\*/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push({ text: text.slice(lastIdx, match.index), bold: false });
    }
    parts.push({ text: match[1], bold: true });
    lastIdx = regex.lastIndex;
  }
  if (lastIdx < text.length) {
    parts.push({ text: text.slice(lastIdx), bold: false });
  }
  return parts.length > 0 ? parts : [{ text, bold: false }];
}
