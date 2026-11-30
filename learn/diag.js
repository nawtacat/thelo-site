/*
 * thelo diagnostics (diag.js). Every app page loads it first, before Firebase.
 *
 * It feeds the testing dashboard (thelo.ink/testing/, staff only):
 *
 *  1. Problems. Script errors, failed promises, console.error calls (the pages log every
 *     failed server call and database write that way) and files that would not load.
 *     Each becomes a short text note in `app_errors`: the message, the page, the lesson
 *     and step, the app version, the device and the screen size. Never the board, never
 *     anything the student typed. Notes that could not be sent (no connection, Firebase
 *     did not load) are kept on the phone and sent on the next page.
 *  2. Leaving a lesson before its end. The lesson page cannot write while it is closing,
 *     so it is noted here on the phone and recorded (`lesson_abandoned` in
 *     analytics_events) on the next page that opens.
 *  3. Which app and device a student uses: one `app_open` event a day.
 *
 * Pages with the Firebase "compat" SDK (lesson, scan, compete, jump tests) need nothing
 * more: this file finds `window.firebase`. home.html (modular SDK) hands over its own
 * connection with theloDiag.setWriter(...).
 *
 * Nothing here may ever break a page: every step is wrapped, and it writes at most
 * MAX_NOTES notes per page.
 */
