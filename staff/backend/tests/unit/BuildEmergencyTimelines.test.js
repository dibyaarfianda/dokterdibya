'use strict';

const { parseArgs, pickForReview, reportHtml, reportPath } = require('../../scripts/build-emergency-timelines');

test('sends nothing unless told to, and then needs exactly one target', () => {
    expect(parseArgs([]).send).toBe(false);
    expect(parseArgs(['--review', '20']).send).toBe(false);
    expect(parseArgs(['--send', '--review', '20'])).toMatchObject({ send: true, review: 20, all: false });
    expect(() => parseArgs(['--send'])).toThrow();
    expect(() => parseArgs(['--send', '--all', '--review', '5'])).toThrow();
    expect(() => parseArgs(['--send', '--review', 'x'])).toThrow();
});

test('the review takes the longest histories and the newest patients, nobody twice', () => {
    const rows = [1, 9, 1, 7, 2, 1].map((visits, i) => ({ patient_id: `A${i}`, visits }));
    expect(pickForReview(rows, 4)).toEqual(['A1', 'A3', 'A0', 'A2']);
    expect(pickForReview(rows, 50)).toHaveLength(6);
});

test('the report escapes record text and never lands in a web folder or in git', () => {
    const html = reportHtml([{ id: 'P1', input: '<script>x</script>', timeline: null }]);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('P1');
    expect(() => reportPath('/var/www/dokterdibya/public/a.html')).toThrow();
    expect(() => reportPath(__filename)).toThrow();
    expect(reportPath('/root/x/a.html')).toBe('/root/x/a.html');
});
