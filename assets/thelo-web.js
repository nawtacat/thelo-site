/* ===========================================================================
   thelo — desktop layer, script half.

   Loaded at the end of every ported page. Companion to thelo-web.css.

   Design rule, same as the iOS port: the pages under /sdashboard/, /learn/ and
   /scan/ are produced from the Android assets by tools/port-from-app.sh and are
   never hand-edited. Anything the web needs on top lives here.

   Deliberately small. The heavy lifting — mouse drawing, the desktop capture
   canvas, answer checking — is already in the app; it was only ever gated behind
   the phone build's hardcoded isMobileMode, which the port script rewrites.
   =========================================================================== */
(function () {
    'use strict';

    var isDesktop = window.matchMedia('(pointer: fine)').matches && window.innerWidth >= 900;
    var page = document.body ? (document.body.getAttribute('data-thelo-page') || '') : '';

    /* Identify the page for CSS and for the hint below. */
    var path = window.location.pathname;
    if (!page) {
        if (path.indexOf('/learn') === 0) page = 'lesson';
        else if (path.indexOf('/scan') === 0) page = 'scan';
        else page = 'dashboard';
    }
    document.documentElement.setAttribute('data-thelo-page', page);
    document.documentElement.setAttribute('data-thelo-pointer', isDesktop ? 'fine' : 'coarse');

    if (!isDesktop) return;   // phones get the app exactly as it ships

    /* --- 1. Title ---------------------------------------------------------
       The app pages are all called "thelo", which is fine in a task switcher on
       a phone and useless across a dozen browser tabs. */
    var titles = {
        lesson:    'Lesson · thelo',
        scan:      'Scan a problem · thelo',
        dashboard: 'My lessons · thelo'
    };
    if (titles[page] && (document.title === 'thelo' || !document.title)) {
        document.title = titles[page];
    }

    /* --- 2. Scan is upload-only on the web --------------------------------
       On a phone "Take photo" means the rear camera pointed at a worksheet. A
       desktop either has no camera or has one pointed at the student's face, so
       that button can only disappoint. thelo-web.css hides it; here the gallery
       button is promoted to primary and the copy stops talking about cameras.

       The page rewrites these strings itself whenever the language changes, so
       the text is re-applied through an observer rather than set once. */
    if (page === 'scan') {
        var COPY = {
            'cap-title':   { en: 'Upload a photo of a problem', hy: 'Վերբեռնեք խնդրի լուսանկարը' },
            'lbl-gallery': { en: 'Choose an image',             hy: 'Ընտրել նկար' }
        };
        var ARMENIAN = /[԰-֏]/;

        var applyCopy = function () {
            Object.keys(COPY).forEach(function (id) {
                var el = document.getElementById(id);
                if (!el) return;
                var current = el.textContent || '';
                var lang = ARMENIAN.test(current) ? 'hy' : 'en';
                var wanted = COPY[id][lang];
                if (current.trim() !== wanted) el.textContent = wanted;
            });

        };

        document.addEventListener('DOMContentLoaded', function () {
            applyCopy();
            var targets = Object.keys(COPY)
                .map(function (id) { return document.getElementById(id); })
                .filter(Boolean);
            if (!targets.length) return;

            var observer = new MutationObserver(function () {
                // Re-entrant: our own writes trigger this. applyCopy() is a no-op
                // once the text already matches, so it settles after one pass.
                applyCopy();
            });
            targets.forEach(function (el) {
                observer.observe(el, { childList: true, characterData: true, subtree: true });
            });
        });
    }

    /* --- 3. First-run hint for mouse drawing ------------------------------
       Writing maths with a mouse is not obvious, and the whole reason this page
       exists on the web is that students turned out to be fine with it. One
       gentle nudge the first time, then never again. */
    if (page === 'lesson') {
        // v2: the hint now also says how to move the board, so it shows once more.
        var STORAGE_KEY = 'thelo.web.mouseHintSeen.v2';
        var alreadySeen = false;
        try { alreadySeen = window.localStorage.getItem(STORAGE_KEY) === '1'; } catch (e) { alreadySeen = true; }

        if (!alreadySeen) {
            document.addEventListener('DOMContentLoaded', function () {
                var hint = document.createElement('div');
                hint.id = 'thelo-mouse-hint';

                // The lesson's language is in its file name (FIVE-EN/..., SEVEN-RU/...;
                // Armenian folders have no suffix).
                var file = new URLSearchParams(window.location.search).get('lessonFile') || '';
                var lang = /-EN\//i.test(file) ? 'en' : (/-RU\//i.test(file) ? 'ru' : 'hy');
                var HINT = {
                    en: ['Hold the left mouse button to write. Scroll, or drag with the right button, to move the board.', 'Got it'],
                    hy: ['Գրելու համար սեղմած պահիր մկնիկի ձախ կոճակը։ Գրատախտակը տեղաշարժելու համար պտտիր անիվը կամ քաշիր աջ կոճակով։', 'Պարզ է'],
                    ru: ['Чтобы писать, держи левую кнопку мыши. Чтобы двигать доску, крути колесо или тяни правой кнопкой.', 'Понятно']
                }[lang];

                var label = document.createElement('span');
                label.textContent = HINT[0];

                var dismiss = document.createElement('button');
                dismiss.type = 'button';
                dismiss.textContent = HINT[1];

                hint.appendChild(label);
                hint.appendChild(dismiss);
                document.body.appendChild(hint);

                var hide = function () {
                    hint.classList.remove('visible');
                    try { window.localStorage.setItem(STORAGE_KEY, '1'); } catch (e) { /* private mode */ }
                    setTimeout(function () {
                        if (hint.parentNode) hint.parentNode.removeChild(hint);
                    }, 400);
                };

                dismiss.addEventListener('click', hide);
                // Drawing anything is itself proof the student worked it out.
                var board = document.getElementById('board');
                if (board) board.addEventListener('mousedown', hide, { once: true });

                setTimeout(function () { hint.classList.add('visible'); }, 900);
                setTimeout(hide, 12000);
            });
        }
    }

    /* --- 4. Keep the layout honest when the window is resized -------------
       The app decides its pointer mode once at boot. Dragging a window between a
       laptop screen and a monitor, or opening dev tools, can cross the 900px
       line and leave the board wired for the wrong input. Rather than try to
       re-init a page that was never designed to switch, reload — cheap, and the
       lesson resumes at the same stage from the URL. */
    var wasDesktop = isDesktop;
    var resizeTimer = null;
    window.addEventListener('resize', function () {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
            var nowDesktop = window.matchMedia('(pointer: fine)').matches && window.innerWidth >= 900;
            if (nowDesktop !== wasDesktop) {
                wasDesktop = nowDesktop;
                window.location.reload();
            }
        }, 400);
    });
})();
