import {
  htmlToMarkdown,
  markdownToHtml,
  normalizeHtml,
  richTextBlocks,
} from '../../src/features/rich-text/convert';

const MAP_HTML =
  '<div data-iris-map="" data-lat="48.85661" data-lon="2.35222" data-zoom="16" ' +
  'data-label="Studio Iris" data-address="12 rue de la Paix, 75002 Paris"></div>';
const MAP_MD =
  '::map{lat=48.85661 lon=2.35222 zoom=16 label="Studio Iris" ' +
  'address="12 rue de la Paix, 75002 Paris"}';

describe('map directive', () => {
  it('converts HTML to the directive and back', () => {
    expect(htmlToMarkdown(MAP_HTML)).toBe(MAP_MD);
    expect(markdownToHtml(MAP_MD)).toBe(MAP_HTML);
  });

  it('round-trips between paragraphs and keeps the block order', () => {
    const html = `<p>Before</p>${MAP_HTML}<h2>After</h2>`;
    const md = htmlToMarkdown(html);
    expect(md).toBe(`Before\n\n${MAP_MD}\n\n## After`);
    expect(markdownToHtml(md)).toBe(html);
    expect(normalizeHtml(html)).toBe(html);
  });

  it('omits empty label and address', () => {
    const html = '<div data-iris-map="" data-lat="1.5" data-lon="-2" data-zoom="10"></div>';
    expect(htmlToMarkdown(html)).toBe('::map{lat=1.5 lon=-2 zoom=10}');
    expect(markdownToHtml('::map{lat=1.5 lon=-2 zoom=10}')).toBe(html);
  });

  it('escapes quotes and backslashes in both directions', () => {
    const html =
      '<div data-iris-map="" data-lat="1" data-lon="2" data-zoom="12" ' +
      'data-label="The &quot;Iris&quot; \\ studio" data-address="a &amp; b &lt;c&gt;"></div>';
    const md = htmlToMarkdown(html);
    expect(md).toBe(
      '::map{lat=1 lon=2 zoom=12 label="The \\"Iris\\" \\\\ studio" address="a & b <c>"}',
    );
    expect(markdownToHtml(md)).toBe(html);
  });

  it('keeps a closing brace inside a quoted value', () => {
    const md = '::map{lat=1 lon=2 zoom=12 label="a } b"}';
    expect(htmlToMarkdown(markdownToHtml(md))).toBe(md);
  });

  it('exposes the block in the canonical tree', () => {
    expect(richTextBlocks(MAP_HTML)).toEqual([
      {
        t: 'map',
        lat: 48.85661,
        lon: 2.35222,
        zoom: 16,
        label: 'Studio Iris',
        address: '12 rue de la Paix, 75002 Paris',
      },
    ]);
  });

  it.each([
    ['latitude above 90', 'lat=90.5 lon=2 zoom=12'],
    ['latitude below -90', 'lat=-91 lon=2 zoom=12'],
    ['longitude above 180', 'lat=1 lon=180.1 zoom=12'],
    ['longitude below -180', 'lat=1 lon=-181 zoom=12'],
    ['not a number', 'lat=abc lon=2 zoom=12'],
    ['missing longitude', 'lat=1 zoom=12'],
  ])('drops the block when %s', (_name, attrs) => {
    expect(markdownToHtml(`::map{${attrs}}`)).toBe('');
    const html = attrs
      .split(' ')
      .map((pair) => `data-${pair.replace('=', '="')}"`)
      .join(' ');
    expect(normalizeHtml(`<div data-iris-map="" ${html}></div>`)).toBe('');
  });

  it('accepts the bounds', () => {
    expect(markdownToHtml('::map{lat=-90 lon=180 zoom=10}')).toContain('data-lat="-90"');
    expect(markdownToHtml('::map{lat=90 lon=-180 zoom=19}')).toContain('data-zoom="19"');
  });

  it('clamps the zoom to 10..19 and rounds it to an integer', () => {
    expect(markdownToHtml('::map{lat=1 lon=2 zoom=3}')).toContain('data-zoom="10"');
    expect(markdownToHtml('::map{lat=1 lon=2 zoom=25}')).toContain('data-zoom="19"');
    expect(markdownToHtml('::map{lat=1 lon=2 zoom=12.4}')).toContain('data-zoom="12"');
  });

  it('keeps at most six decimals', () => {
    expect(markdownToHtml('::map{lat=1.123456789 lon=2 zoom=12}')).toContain('data-lat="1.123457"');
  });

  it('cuts the label at 80 and the address at 200 characters', () => {
    const html = markdownToHtml(
      `::map{lat=1 lon=2 zoom=12 label="${'l'.repeat(90)}" address="${'a'.repeat(210)}"}`,
    );
    expect(html).toContain(`data-label="${'l'.repeat(80)}"`);
    expect(html).toContain(`data-address="${'a'.repeat(200)}"`);
  });

  it('treats a malformed directive as plain text', () => {
    expect(markdownToHtml('::map{lat=1')).toBe('<p>::map{lat=1</p>');
  });

  it('survives a list before and after', () => {
    const md = `- one\n\n${MAP_MD}\n\n- two`;
    expect(htmlToMarkdown(markdownToHtml(md))).toBe(md);
  });
});

describe('map-like text', () => {
  it('keeps a paragraph that looks like a directive as text', () => {
    const html = '<p>::map{lat=1 lon=2 zoom=12}</p>';
    expect(markdownToHtml(htmlToMarkdown(html))).toBe(html);
  });
});
