// The stock ask's answer card (spec 2026-12-04 §5.3): the assistant ends with one ```json block. Only
// its fields are shown — the text came from an AI that read web pages, so nothing in it is trusted:
// at most 3 reasons and 5 news items, links only if https, a symbol only if it looks like a ticker.
export interface Answer {
  lead: string;
  reasons: string[];
  news: { title: string; source: string; at: string; url: string }[];
  symbol?: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function parseAnswer(text: string): { body: string; card: Answer | null } {
  const fences = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  const last = fences.at(-1);
  if (!last) return { body: text.trim(), card: null };
  let o: Record<string, unknown>;
  try { o = JSON.parse(last[1]); } catch { return { body: text.trim(), card: null }; }
  const lead = str(o?.lead);
  if (!lead) return { body: text.trim(), card: null };
  const reasons = (Array.isArray(o.reasons) ? o.reasons : []).map(str).filter(Boolean).slice(0, 3);
  const news = (Array.isArray(o.news) ? o.news : [])
    .map((n: Record<string, unknown>) => ({ title: str(n?.title), source: str(n?.source), at: str(n?.at), url: str(n?.url) }))
    .filter((n) => n.title && /^https:\/\//.test(n.url))
    .slice(0, 5);
  const sym = str(o.symbol).toUpperCase();
  return {
    body: text.slice(0, last.index).trim(),
    card: { lead, reasons, news, ...(/^[A-Z.]{1,10}$/.test(sym) ? { symbol: sym } : {}) },
  };
}
