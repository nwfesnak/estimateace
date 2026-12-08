#!/usr/bin/env python3
"""Check the staged marketing site (website/) against a local Apache + mod_rewrite + PHP server.

usage: website-seo-check.py [http://127.0.0.1:8080]   # prints markdown: redirect matrix + page SEO table

Nothing here touches the live site: every request goes to the local server, with the
Host header and X-Forwarded-Proto header set to simulate estimateace.com over http/https.
"""
import http.client, json, re, sys
from urllib.parse import urlsplit, urljoin

BASE = urlsplit(sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8080')
SITE = 'https://estimateace.com'


def req(url, method='GET', headers=None, body=None):
    u = urlsplit(url)
    h = {'Host': u.netloc}
    if u.scheme == 'https':
        h['X-Forwarded-Proto'] = 'https'
    h.update(headers or {})
    c = http.client.HTTPConnection(BASE.hostname, BASE.port, timeout=20)
    c.request(method, u.path + ('?' + u.query if u.query else ''), body=body, headers=h)
    r = c.getresponse()
    data = r.read().decode('utf-8', 'replace')
    return r.status, {k.lower(): v for k, v in r.getheaders()}, data


def chain(url):
    hops, cur = [], url
    for _ in range(6):
        st, hd, body = req(cur)
        hops.append((st, cur))
        if st in (301, 302, 303, 307, 308):
            cur = urljoin(cur, hd['location'])
        else:
            return hops, body, hd
    return hops, '', {}


fails = []
print('## Redirect and asset matrix\n')
print('| # | Request | Result | Final | Hops | OK |')
print('|---|---|---|---|---|---|')
NEW = ['contractor-estimating-app', 'ai-photo-estimates', 'estimate-to-invoice', 'accept-payments', 'invoice-payment-reminders',
       'painting-estimate-software', 'roofing-estimate-software', 'pressure-washing-estimate-software', 'landscaping-estimate-software',
       'compare/estimateace-vs-jobber', 'compare/estimateace-vs-housecall-pro', 'compare/estimateace-vs-joist', 'compare/estimateace-vs-invoice2go']
PAGES = ['pricing', 'solutions', 'receptionist', 'resources', 'whats-included', '6-months-free', '2-months-free'] + NEW
cases = [  # (url, expected statuses along the chain, expected final URL)
    ('http://estimateace.com/', [301, 200], f'{SITE}/'),
    ('http://www.estimateace.com/', [301, 200], f'{SITE}/'),
    ('https://www.estimateace.com/', [301, 200], f'{SITE}/'),
    ('https://estimateace.com/', [200], f'{SITE}/'),
    ('https://estimateace.com/index.php', [301, 200], f'{SITE}/'),
    ('https://estimateace.com/index.html', [301, 200], f'{SITE}/'),
    ('https://estimateace.com/marketing-landing.html', [301, 200], f'{SITE}/'),
    ('https://estimateace.com/marketing-landing.html?utm_source=meta&utm_campaign=x', [301, 200], f'{SITE}/?utm_source=meta&utm_campaign=x'),
    ('http://www.estimateace.com/marketing-landing.html', [301, 200], f'{SITE}/'),
]
for p in PAGES:
    ext = '.html' if p in ('whats-included', '6-months-free', '2-months-free') else '.php'
    other = '.php' if ext == '.html' else '.html'
    cases += [
        (f'https://estimateace.com/{p}', [200], f'{SITE}/{p}'),
        (f'https://estimateace.com/{p}{ext}', [301, 200], f'{SITE}/{p}'),
        (f'https://estimateace.com/{p}{other}', [301, 200], f'{SITE}/{p}'),
        (f'https://estimateace.com/{p}/', [301, 200], f'{SITE}/{p}'),
        (f'http://www.estimateace.com/{p}{ext}', [301, 200], f'{SITE}/{p}'),
        (f'https://www.estimateace.com/{p}', [301, 200], f'{SITE}/{p}'),
    ]
cases += [
    ('https://estimateace.com/6-months-free.html?promo=6mo&utm_source=meta', [301, 200], f'{SITE}/6-months-free?promo=6mo&utm_source=meta'),
    ('https://estimateace.com/pricing.php#x', [301, 200], f'{SITE}/pricing'),
    ('https://estimateace.com/subscribe.php', [302, 200], f'{SITE}/'),
]
n = 0
for url, want, final in cases:
    n += 1
    hops, body, hd = chain(url)
    got = [s for s, _ in hops]
    last = hops[-1][1] if got[-1] == 200 else hd.get('location', '')
    ok = got == want and last == final
    if not ok:
        fails.append(url)
    print(f"| {n} | `{url}` | {' → '.join(map(str, got))} | `{last.replace(SITE, '') or '/'}` | {len(got) - 1} | {'✅' if ok else '❌'} |")

# POST must keep working (no redirect on POST, 303 back to the referring clean URL)
for ref, exp in [(f'{SITE}/pricing', '/pricing?'), (f'{SITE}/', '/?'), (f'{SITE}/resources.php', '/resources.php?')]:
    n += 1
    st, hd, _ = req(f'{SITE}/subscribe.php', 'POST', {'Referer': ref, 'Content-Type': 'application/x-www-form-urlencoded'},
                    'source=website&name=SEO+Test&email=not-an-email&website=')
    loc = hd.get('location', '')
    ok = st == 303 and loc.startswith(exp)
    if not ok:
        fails.append('POST ' + ref)
    print(f"| {n} | POST `/subscribe.php` (Referer {ref.replace(SITE, '') or '/'}) | {st} | `{loc}` | 0 | {'✅' if ok else '❌'} |")

ASSETS = [('/robots.txt', 'text/plain'), ('/sitemap.xml', 'xml'), ('/favicon.ico', 'icon'), ('/favicon-32x32.png', 'image/png'),
          ('/apple-touch-icon.png', 'image/png'), ('/icon-192.png', 'image/png'), ('/icon-512.png', 'image/png'),
          ('/site.webmanifest', 'manifest'), ('/img/og-share.png', 'image/png'), ('/css/style.css', 'text/css'), ('/css/seo-pages.css', 'text/css'),
          ('/js/main.js', 'javascript'), ('/js/chat-widget.js', 'javascript')]
for path, ct in ASSETS:
    n += 1
    st, hd, _ = req(SITE + path)
    ok = st == 200 and ct in hd.get('content-type', '')
    if not ok:
        fails.append(path)
    print(f"| {n} | `{path}` | {st} | {hd.get('content-type', '')} | 0 | {'✅' if ok else '❌'} |")
for path, want in [('/_drafts/pricing-faq.php', 403), ('/_drafts/anything.patch', 403), ('/includes/footer.php', 403), ('/data/', 403), ('/.env', 403), ('/test.php', 403), ('/README-UPLOAD.txt', 403), ('/nope-404', 404)]:
    n += 1
    st, hd, _ = req(SITE + path)
    ok = st == want
    if not ok:
        fails.append(path)
    print(f"| {n} | `{path}` (must stay blocked/404) | {st} | | 0 | {'✅' if ok else '❌'} |")

print('\n## Page SEO (staged)\n')
print('| Page | Status | Title (len) | Meta description (len) | Canonical | og:image / twitter:card | JSON-LD types | Valid |')
print('|---|---|---|---|---|---|---|---|')
titles, descs = {}, {}
for path in ['/'] + [f'/{p}' for p in PAGES]:
    st, hd, html = req(SITE + path)
    t = re.search(r'<title>(.*?)</title>', html, re.S)
    t = t.group(1).replace('&amp;', '&').replace('&#039;', "'").strip() if t else ''
    d = re.search(r'<meta name="description" content="(.*?)"', html, re.S)
    d = d.group(1).replace('&amp;', '&').replace('&#039;', "'").strip() if d else ''
    c = re.findall(r'<link rel="canonical" href="(.*?)"', html)
    og = re.search(r'property="og:image" content="(.*?)"', html)
    tw = re.search(r'name="twitter:card" content="(.*?)"', html)
    types, valid = [], True
    for blk in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S):
        try:
            j = json.loads(blk)
            types.append(j['@type'])
            assert j['@context'] == 'https://schema.org'
        except Exception as ex:  # noqa
            valid = False
            types.append(f'INVALID({ex})')
    same_as = 'youtube.com/@EstimateAce' in html
    robots_meta = re.search(r'<meta name="robots" content="(.*?)"', html)
    if path in ('/6-months-free', '/2-months-free'):
        robots_ok = bool(robots_meta) and robots_meta.group(1) == 'noindex, follow'
    else:
        robots_ok = not robots_meta or 'noindex' not in robots_meta.group(1)
    # JSON-LD guardrails: no ratings, no home address
    low = html.lower()
    text_ok = not re.search(r'twilio|resend|provider fee', low)
    guard = ('aggregaterating' not in low and '"@type":"review"' not in low
             and not re.search(r'cash ?app|crypto|testimonial|quote-card|hours saved|24/7 access|\b3 languages', low) and ('faqpage' not in ''.join(types).lower() or path.startswith('/compare/'))
             and not re.search(r'lidar|\bpdf\b', (t + d).lower()))
    ok = (st == 200 and 0 < len(t) <= 60 and 0 < len(d) <= 155 and c == [SITE + path] and og and og.group(1) == f'{SITE}/img/og-share.png'
          and tw and tw.group(1) == 'summary_large_image' and valid and 'Organization' in types and guard
          and t not in titles and d not in descs and same_as and robots_ok and text_ok)
    titles[t] = descs[d] = path
    if not ok:
        fails.append('page ' + path)
    print(f"| `{path}` | {st} | {t.replace('|', chr(92) + '|')} ({len(t)}) | {d} ({len(d)}) | `{c[0].replace(SITE, '') or '/' if c else 'MISSING'}` | {'yes' if og else 'NO'} / {tw.group(1) if tw else 'NO'} | {', '.join(types)} | {'✅' if ok else '❌'} |")

