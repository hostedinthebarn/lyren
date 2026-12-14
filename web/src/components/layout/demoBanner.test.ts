// The demo banner (DemoBanner): its text with the reset interval, and nothing at all when demo mode is off.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DemoBanner } from './DemoBanner';

describe('demo banner', () => {
  it('says the data resets and asks for no personal information', () => {
    const html = renderToStaticMarkup(createElement(DemoBanner, { demo: { email: 'a@b.c', password: 'x', token: 't', resetMinutes: 60 } }));
    expect(html).toContain('role="status"');
    expect(html).toContain('Demo data, resets every hour');
    expect(html).toContain('personal information');
  });

  it('follows the configured interval', () => {
    const html = renderToStaticMarkup(createElement(DemoBanner, { demo: { email: 'a@b.c', password: 'x', token: 't', resetMinutes: 30 } }));
    expect(html).toContain('resets every 30 minutes');
  });

  it('is absent when demo mode is off', () => {
    expect(renderToStaticMarkup(createElement(DemoBanner, { demo: undefined }))).toBe('');
  });
});
