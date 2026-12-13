const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Minimal branded layout. Content is plain text paragraphs, escaped. */
export function renderEmail(opts: { title: string; paragraphs: string[]; cta?: { label: string; url: string }; code?: string }) {
  const body = opts.paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.55;color:#334155">${esc(p)}</p>`).join('');
  const code = opts.code
    ? `<div style="font-size:30px;letter-spacing:8px;font-weight:700;color:#0f172a;margin:18px 0">${esc(opts.code)}</div>`
    : '';
  const cta = opts.cta
    ? `<a href="${esc(opts.cta.url)}" style="display:inline-block;background:#2ea3f2;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600">${esc(opts.cta.label)}</a>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f5f8fb;font-family:Inter,Arial,sans-serif">
<div style="max-width:520px;margin:24px auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e6edf3">
<div style="font-weight:700;font-size:18px;color:#0f172a;margin-bottom:18px">PaySplit</div>
<h1 style="font-size:20px;margin:0 0 14px;color:#0f172a">${esc(opts.title)}</h1>${body}${code}${cta}
<p style="margin:24px 0 0;font-size:12px;color:#94a3b8">You are receiving this because you have a PaySplit account.</p>
</div></body></html>`;
  const text = [opts.title, '', ...opts.paragraphs, opts.code ? `Code: ${opts.code}` : '', opts.cta ? `${opts.cta.label}: ${opts.cta.url}` : '']
    .filter((l) => l !== undefined)
    .join('\n');
  return { html, text };
}