print('\n## Sitemap\n')
st, hd, sm = req(SITE + '/sitemap.xml')
locs = re.findall(r'<loc>(.*?)</loc>', sm)
bad = [u for u in locs if '_drafts' in u or 'www.' in u or u.endswith(('.php', '.html'))]
print(f'{len(locs)} URLs, all clean/apex/no drafts: {"yes" if not bad else bad}')
for u in locs:
    st2, _, h2 = req(u)
    c = re.findall(r'<link rel="canonical" href="(.*?)"', h2)
    if st2 != 200 or c != [u] or 'noindex' in h2:
        fails.append('sitemap ' + u)
        print('BAD', u, st2, c)
if bad:
    fails.append('sitemap entries')
for u in locs:
    if u.rstrip('/').endswith(('/6-months-free', '/2-months-free')):
        fails.append('promo lander in sitemap')
        print('BAD promo lander in sitemap', u)
print('\n## Pricing pages: no 2-month / 6-month promo mentions\n')
import os
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'website')
PROMO = re.compile(r'2-months?-free|6-months?-free|\b(2|6)[- ]months?\b|two months|six months', re.I)
for rel in ('pricing.php', '_drafts/pricing-faq.php'):
    txt = open(os.path.join(ROOT, rel), encoding='utf-8').read()
    hits = sorted({m.group(0).lower() for m in PROMO.finditer(txt)})
    print(f"- `website/{rel}`: {'OK, no promo mentions' if not hits else 'FAIL: ' + ', '.join(hits)}")
    if hits:
        fails.append('promo wording in ' + rel)
st, hd, ph = req(SITE + '/pricing')
if PROMO.search(re.sub(r'<[^>]+>', ' ', ph)):
    fails.append('promo wording rendered on /pricing')
    print('- rendered `/pricing`: FAIL')
else:
    print('- rendered `/pricing`: OK, no promo mentions')

print('\nRESULT:', 'ALL PASS' if not fails else 'FAILURES: ' + ', '.join(fails))
sys.exit(1 if fails else 0)
