"""
Local proof for the X Pixel conversion fix. Everything is mocked:
 - Supabase auth/REST: local mock on 127.0.0.1:54321 (+ Playwright route stubs for signup)
 - Every request to static.ads-twitter.com / analytics.twitter.com / t.co is intercepted,
   logged, and fulfilled with a stub, so nothing reaches X. Meta pixel hosts are stubbed too.
Usage: python3 proof/capture_x_pixel.py <base_url> <label> <uwt_delay_ms>
"""
import json, sys, time, base64
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

BASE, LABEL, UWT_DELAY = sys.argv[1], sys.argv[2], int(sys.argv[3])
OUT = 'proof'
UID = '22222222-2222-4222-8222-222222222222'
EMAIL = 'pixel-test@example.com'

def b64(d):
    return base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip('=')

def session_for(meta):
    exp = int(time.time()) + 86400
    tok = b64({"alg": "HS256", "typ": "JWT"}) + '.' + b64({"sub": UID, "aud": "authenticated", "role": "authenticated", "exp": exp, "email": EMAIL}) + '.sig'
    user = {"id": UID, "aud": "authenticated", "role": "authenticated", "email": EMAIL,
            "email_confirmed_at": "2026-12-08T00:00:00Z", "app_metadata": {"provider": "email"},
            "user_metadata": meta, "identities": [], "created_at": "2026-12-08T00:00:00Z"}
    return {"access_token": tok, "refresh_token": "r", "expires_in": 86400, "expires_at": exp, "token_type": "bearer", "user": user}, user

X_HOSTS = ('static.ads-twitter.com', 'analytics.twitter.com', 'analytics.x.com')
cap = []
t0 = time.time()

def is_x(url):
    h = urlparse(url).hostname or ''
    return h in X_HOSTS or h == 't.co' or h.endswith('.t.co')

def install_routes(ctx, state):
    def handler(route, request=None):
        r = route.request
        u = r.url
        host = urlparse(u).hostname or ''
        if is_x(u):
            q = {k: (v[0] if len(v) == 1 else v) for k, v in parse_qs(urlparse(u).query).items()}
            cap.append({
                't_ms': int((time.time() - t0) * 1000),
                'flow': state.get('flow'),
                'page': state.get('page'),
                'host': host,
                'method': r.method,
                'resource_type': r.resource_type,
                'path': urlparse(u).path,
                'query': q,
                'post_data': (r.post_data or '')[:500] or None,
                'stubbed': True,
            })
            if 'uwt.js' in u and UWT_DELAY:
                time.sleep(UWT_DELAY / 1000)
            if r.resource_type == 'script':
                route.fulfill(status=200, body=open('/tmp/xpx/uwt.js').read() if 'uwt.js' in u else '', content_type='application/javascript')
            else:
                route.fulfill(status=200, body='', content_type='image/gif')
            return
        if host.endswith('facebook.net') or host.endswith('facebook.com') or 'stripe.com' in host or 'cloudflare.com' in host:
            route.fulfill(status=200, body='', content_type='application/javascript')
            return
        if u.startswith(BASE) or host in ('127.0.0.1', 'localhost') or u.startswith('data:') or u.startswith('blob:'):
            # Mocked API responses for the signup flows
            p = urlparse(u).path
            if p == '/auth/v1/signup':
                sess, _ = session_for(state.get('meta', {}))
                if state.get('confirm_required'):
                    route.fulfill(status=200, body=json.dumps(sess['user']), content_type='application/json')
                else:
                    route.fulfill(status=200, body=json.dumps(sess), content_type='application/json')
                return
            if p == '/api/auth/signup-check':
                route.fulfill(status=200, body='{"ok":true}', content_type='application/json'); return
            if p == '/api/billing/start-trial':
                route.fulfill(status=200, body='{"ok":true,"trialAvailable":true}', content_type='application/json'); return
            if p == '/api/billing/promo-spots':
                route.fulfill(status=200, body='{"promo":"6mo","open":true}', content_type='application/json'); return
            if p == '/api/billing/status' and state.get('signup_conversion'):
                route.fulfill(status=200, body=json.dumps({"billing": {"status": "trialing"}, "enforced": True, "signupConversion": state['signup_conversion']}), content_type='application/json'); return
            if p == '/api/billing/sync':
                route.fulfill(status=200, body='{}', content_type='application/json'); return
            route.continue_()
            return
        route.abort()
    ctx.route('**/*', handler)

TWQ_SPY = """
  window.__twqCalls = window.__twqCalls || [];
  const wrap = (fn) => { if (fn.__wrapped) return fn; const w = new Proxy(fn, { apply(t, th, args) {
      try { window.__twqCalls.push({ page: location.pathname + location.search, args: JSON.parse(JSON.stringify(args)), libLoaded: typeof t.exe === 'function' }); } catch (e) {}
      return Reflect.apply(t, th, args); } }); w.__wrapped = true; return w; };
  let _t;
  Object.defineProperty(window, 'twq', { configurable: true, get() { return _t; }, set(v) { _t = typeof v === 'function' ? wrap(v) : v; } });
"""

