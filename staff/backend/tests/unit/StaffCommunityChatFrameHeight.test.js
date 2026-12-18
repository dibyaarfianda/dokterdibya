const fs = require('fs');
const path = require('path');
const vm = require('vm');

const main = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/main.js'), 'utf8');
const source = main.slice(main.indexOf('function syncCommunityChatFrameHeight()'), main.indexOf('function bindCommunityChatViewportSync()'));

function layout({ zoom = 0.8, height = 720, top = 56, active = true, present = true, visualViewport = true, bottomBar = null } = {}) {
    const properties = new Map();
    const page = {
        offsetHeight: 600,
        getBoundingClientRect: () => ({ top, height: 600 * zoom })
    };
    const window = { innerHeight: height, visualViewport: visualViewport ? { height } : null };
    const document = {
        body: { classList: { contains: () => active } },
        getElementById: id => id === 'community-chat-page'
            ? (present ? page : null)
            : (id === 'mobile-action-bar' && bottomBar ? { getBoundingClientRect: () => bottomBar } : null),
        documentElement: { clientHeight: height, style: { setProperty: (key, value) => properties.set(key, value) } }
    };
    const context = vm.createContext({ window, document });
    vm.runInContext(source, context);
    return { context, window, properties };
}

test.each([
    ['desktop at 80 percent', { zoom: 0.8 }, '830px'],
    ['unscaled tablet', { zoom: 1, top: 72 }, '648px'],
    ['short desktop window', { zoom: 0.8, height: 240 }, '230px'],
    ['fallback without visualViewport', { zoom: 0.8, visualViewport: false }, '830px']
])('%s fills the visible space below the page in layout pixels', (_, options, expected) => {
    const { context, properties } = layout(options);
    context.syncCommunityChatFrameHeight();
    expect(properties.get('--staff-community-chat-height')).toBe(expected);
});

test('a viewport resize updates chat height while retaining the desktop scale', () => {
    const { context, window, properties } = layout();
    context.syncCommunityChatFrameHeight();
    expect(properties.get('--staff-community-chat-height')).toBe('830px');
    window.visualViewport.height = 480;
    context.syncCommunityChatFrameHeight();
    expect(properties.get('--staff-community-chat-height')).toBe('530px');
});

test.each([
    ['mobile bottom menu', { zoom: 1, height: 820, top: 52, bottomBar: { top: 754, height: 66 } }, '702px'],
    ['scaled shell with a visible menu', { zoom: 0.8, bottomBar: { top: 650, height: 70 } }, '742px'],
    ['hidden desktop menu', { bottomBar: { top: 0, height: 0 } }, '830px'],
    ['keyboard viewport ending above the menu', { zoom: 1, height: 460, top: 52, bottomBar: { top: 754, height: 66 } }, '408px']
])('%s keeps the chat within its unobscured viewport', (_, options, expected) => {
    const { context, properties } = layout(options);
    context.syncCommunityChatFrameHeight();
    expect(properties.get('--staff-community-chat-height')).toBe(expected);
});

test.each([{ active: false }, { present: false }])('inactive or absent chat does not change the layout: %j', options => {
    const { context, properties } = layout(options);
    context.syncCommunityChatFrameHeight();
    expect(properties.size).toBe(0);
});

test('the chat height is measured again when the family tab bar appears or disappears', () => {
    const bind = main.slice(main.indexOf('function bindCommunityChatViewportSync()'), main.indexOf('function sendCommunityChatStaffToken('));
    expect(bind).toMatch(/addEventListener\('staff:menu-family-tabs-resized',\s*syncCommunityChatFrameHeight/);
});
