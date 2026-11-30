#!/usr/bin/env bash
#
# Ports the phone app's pages onto the website.
#
# The Android assets are the single source of truth for the student experience.
# This script copies them into their web routes and applies the only three kinds
# of change the web needs:
#
#   1. route rewrites  — lesson.html -> /learn/, home.html -> /sdashboard/, etc.
#   2. pointer mode    — the phone build hardcodes isMobileMode = true; the web
#                        detects it, so a mouse gets the desktop drawing path
#   3. one extra <link>/<script> pair pulling in the desktop layer
#
# Everything else that makes the site look like a site lives in
# assets/thelo-web.css and assets/thelo-web.js. Nothing is hand-edited in the
# ported files, so re-running this after an Android change is always safe.
#
# Usage:  ./tools/port-from-app.sh [path-to-android-assets]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="${1:-$HERE/../thelo/app/src/main/assets}"

[ -d "$SRC" ] || { echo "Android assets not found at: $SRC" >&2; exit 1; }
echo "source: $SRC"
echo "site:   $HERE"
echo

port () {
    local infile="$1" outfile="$2" label="$3"
    mkdir -p "$(dirname "$outfile")"

    sed \
        -e 's|lesson\.html?lessonFile=|/learn/?lessonFile=|g' \
        -e 's|jumptest\.html?|/jump/?|g' \
        -e "s|url('fonts/|url('/fonts/|g" \
        -e 's|url("fonts/|url("/fonts/|g' \
        -e 's|url(fonts/|url(/fonts/|g' \
        -e 's|href="scan\.html"|href="/scan/"|g' \
        -e 's|href="compete\.html"|href="/compete/"|g' \
        -e "s|'compete\\.html'|'/compete/'|g" \
        -e 's|href="home\.html?view=|href="/sdashboard/?view=|g' \
        -e 's|href="home\.html"|href="/sdashboard/"|g' \
        -e "s|'scan\\.html'|'/scan/'|g" \
        -e "s|'home\\.html'|'/sdashboard/'|g" \
        -e "s|location\.href *= *'home\.html'|location.href = '/sdashboard/'|g" \
        -e "s|location\.href='home\.html'|location.href='/sdashboard/'|g" \
        -e 's|href="vendor/|href="/vendor/|g' \
        -e 's|src="vendor/|src="/vendor/|g' \
        -e 's|src="img/|src="/img/|g' \
        -e "s|'img/|'/img/|g" \
        "$infile" > "$outfile"

    # --- pointer mode -----------------------------------------------------
    # The phone build forces mobile. On the web, a real pointer must get the
    # desktop drawing path (mouse events + captureCanvas), which is still all
    # there in the code -- it is simply gated behind this one flag.
    perl -0pi -e 's{(function checkMobileMode\(\) \{\n)(\s*)// Mobile-only mode: always force mobile\.\n\s*isMobileMode = true;}
{$1$2// WEB PORT: the phone build hardcodes true here. On a desktop browser we\n$2// want the mouse path, so decide from the pointing device and the width.\n$2isMobileMode = window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 900;}s' "$outfile"

    # --- web manifest -----------------------------------------------------
    # The apps have no /manifest.json (home.html carries a small inline one, the
    # lesson none). The website has a real one with icons: link that instead.
    perl -0pi -e 's{[ \t]*<link rel="manifest"[^>]*>\r?\n}{}g; s{</head>}{    <link rel="manifest" href="/manifest.json">\n</head>}' "$outfile"

    # --- desktop layer ----------------------------------------------------
    perl -0pi -e 's{</head>}{    <link rel="stylesheet" href="/assets/thelo-web.css">\n</head>}' "$outfile"
    perl -0pi -e 's{</body>}{<script src="/assets/thelo-web.js"></script>\n</body>}' "$outfile"

    # Tailwind's styles stay last in <head>, after the desktop stylesheet, as they were
    # when the Tailwind CDN script added them at run time.
    perl -0pi -e 's{([ \t]*<link rel="stylesheet" href="/vendor/tailwind\.css">\r?\n)(.*?)(</head>)}{$2$1$3}s' "$outfile"

    printf "  %-14s %-22s %s bytes\n" "$label" "${outfile#$HERE/}" "$(wc -c < "$outfile" | tr -d ' ')"
}

port "$SRC/home.html"   "$HERE/sdashboard/index.html" "dashboard"
port "$SRC/lesson.html" "$HERE/learn/index.html"      "lesson"
port "$SRC/scan.html"   "$HERE/scan/index.html"       "scan"
port "$SRC/jumptest.html" "$HERE/jump/index.html"     "jump test"
port "$SRC/compete.html" "$HERE/compete/index.html"   "compete"
cp "$SRC/scan-pad.js" "$HERE/scan/scan-pad.js"
cp "$SRC/scan-pad.js" "$HERE/jump/scan-pad.js"
# The bundled third-party files (tools/web-vendor/build.py in the app repo) and the UI font.
rm -rf "$HERE/vendor"
cp -R "$SRC/vendor" "$HERE/vendor"
cp "$SRC/fonts/Manrope-Variable.ttf" "$HERE/fonts/Manrope-Variable.ttf"
# The first-run tutorial is loaded by the dashboard, the lesson and the scan page.
for d in sdashboard learn scan; do cp "$SRC/tutorial.js" "$HERE/$d/tutorial.js"; done
# The diagnostics script (problems for the testing dashboard) is loaded by every page.
for d in sdashboard learn scan jump compete; do cp "$SRC/diag.js" "$HERE/$d/diag.js"; done

echo
# home.html's Tailwind styles are built ahead of time; say so if they have gone stale.
VENDOR_BUILD="$SRC/../../../../../../tools/web-vendor/build.py"
if [ -f "$VENDOR_BUILD" ] && command -v python >/dev/null 2>&1 && [ -d "$(dirname "$VENDOR_BUILD")/node_modules" ]; then
    python -B "$VENDOR_BUILD" --check || echo "  WARNING: rebuild the bundled styles, then run this script again."
fi

echo "--- verification ---"
fail=0
check () {
    local file="$1" pattern="$2" desc="$3" want="$4"
    local n; n=$(grep -c "$pattern" "$file" 2>/dev/null || true)
    if [ "$want" = "gone" ] && [ "$n" -ne 0 ]; then
        echo "  FAIL  $desc still present in ${file##*/} ($n)"; fail=$((fail+1))
    elif [ "$want" = "present" ] && [ "$n" -eq 0 ]; then
        echo "  FAIL  $desc missing from ${file##*/}"; fail=$((fail+1))
    else
        echo "  ok    $desc  (${file##*/})"
    fi
}

for f in "$HERE/sdashboard/index.html" "$HERE/learn/index.html" "$HERE/scan/index.html" "$HERE/jump/index.html" "$HERE/compete/index.html"; do
    check "$f" 'thelo-web.css' 'desktop stylesheet' present
    check "$f" 'thelo-web.js'  'desktop script'     present
    check "$f" 'href="home\.html"' 'raw home.html link' gone
    check "$f" "'home\\.html'" 'raw home runtime route' gone
    check "$f" "'scan\\.html'" 'raw scan runtime route' gone
    check "$f" 'lesson\.html?lessonFile=' 'raw lesson.html link' gone
done
for f in "$HERE/sdashboard/index.html" "$HERE/learn/index.html" "$HERE/scan/index.html" "$HERE/jump/index.html" "$HERE/compete/index.html"; do
    check "$f" '="vendor/' 'page-relative vendor path' gone
    check "$f" 'src="img/' 'page-relative image path' gone
done
check "$HERE/sdashboard/index.html" 'cdn\.tailwindcss\.com' 'Tailwind CDN script' gone
for v in vendor/fonts.css vendor/tailwind.css vendor/katex/katex.min.js vendor/katex/katex-inline-css.js vendor/fontawesome/css/all.min.css fonts/Manrope-Variable.ttf img/bluethelo.svg; do
    if [ -s "$HERE/$v" ]; then echo "  ok    /$v present"; else echo "  FAIL  /$v missing"; fail=$((fail+1)); fi
done
check "$HERE/learn/index.html" 'isMobileMode = true;' 'hardcoded mobile flag' gone
check "$HERE/learn/index.html" 'pointer: coarse' 'pointer detection' present
check "$HERE/scan/index.html" 'src="scan-pad.js"' 'scan whiteboard script' present
check "$HERE/jump/index.html" 'src="scan-pad.js"' 'jump-test whiteboard script' present
check "$HERE/sdashboard/index.html" 'jumptest\.html?' 'raw jumptest.html link' gone
for f in "$HERE/sdashboard/index.html" "$HERE/scan/index.html"; do
    check "$f" 'compete\.html' 'raw compete.html link' gone
done
for d in sdashboard learn scan; do
    if cmp -s "$SRC/tutorial.js" "$HERE/$d/tutorial.js"; then
        echo "  ok    tutorial script matches the app  ($d)"
    else
        echo "  FAIL  tutorial script differs from the app  ($d)"; fail=$((fail+1))
    fi
done
for d in sdashboard learn scan jump compete; do
    if cmp -s "$SRC/diag.js" "$HERE/$d/diag.js"; then
        echo "  ok    diagnostics script matches the app  ($d)"
    else
        echo "  FAIL  diagnostics script differs from the app  ($d)"; fail=$((fail+1))
    fi
    check "$HERE/$d/index.html" 'src="diag.js"' 'diagnostics script tag' present
done
if cmp -s "$SRC/scan-pad.js" "$HERE/jump/scan-pad.js"; then
    echo "  ok    jump-test whiteboard script matches the app"
else
    echo "  FAIL  jump-test whiteboard script differs from the app"; fail=$((fail+1))
fi
if cmp -s "$SRC/scan-pad.js" "$HERE/scan/scan-pad.js"; then
    echo "  ok    scan whiteboard script matches the app"
else
    echo "  FAIL  scan whiteboard script differs from the app"; fail=$((fail+1))
fi

# The Armenian faces are bundled beside the HTML in the APK, so the app refers to
# them as fonts/... . Served from /learn/ that resolves to /learn/fonts/ and 404s,
# silently dropping the page to a fallback face. They must be root-absolute.
for f in "$HERE/sdashboard/index.html" "$HERE/learn/index.html" "$HERE/scan/index.html" "$HERE/jump/index.html" "$HERE/compete/index.html"; do
    check "$f" "url('fonts/" 'page-relative font path' gone
done
for face in Montserratarm-Regular.otf Montserratarm-ExtraBold.otf Montserratarm-SemiBold.otf; do
    if [ -f "$HERE/fonts/$face" ]; then echo "  ok    /fonts/$face present"
    else echo "  FAIL  /fonts/$face missing from the site"; fail=$((fail+1)); fi
done

echo
[ "$fail" -eq 0 ] || { echo "$fail check(s) failed" >&2; exit 1; }
echo "Port complete."