def snapshot(pg):
    return pg.evaluate("""() => ({
      url: location.pathname + location.search,
      twqCalls: window.__twqCalls || [],
      pending: localStorage.getItem('ea_x_pixel_pending_v1'),
      libLoaded: !!(window.twq && window.twq.exe),
    })""")

def fill_signup(pg):
    pg.fill('input[autocomplete="organization"]', 'Test Co')
    pg.fill('input[autocomplete="name"]', 'Test Owner')
    pg.fill('input[autocomplete="email"]', EMAIL)
    pg.fill('input[autocomplete="tel"]', '5550100100')
    pw = pg.locator('input[autocomplete="new-password"]')
    pw.nth(0).fill('Test-password-123')
    pw.nth(1).fill('Test-password-123')
    pg.locator('input[type="checkbox"]').first.check()
    pg.get_by_role('button', name='Start 6-month free trial').click()

results = {'label': LABEL, 'base': BASE, 'uwtDelayMs': UWT_DELAY, 'flows': {}}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

    # ---------- Flow A: 6-month promo spot claim on /trial (session returned, hard redirect) ----------
    state = {'flow': 'A_promo_claim', 'meta': {'promo': '6mo'}}
    ctx = b.new_context(viewport={'width': 1100, 'height': 900}, bypass_csp=True)
    install_routes(ctx, state)
    ctx.add_init_script(TWQ_SPY)
    pg = ctx.new_page()
    pg.on('framenavigated', lambda f: state.__setitem__('page', f.url.replace(BASE, '')) if f == pg.main_frame else None)
    state['page'] = '/trial?promo=6mo'
    pg.goto(BASE + '/trial?promo=6mo', wait_until='load', timeout=120000)
    pg.wait_for_timeout(1500)
    fill_signup(pg)
    pg.wait_for_url('**/?trial=started**', timeout=30000)
    pg.wait_for_timeout(4000 + UWT_DELAY)
    snap = snapshot(pg)
    pg.screenshot(path=f'{OUT}/{LABEL}_A_promo_landing.png')
    results['flows']['A_promo_claim'] = snap
    # reload landing: must not double count
    pg.reload(wait_until='load')
    pg.wait_for_timeout(3000 + UWT_DELAY)
    results['flows']['A_promo_claim_after_reload'] = snapshot(pg)
    ctx.close()

    # ---------- Flow B: Trial signup, card-required Checkout return ----------
    state = {'flow': 'B_trial_signup', 'meta': {}}
    sess, _ = session_for({})
    ctx = b.new_context(viewport={'width': 1100, 'height': 900}, bypass_csp=True)
    install_routes(ctx, state)
    ctx.add_init_script(TWQ_SPY)
    ctx.add_init_script(f"localStorage.setItem('estimateace-auth', {json.dumps(json.dumps(sess))});")
    pg = ctx.new_page()
    pg.on('framenavigated', lambda f: state.__setitem__('page', f.url.replace(BASE, '')) if f == pg.main_frame else None)
    state['page'] = '/?billing=success&trial_signup=1'
    pg.goto(BASE + '/?billing=success&trial_signup=1', wait_until='load', timeout=120000)
    pg.wait_for_timeout(6000 + UWT_DELAY)
    results['flows']['B_trial_signup_checkout_return'] = snapshot(pg)
    pg.screenshot(path=f'{OUT}/{LABEL}_B_trial_signup_return.png')
    pg.reload(wait_until='load')
    pg.wait_for_timeout(4000 + UWT_DELAY)
    results['flows']['B_trial_signup_after_reload'] = snapshot(pg)
    ctx.close()

    # ---------- Flow C: email-confirm return for a 6-month promo signup ----------
    state = {'flow': 'C_email_confirm_promo', 'meta': {'promo': '6mo'}, 'signup_conversion': '6mo'}
    sess, _ = session_for({'promo': '6mo'})
    ctx = b.new_context(viewport={'width': 1100, 'height': 900}, bypass_csp=True)
    install_routes(ctx, state)
    ctx.add_init_script(TWQ_SPY)
    ctx.add_init_script(f"localStorage.setItem('estimateace-auth', {json.dumps(json.dumps(sess))});")
    pg = ctx.new_page()
    pg.on('framenavigated', lambda f: state.__setitem__('page', f.url.replace(BASE, '')) if f == pg.main_frame else None)
    state['page'] = '/?plan=monthly&promo=6mo'
    pg.goto(BASE + '/?plan=monthly&promo=6mo', wait_until='load', timeout=120000)
    pg.wait_for_timeout(6000 + UWT_DELAY)
    results['flows']['C_email_confirm_promo'] = snapshot(pg)
    ctx.close()
    b.close()

results['x_requests_intercepted'] = cap
json.dump(results, open(f'{OUT}/{LABEL}_capture.json', 'w'), indent=1)
print(json.dumps({k: v for k, v in results.items() if k != 'x_requests_intercepted'}, indent=1))
print('X requests intercepted:', len(cap))
for c in cap:
    print(' ', c['flow'], c['page'], c['method'], c['host'] + c['path'], json.dumps(c['query'])[:400])
