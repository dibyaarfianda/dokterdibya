/**
 * iPhone (Dynamic Island, rounded corners, home indicator): the installed
 * staff PWA uses status bar style "black-translucent", so the page is drawn
 * under the status bar. env(safe-area-inset-*) only has a value when the
 * viewport opts in with viewport-fit=cover, and every fixed bar of the mobile
 * shell must keep its content out of those areas. On Android and desktop the
 * insets are 0, so these rules change nothing there.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const html = read('public', 'index-adminlte.html');
const mobileCss = read('public', 'styles', 'mobile-responsive.css');
const scCss = read('public', 'styles', 'sunday-clinic-pwa.css');

/** Every declaration block whose selector list contains `selector` exactly. */
function blocksFor(css, selector) {
    const blocks = [];
    const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let match;
    while ((match = re.exec(source))) {
        const selectors = match[1].split(',').map(s => s.trim());
        if (selectors.includes(selector)) blocks.push(match[2]);
    }
    return blocks;
}

function declaration(css, selector, property) {
    const values = blocksFor(css, selector)
        .map(body => {
            const m = body.match(new RegExp(`(?:^|;|\\s)${property}\\s*:\\s*([^;]+)`));
            return m ? m[1].trim() : null;
        })
        .filter(Boolean);
    return values[values.length - 1] || '';
}

const SHELL_HEADER = 'body.mobile-app-mode:not(.sunday-clinic-embedded-active) .main-header.navbar';
const SHELL_CONTENT = 'body.mobile-app-mode:not(.sunday-clinic-embedded-active) .content-wrapper';
const SC_HEADER = 'body.mobile-app-mode.sunday-clinic-embedded-active .main-header';
const SC_CONTENT = 'body.mobile-app-mode.sunday-clinic-embedded-active .content-wrapper';
const SC_NAV = 'body.mobile-app-mode.sunday-clinic-embedded-active .sc-staff-section-nav';
const SC_HISTORY = 'body.mobile-app-mode.sunday-clinic-embedded-active .patient-history-sidebar';

describe('staff PWA keeps content inside the iPhone safe area', () => {
    test('viewport opts in to safe-area insets', () => {
        const meta = html.match(/<meta name="viewport" content="([^"]+)"/);
        expect(meta).not.toBeNull();
        expect(meta[1]).toContain('viewport-fit=cover');
        expect(html).toContain('apple-mobile-web-app-status-bar-style" content="black-translucent"');
    });

    test('shell header sits below the status bar and clears the rounded corners', () => {
        expect(declaration(mobileCss, SHELL_HEADER, 'height')).toContain('safe-area-inset-top');
        expect(declaration(mobileCss, SHELL_HEADER, 'min-height')).toContain('safe-area-inset-top');
        const padding = declaration(mobileCss, SHELL_HEADER, 'padding');
        expect(padding).toContain('safe-area-inset-top');
        expect(padding).toContain('safe-area-inset-left');
        expect(padding).toContain('safe-area-inset-right');
        expect(declaration(mobileCss, SHELL_CONTENT, 'padding-top')).toContain('safe-area-inset-top');
        expect(declaration(mobileCss, 'body.mobile-app-mode .content-wrapper', 'padding-top'))
            .toContain('safe-area-inset-top');
    });

    test('bottom action bar and sheets clear the corners and the home indicator', () => {
        for (const selector of ['#mobile-action-bar', 'body.mobile-app-mode #mobile-action-bar']) {
            expect(declaration(mobileCss, selector, 'padding-left')).toContain('safe-area-inset-left');
            expect(declaration(mobileCss, selector, 'padding-right')).toContain('safe-area-inset-right');
            expect(declaration(mobileCss, selector, 'padding-bottom')).toContain('safe-area-inset-bottom');
        }
        expect(declaration(mobileCss, 'body.mobile-app-mode #mobile-more-menu .mobile-menu-content', 'padding-bottom'))
            .toContain('safe-area-inset-bottom');
    });

    test('embedded Private Clinic header, content, section nav and history panel use the insets', () => {
        expect(declaration(scCss, SC_HEADER, 'height')).toContain('safe-area-inset-top');
        expect(declaration(scCss, SC_HEADER, 'min-height')).toContain('safe-area-inset-top');
        expect(declaration(scCss, SC_HEADER, 'max-height')).toContain('safe-area-inset-top');
        const padding = declaration(scCss, SC_HEADER, 'padding');
        expect(padding).toContain('safe-area-inset-top');
        expect(padding).toContain('safe-area-inset-left');
        expect(padding).toContain('safe-area-inset-right');
        expect(declaration(scCss, SC_CONTENT, 'padding-top')).toContain('safe-area-inset-top');
        const navPadding = declaration(scCss, SC_NAV, 'padding');
        expect(navPadding).toContain('safe-area-inset-left');
        expect(navPadding).toContain('safe-area-inset-right');
        expect(navPadding).toContain('safe-area-inset-bottom');
        expect(declaration(scCss, SC_HISTORY, 'padding-top')).toContain('safe-area-inset-top');
    });
});
