import { describe, expect, it } from 'vitest';
import { parseAnswer } from './answer';

const block = (o: unknown) => `조사해 봤어요.\n\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``;

describe('parseAnswer', () => {
  it('reads the last json block into a card and keeps the prose as body', () => {
    const r = parseAnswer(block({ lead: '반도체주가 함께 빠졌어요.', reasons: ['a', 'b'], news: [{ title: 't', source: '로이터', at: '3시간 전', url: 'https://x.test/a' }], symbol: 'nvda' }));
    expect(r.body).toBe('조사해 봤어요.');
    expect(r.card).toEqual({ lead: '반도체주가 함께 빠졌어요.', reasons: ['a', 'b'], news: [{ title: 't', source: '로이터', at: '3시간 전', url: 'https://x.test/a' }], symbol: 'NVDA' });
  });

  it('keeps three reasons and five news, drops news without an https link, and a bad symbol', () => {
    const news = [1, 2, 3, 4, 5, 6].map((i) => ({ title: `n${i}`, source: 's', at: '', url: `https://x.test/${i}` }));
    const r = parseAnswer(block({ lead: 'l', reasons: ['1', '2', '3', '4'], news: [{ title: 'bad', source: 's', at: '', url: 'javascript:alert(1)' }, ...news], symbol: 'NV DA;' }));
    expect(r.card!.reasons).toEqual(['1', '2', '3']);
    expect(r.card!.news.map((n) => n.title)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']);
    expect(r.card!.symbol).toBeUndefined();
  });

  it('no block, broken json, or no lead: no card, the whole text as body', () => {
    expect(parseAnswer('그냥 답이에요.')).toEqual({ body: '그냥 답이에요.', card: null });
    expect(parseAnswer('a\n```json\n{oops\n```').card).toBeNull();
    expect(parseAnswer(block({ reasons: ['x'] })).card).toBeNull();
  });
});