(function () {
    'use strict';
    if (window.theloDiag) return;

    // Bump with a release of the pages, so the dashboard can tell builds apart.
    var WEB_BUILD = '2026.11.30';
    var MAX_NOTES = 15;
    var KEEP_KEY = 'thelo.diag.unsent';
    var LESSON_KEY = 'thelo.diag.lesson';
    var OPEN_KEY = 'thelo.diag.appOpen';

    var PAGE_NAMES = { learn: 'lesson', sdashboard: 'home', jump: 'jumptest', '': 'home', index: 'home' };
    var page = (function () {
        var parts = location.pathname.split('/').filter(Boolean);
        var last = (parts.pop() || '').replace(/\.html$/, '');
        if (last === 'index') last = (parts.pop() || '');
        return PAGE_NAMES[last] || last || 'home';
    })();

    var platform = location.protocol === 'file:' ? 'android'
        : location.protocol === 'thelo-asset:' ? 'ios' : 'web';
    var ua = String(navigator.userAgent || '');
    var appMatch = ua.match(/thelo-(?:android|ios)\/(\S+)/);
    var appVersion = appMatch ? appMatch[1] : '';

    var params = new URLSearchParams(location.search);
    var lessonFile = params.get('lessonFile') || '';
    var lessonMode = params.get('review') === '1' ? 'review'
        : params.get('tutorial') === '1' ? 'tutorial' : 'lesson';
    var stageIndex = null;

    function cut(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
    function screenSize() {
        try { return Math.round(innerWidth) + 'x' + Math.round(innerHeight) + '@' + (Math.round((devicePixelRatio || 1) * 100) / 100); }
        catch (e) { return ''; }
    }
    function lang() {
        try { return cut(document.documentElement.lang || localStorage.getItem('thelo_lang') || navigator.language || '', 10); }
        catch (e) { return ''; }
    }
    function readJSON(key, fallback) {
        try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
    }
    function writeJSON(key, value) {
        try {
            if (value == null) localStorage.removeItem(key);
            else localStorage.setItem(key, JSON.stringify(value));
        } catch (e) { /* storage full or blocked */ }
    }

    // ---------------------------------------------------------------- notes
    var queue = [];
    var seen = {};
    var made = 0;
    var writer = null;
    var authKnown = false;
    var flushing = false;
    var flushTimer = null;

    // Noise that says nothing about thelo: browser extensions, cross-origin "Script error."
    // with no detail, and the resize-observer warning every browser prints.
    function ignorable(message, source) {
        return !message
            || /^Script error\.?$/i.test(message)
            || /ResizeObserver loop/i.test(message)
            || /(chrome|moz|safari)-extension:\/\//i.test(String(source || '') + ' ' + message)
            || /app_errors/.test(message);  // our own sending, never report it again
    }

    function note(kind, message, source) {
        try {
            message = cut(message, 600);
            source = cut(source || '', 400);
            if (ignorable(message, source)) return;
            var key = kind + '|' + message;
            if (seen[key]) { seen[key].count++; return; }
            if (made >= MAX_NOTES) return;
            made++;
            var n = {
                kind: kind, message: message, source: source, page: page,
                lessonFile: cut(lessonFile, 300), stage: stageIndex,
                platform: platform, app: cut(appVersion, 40), build: WEB_BUILD,
                ua: cut(ua, 300), screen: screenSize(), lang: lang(),
                online: navigator.onLine !== false, count: 1, late: false
            };
            seen[key] = n;
            queue.push(n);
            scheduleFlush(1500);
        } catch (e) { /* never */ }
    }

    function describe(x) {
        if (x == null) return String(x);
        if (x instanceof Error || (x && x.message && x.name)) {
            var code = x.code ? ' [' + x.code + ']' : '';
            return (x.name || 'Error') + code + ': ' + x.message;
        }
        if (typeof x === 'object') {
            try { return JSON.stringify(x).slice(0, 300); } catch (e) { return Object.prototype.toString.call(x); }
        }
        return String(x);
    }
    function stackTop(x) {
        try {
            var lines = String((x && x.stack) || '').split('\n').map(function (l) { return l.trim(); });
            for (var i = 0; i < lines.length; i++) if (/:\d+:\d+/.test(lines[i])) return lines[i];
        } catch (e) { }
        return '';
    }

    window.addEventListener('error', function (ev) {
        try {
            var t = ev && ev.target;
            if (t && t !== window && (t.src || t.href)) {
                // A script, stylesheet, picture or sound that did not load.
                var what = { IMG: 'picture', SCRIPT: 'script', LINK: 'stylesheet', AUDIO: 'sound', VIDEO: 'video', SOURCE: 'sound' }[t.tagName] || 'file';
                note('resource', 'Could not load a ' + what, t.src || t.href);
                return;
            }
            var where = ev.filename ? ev.filename + ':' + ev.lineno + ':' + ev.colno : stackTop(ev.error);
            note('error', ev.message || describe(ev.error), where);
        } catch (e) { }
    }, true);

    window.addEventListener('unhandledrejection', function (ev) {
        try { note('promise', describe(ev.reason), stackTop(ev.reason)); } catch (e) { }
    });

    var consoleError = console.error;
    console.error = function () {
        try {
            var args = Array.prototype.slice.call(arguments);
            var err = args.filter(function (a) { return a && a.stack; })[0];
            note('console', args.map(describe).join(' '), stackTop(err));
        } catch (e) { }
        return consoleError.apply(console, arguments);
    };

    // Notes from a page that closed before it could send them.
    (function restore() {
        var kept = readJSON(KEEP_KEY, []);
        writeJSON(KEEP_KEY, null);
        if (!Array.isArray(kept)) return;
        kept.slice(0, MAX_NOTES).forEach(function (n) {
            if (n && typeof n.message === 'string') { n.late = true; queue.push(n); }
        });
        if (queue.length) scheduleFlush(3000);
    })();

    function keepUnsent() {
        try {
            if (!queue.length) return;
            var kept = readJSON(KEEP_KEY, []);
            if (!Array.isArray(kept)) kept = [];
            writeJSON(KEEP_KEY, kept.concat(queue).slice(-MAX_NOTES));
            queue = [];
        } catch (e) { }
    }
    window.addEventListener('pagehide', keepUnsent);

    // ---------------------------------------------------------------- database
    // The compat SDK, if this page uses it and has started it.
    function compatWriter() {
        var fb = window.firebase;
        if (!fb || !fb.apps || !fb.apps.length || typeof fb.firestore !== 'function' || typeof fb.auth !== 'function') return null;
        return {
            add: function (name, data, stampField) {
                data[stampField] = fb.firestore.FieldValue.serverTimestamp();
                return fb.firestore().collection(name).add(data);
            },
            user: function () { return fb.auth().currentUser; },
            onAuth: function (cb) { return fb.auth().onAuthStateChanged(cb); }
        };
    }

    function useWriter(w) {
        if (!w || writer) return;
        writer = w;
        try {
            writer.onAuth(function () {
                authKnown = true;
                afterSignIn();
                scheduleFlush(200);
            });
        } catch (e) { authKnown = true; }
    }

    // Look for the page's Firebase for half a minute (scan.html loads it deferred).
    var looks = 0;
    var looker = setInterval(function () {
        looks++;
        if (!writer) useWriter(compatWriter());
        if (writer || looks > 30) clearInterval(looker);
    }, 1000);

    function scheduleFlush(ms) {
        if (flushTimer) return;
        flushTimer = setTimeout(function () { flushTimer = null; flush(); }, ms);
    }

    function flush() {
        if (flushing || !queue.length) return;
        if (!writer || !authKnown) { scheduleFlush(2000); return; }
        flushing = true;
        var batch = queue.splice(0, queue.length);
        var u = null;
        try { u = writer.user(); } catch (e) { }
        var jobs = batch.map(function (n) {
            var data = {};
            for (var k in n) if (Object.prototype.hasOwnProperty.call(n, k)) data[k] = n[k];
            data.userId = u ? u.uid : null;
            return Promise.resolve()
                .then(function () { return writer.add('app_errors', data, 'at'); })
                .then(function () { return null; }, function () { return n; });
        });
        Promise.all(jobs).then(function (failed) {
            flushing = false;
            failed = failed.filter(Boolean);
            // A note the database refused is dropped; one that failed for want of a
            // connection waits for the next page.
            if (failed.length && navigator.onLine === false) {
                queue = failed.concat(queue);
                keepUnsent();
            }
        });
    }

    // ---------------------------------------------------------------- events
    function logEvent(data) {
        try {
            if (!writer) return;
            var u = writer.user();
            if (!u) return;
            data.userId = u.uid;
            writer.add('analytics_events', data, 'timestamp').catch(function () { });
        } catch (e) { }
    }

    function afterSignIn() {
        var u = null;
        try { u = writer && writer.user(); } catch (e) { }
        if (!u) return;

        // Lessons left before their end, noted by an earlier lesson page.
        var left = readJSON(LESSON_KEY, null);
        if (left && left.uid === u.uid && left.lessonFile) {
            writeJSON(LESSON_KEY, null);
            logEvent({
                type: 'lesson_abandoned',
                lessonId: String(left.lessonFile).replace(/\.json$/, ''),
                stageIndex: left.stage,
                totalStages: left.total,
                secondsInLesson: Math.max(0, Math.round((left.lastAt - left.startedAt) / 1000)),
                mode: left.mode || 'lesson',
                platform: platform
            });
        } else if (left && left.uid !== u.uid) {
            writeJSON(LESSON_KEY, null);
        }

        // Once a day: which app, version and device this student uses.
        var today = new Date().toISOString().slice(0, 10);
        var stamp = u.uid + '|' + today + '|' + platform + '|' + appVersion + '|' + WEB_BUILD;
        if (readJSON(OPEN_KEY, '') !== stamp) {
            writeJSON(OPEN_KEY, stamp);
            logEvent({
                type: 'app_open', page: page, platform: platform, app: cut(appVersion, 40),
                build: WEB_BUILD, ua: cut(ua, 300), screen: screenSize(), lang: lang(),
                anonymous: !!u.isAnonymous
            });
        }

        // This lesson page's own record starts now (after the old one was logged).
        if (page === 'lesson' && lessonFile && lessonMode !== 'review') startLessonRecord();
    }

    // ---------------------------------------------------------------- lessons
    var lessonRecord = null;
    function startLessonRecord() {
        if (lessonRecord) return;
        var u = null;
        try { u = writer.user(); } catch (e) { }
        if (!u) return;
        var now = Date.now();
        lessonRecord = { uid: u.uid, lessonFile: lessonFile, stage: stageIndex || 0, total: null, startedAt: now, lastAt: now, mode: lessonMode };
        writeJSON(LESSON_KEY, lessonRecord);
    }

    document.addEventListener('thelo:stage', function (ev) {
        try {
            var d = (ev && ev.detail) || {};
            if (typeof d.index === 'number') stageIndex = d.index;
            if (lessonRecord) {
                lessonRecord.stage = stageIndex;
                if (typeof d.total === 'number') lessonRecord.total = d.total;
                lessonRecord.lastAt = Date.now();
                writeJSON(LESSON_KEY, lessonRecord);
            }
        } catch (e) { }
    });
    // The time in the lesson runs until the page closes, not just to the last step change.
    window.addEventListener('pagehide', function () {
        if (!lessonRecord) return;
        lessonRecord.lastAt = Date.now();
        writeJSON(LESSON_KEY, lessonRecord);
    });
    document.addEventListener('thelo:lesson-complete', function () {
        lessonRecord = null;
        writeJSON(LESSON_KEY, null);
    });

    // ---------------------------------------------------------------- for pages
    window.theloDiag = {
        platform: platform,
        app: appVersion,
        build: WEB_BUILD,
        page: page,
        /** home.html (modular SDK): { add(collection, data, stampField), user(), onAuth(cb) } */
        setWriter: useWriter,
        /** Something a page wants to flag without throwing. */
        report: function (message, source) { note('report', message, source); },
        setStage: function (i) { stageIndex = i; }
    };
})();
