(function () {
    'use strict';

    // Guided tour (coach marks) for the patient portal: the page dims, one real button gets a ring and
    // a short bubble says what to tap ("Lanjut" / "Lewati", "2 dari 5"). Plain script: window.GuidedTour.
    // The staff panel has the same core in staff/public/scripts/shell/guided-tour.js (ES module).

    if (window.GuidedTour) return;

    // --- guided tour core (keep identical in both copies) ---
    function createGuidedTour(win) {
        var doc = win.document;
        // Above AdminLTE modals (1050), the portal bill modal (10050) and its toast (10060).
        var Z_INDEX = 10070;
        var ID_PATTERN = /^[a-z0-9-]{1,40}$/;
        var current = null;
        var frame = 0;

        function wasSeen(tourId) {
            try { return win.localStorage.getItem('tour:' + tourId) === '1'; } catch (error) { return false; }
        }

        function markSeen(tourId) {
            try { win.localStorage.setItem('tour:' + tourId, '1'); } catch (error) { /* shown again next time */ }
        }

        function isVisible(node) {
            if (!node || node.isConnected === false || typeof node.getBoundingClientRect !== 'function') return false;
            var rect = node.getBoundingClientRect();
            if (!(rect.width > 0 && rect.height > 0)) return false;
            var style = win.getComputedStyle ? win.getComputedStyle(node) : null;
            return !style || (style.visibility !== 'hidden' && style.display !== 'none');
        }

        function targetsOf(step) {
            var nodes;
            try { nodes = Array.prototype.slice.call(doc.querySelectorAll(step.selector)); } catch (error) { return []; }
            return nodes.filter(isVisible);
        }

        function visibleSteps(steps) {
            return (Array.isArray(steps) ? steps : []).filter(function (step) {
                return Boolean(step) && typeof step.selector === 'string' && typeof step.text === 'string' &&
                    targetsOf(step).length > 0;
            });
        }

        function ensureStyle() {
            if (doc.getElementById('gt-style')) return;
            var style = doc.createElement('style');
            style.id = 'gt-style';
            style.textContent = [
                '.gt-layer{position:fixed;top:0;right:0;bottom:0;left:0;z-index:' + Z_INDEX + ';background:transparent}',
                '.gt-ring{position:fixed;z-index:' + (Z_INDEX + 1) + ';border-radius:10px;pointer-events:none;box-shadow:0 0 0 3px #ffffff,0 0 0 6px #f59e0b,0 0 0 9999px rgba(17,17,17,.6)}',
                '.gt-bubble{position:fixed;z-index:' + (Z_INDEX + 2) + ';box-sizing:border-box;width:300px;padding:14px;border-radius:12px;background:#ffffff !important;color:#111111 !important;box-shadow:0 8px 28px rgba(0,0,0,.3);font-family:inherit;font-size:14px;line-height:1.5;text-align:left}',
                '.gt-bubble .gt-text{margin:0 0 12px !important;padding:0 !important;color:#111111 !important;font-size:14px !important;line-height:1.5 !important}',
                '.gt-bubble .gt-foot{display:flex;align-items:center;gap:8px}',
                '.gt-bubble .gt-count{flex:1 1 auto;font-size:12px !important;color:rgba(17,17,17,.6) !important}',
                '.gt-bubble .gt-btn{flex:0 0 auto;width:auto !important;margin:0 !important;padding:8px 14px !important;border-radius:8px !important;font:inherit;font-size:13px !important;font-weight:600;line-height:1.2 !important;cursor:pointer;border:1px solid rgba(17,17,17,.18) !important;background:#ffffff !important;color:#111111 !important}',
                '.gt-bubble .gt-btn.gt-next{background:#111111 !important;border-color:#111111 !important;color:#ffffff !important}',
                '.gt-link{display:block;width:auto !important;margin:12px auto 0 !important;padding:6px 8px !important;border:0 !important;background:transparent !important;box-shadow:none !important;color:rgba(17,17,17,.6) !important;font:inherit;font-size:12px !important;text-decoration:underline;cursor:pointer}'
            ].join('\n');
            (doc.head || doc.body).appendChild(style);
        }

        function clamp(value, min, max) {
            return Math.max(min, Math.min(value, max));
        }

        function unionRect(nodes) {
            var box = null;
            nodes.forEach(function (node) {
                var rect = node.getBoundingClientRect();
                if (!box) box = { top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right };
                else {
                    box.top = Math.min(box.top, rect.top);
                    box.left = Math.min(box.left, rect.left);
                    box.bottom = Math.max(box.bottom, rect.bottom);
                    box.right = Math.max(box.right, rect.right);
                }
            });
            return box;
        }

        // Ring and bubble are position:fixed inside the page. When the page is CSS-zoomed
        // (staff "browser-zoom-80"), their lengths are zoomed too: measure that scale on the ring.
        function fixedScale() {
            var style = current.ring.style;
            style.top = '0px';
            style.left = '0px';
            style.width = '100px';
            style.height = '100px';
            var width = current.ring.getBoundingClientRect().width;
            return width > 0 ? width / 100 : 1;
        }

        function place() {
            frame = 0;
            if (!current) return;
            var targets = targetsOf(current.steps[current.index]);
            if (!targets.length) {
                show(current.index + 1);
                return;
            }
            var box = unionRect(targets);
            var scale = fixedScale();
            var viewWidth = win.innerWidth || doc.documentElement.clientWidth;
            var viewHeight = win.innerHeight || doc.documentElement.clientHeight;
            var top = clamp(box.top - 6, 4, viewHeight - 12);
            var left = clamp(box.left - 6, 4, viewWidth - 12);
            var bottom = clamp(box.bottom + 6, top + 8, viewHeight - 4);
            var right = clamp(box.right + 6, left + 8, viewWidth - 4);
            var ring = current.ring.style;
            ring.top = (top / scale) + 'px';
            ring.left = (left / scale) + 'px';
            ring.width = ((right - left) / scale) + 'px';
            ring.height = ((bottom - top) / scale) + 'px';
            var bubble = current.bubble;
            var width = Math.min(300 * scale, viewWidth - 24);
            bubble.style.width = (width / scale) + 'px';
            var height = bubble.getBoundingClientRect().height || 120;
            var bubbleTop;
            if (viewHeight - bottom >= height + 20) bubbleTop = bottom + 10;
            else if (top >= height + 20) bubbleTop = top - height - 10;
            else bubbleTop = viewHeight - height - 12;
            bubble.style.top = (clamp(bubbleTop, 12, Math.max(12, viewHeight - height - 12)) / scale) + 'px';
            bubble.style.left = (clamp((left + right) / 2 - width / 2, 12, Math.max(12, viewWidth - width - 12)) / scale) + 'px';
        }

        function schedule() {
            if (!current || frame) return;
            frame = win.requestAnimationFrame ? win.requestAnimationFrame(place) : win.setTimeout(place, 16);
        }

        function show(index) {
            if (!current) return;
            while (index < current.steps.length && !targetsOf(current.steps[index]).length) index += 1;
            if (index >= current.steps.length) {
                close();
                return;
            }
            current.index = index;
            var first = targetsOf(current.steps[index])[0];
            try { first.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (error) { /* older browsers */ }
            current.text.textContent = current.steps[index].text;
            current.count.textContent = (index + 1) + ' dari ' + current.steps.length;
            place();
            schedule();
            try { current.next.focus({ preventScroll: true }); } catch (error) { current.next.focus(); }
        }

        function button(className, label) {
            var node = doc.createElement('button');
            node.type = 'button';
            node.className = 'gt-btn ' + className;
            node.textContent = label;
            return node;
        }

        function open(tourId, steps) {
            ensureStyle();
            var layer = doc.createElement('div');
            layer.className = 'gt-layer';
            var ring = doc.createElement('div');
            ring.className = 'gt-ring';
            ring.setAttribute('aria-hidden', 'true');
            var bubble = doc.createElement('div');
            bubble.className = 'gt-bubble';
            bubble.setAttribute('role', 'dialog');
            bubble.setAttribute('aria-modal', 'true');
            bubble.setAttribute('aria-live', 'polite');
            bubble.setAttribute('aria-label', 'Panduan');
            var text = doc.createElement('p');
            text.className = 'gt-text';
            var foot = doc.createElement('div');
            foot.className = 'gt-foot';
            var count = doc.createElement('span');
            count.className = 'gt-count';
            var skip = button('gt-skip', 'Lewati');
            var next = button('gt-next', 'Lanjut');
            foot.appendChild(count);
            foot.appendChild(skip);
            foot.appendChild(next);
            bubble.appendChild(text);
            bubble.appendChild(foot);
            layer.addEventListener('click', function (event) { event.preventDefault(); event.stopPropagation(); });
            skip.addEventListener('click', function (event) { event.stopPropagation(); close(); });
            next.addEventListener('click', function (event) {
                event.stopPropagation();
                if (current) show(current.index + 1);
            });
            // Page CSS may animate every element (the portal sets transition-duration with !important);
            // the tour must move instantly, or the scale probe in place() reads a half-moved ring.
            [layer, ring, bubble].forEach(function (node) {
                if (!node.style || typeof node.style.setProperty !== 'function') return;
                node.style.setProperty('transition', 'none', 'important');
                node.style.setProperty('animation', 'none', 'important');
            });
            doc.body.appendChild(layer);
            doc.body.appendChild(ring);
            doc.body.appendChild(bubble);
            current = {
                id: tourId, steps: steps, index: 0, layer: layer, ring: ring, bubble: bubble,
                text: text, count: count, skip: skip, next: next, lastFocus: doc.activeElement
            };
            win.addEventListener('resize', schedule);
            win.addEventListener('scroll', schedule, true);
            // The highlighted area can grow after render (a QR drawn later): follow it.
            current.timer = win.setInterval ? win.setInterval(schedule, 300) : 0;
            show(0);
        }

        function close() {
            if (!current) return;
            var closing = current;
            current = null;
            win.removeEventListener('resize', schedule);
            win.removeEventListener('scroll', schedule, true);
            if (closing.timer && win.clearInterval) win.clearInterval(closing.timer);
            [closing.layer, closing.ring, closing.bubble].forEach(function (node) {
                if (node.parentNode) node.parentNode.removeChild(node);
            });
            var focus = closing.lastFocus;
            if (focus && focus.isConnected !== false && typeof focus.focus === 'function') {
                try { focus.focus({ preventScroll: true }); } catch (error) { /* focus is best effort */ }
            }
        }

        // Escape closes only the tour (window capture runs before any modal's own handler); Tab stays in the bubble.
        function onKeydown(event) {
            if (!current) return;
            if (event.key === 'Escape' || event.key === 'Esc') {
                event.preventDefault();
                event.stopPropagation();
                if (event.stopImmediatePropagation) event.stopImmediatePropagation();
                close();
            } else if (event.key === 'Tab') {
                event.preventDefault();
                event.stopPropagation();
                (doc.activeElement === current.next ? current.skip : current.next).focus();
            }
        }

        // steps: [{ selector, text }]. Shown once per tourId (localStorage 'tour:<id>'), unless force.
        // Steps whose element is missing or hidden are skipped; with no visible step nothing happens.
        function start(tourId, steps, options) {
            try {
                var force = Boolean(options && options.force);
                if (!ID_PATTERN.test(String(tourId || ''))) return false;
                if (current) {
                    if (!force) return false;
                    close();
                }
                if (!force && wasSeen(tourId)) return false;
                var list = visibleSteps(steps);
                if (!list.length) return false;
                markSeen(tourId);
                open(tourId, list);
                return true;
            } catch (error) {
                close();
                return false;
            }
        }

        // A small "Lihat panduan" button in container that replays the tour (steps may be a function).
        function link(container, tourId, steps) {
            if (!container || typeof container.appendChild !== 'function') return null;
            var old = container.querySelector('.gt-link[data-tour-link="' + String(tourId).replace(/[^a-z0-9-]/g, '') + '"]');
            if (old && old.parentNode) old.parentNode.removeChild(old);
            ensureStyle();
            var node = doc.createElement('button');
            node.type = 'button';
            node.className = 'gt-link';
            node.setAttribute('data-tour-link', tourId);
            node.textContent = 'Lihat panduan';
            node.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                start(tourId, typeof steps === 'function' ? steps() : steps, { force: true });
            });
            container.appendChild(node);
            return node;
        }

        win.addEventListener('keydown', onKeydown, true);

        return {
            start: start,
            link: link,
            close: close,
            isOpen: function () { return Boolean(current); }
        };
    }
    // --- end guided tour core ---

    window.GuidedTour = Object.freeze(createGuidedTour(window));
})();
