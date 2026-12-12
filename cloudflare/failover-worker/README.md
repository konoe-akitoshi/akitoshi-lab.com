# akitoshi-lab.com failover Worker

Cloudflare Worker `akitoshi-lab-failover` runs on the route
`akitoshi-lab.com/*` in front of the existing Cloudflare Tunnel origin.

## Routing behavior

- `GET` and `HEAD` normally pass through to the origin configured by the
  existing proxied DNS record (the on-premises Cloudflare Tunnel).
- Statuses `500`, `502`, `503`, `504`, `521`-`526`, and `530`, or a failed
  primary `fetch()`, fall back to
  `https://akitoshi-lab-com.vercel.app` with the same path and query string.
- Other methods never fail over. This avoids replaying a potentially
  non-idempotent request against a second origin.
- `404` responses do not fail over because they indicate missing content,
  not an unavailable origin.
- A response header identifies the serving origin:
  `X-Akitoshi-Origin: onprem` or `X-Akitoshi-Origin: vercel`.
- Redirects from the Vercel deployment are rewritten back to the public
  `akitoshi-lab.com` origin.

## Cloudflare settings

- Worker: `akitoshi-lab-failover`
- Route: `akitoshi-lab.com/*`
- Route failure mode: **Fail open**. If the Worker itself reaches its free
  limit or fails to execute, Cloudflare bypasses it and continues to the
  existing Tunnel origin.
- Do not use the wildcard route `*.akitoshi-lab.com/*`; the failover is only
  intended for the apex website.

The Worker uses the Workers Free plan. Check the current Cloudflare limit
before relying on it for a substantially higher traffic volume.

## HTML caching

Cloudflare does not cache HTML by default, so without a Cache Rule every page
view travels to the on-premises origin. The Worker's `fetch()` goes through the
zone cache, so no Worker change is needed:

1. Caching > Cache Rules: hostname equals `akitoshi-lab.com`, then
   **Eligible for cache**, with Edge TTL set to use the origin's
   `Cache-Control` header.
2. Enable Smart Tiered Cache.

The origin (`sws.toml`) sends `max-age=60, stale-while-revalidate=86400` for
HTML, so visitors get the cached page at once while Cloudflare refreshes it in
the background. Do not add `s-maxage`; it disables `stale-while-revalidate`.

Verify with `curl -I https://akitoshi-lab.com/links`: `CF-Cache-Status` should
be `HIT` or `UPDATING` on repeated requests, not `DYNAMIC`.

## Smoke tests

```sh
node --test cloudflare/failover-worker/worker.test.mjs
curl -I https://akitoshi-lab.com/
curl -I https://akitoshi-lab.com/this-path-should-not-exist
curl -I https://akitoshi-lab-com.vercel.app/
```

Under normal operation the first response is `200` with
`X-Akitoshi-Origin: onprem`. The intentionally missing path remains `404` and
must not switch to Vercel. During an on-premises outage, the first response
should instead include `X-Akitoshi-Origin: vercel`.

The deployed code is currently managed in the Cloudflare dashboard. Keep
`worker.js` synchronized with dashboard edits until deployment is moved to
version-controlled CI.
