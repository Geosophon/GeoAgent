import { describe, it, expect } from 'vitest';
import { renderMarkdownToSafeHtml } from '../src/lib/utils/markdown';

/**
 * markdown 消毒管线的共享实现契约：命令式控件与 React 面板都走
 * renderMarkdownToSafeHtml，这里固定它的安全行为，防止未来任何一侧
 * 引入净化差异。
 */
describe('renderMarkdownToSafeHtml (shared pipeline)', () => {
  it('renders GFM markdown to HTML', () => {
    const html = renderMarkdownToSafeHtml('# Title\n\n**bold**');
    expect(html).toContain('<h1>');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('strips script injection vectors from model output', () => {
    const html = renderMarkdownToSafeHtml('<script>alert(1)</script>hello');
    expect(html).not.toContain('<script');
    expect(html).toContain('hello');
  });

  it('hardens links against reverse tabnabbing', () => {
    const html = renderMarkdownToSafeHtml('[x](https://example.com)');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('treats empty and undefined-ish input as empty output', () => {
    expect(renderMarkdownToSafeHtml('')).toBe('');
  });

  it('produces byte-identical output across repeated calls (hook idempotence)', () => {
    const input = '[a](https://example.com) and **b**';
    expect(renderMarkdownToSafeHtml(input)).toBe(renderMarkdownToSafeHtml(input));
  });
});
