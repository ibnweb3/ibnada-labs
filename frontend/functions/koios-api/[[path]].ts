// Cloudflare Pages Function: same-origin proxy to Koios Preprod.
//
// Koios rejects the browser's CORS preflight on POST endpoints such as
// /address_info, so the app calls /koios-api/* on its own origin. Locally the
// Vite dev/preview server does this (vite.config.ts); on Cloudflare Pages this
// function does. It forwards only to the public Koios Preprod API.

const KOIOS = "https://preprod.koios.rest/api/v1";

type Ctx = { request: Request; params: { path?: string | string[] } };

export const onRequest = async ({ request, params }: Ctx): Promise<Response> => {
  const parts = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];
  const url = new URL(request.url);
  const target = `${KOIOS}/${parts.map(encodeURIComponent).join("/")}${url.search}`;

  const headers = new Headers();
  for (const name of ["content-type", "accept", "prefer"]) {
    const v = request.headers.get(name);
    if (v) headers.set(name, v);
  }
  // MeshJS sends "Bearer undefined" when no key is set; only forward a real one.
  const auth = request.headers.get("authorization") ?? "";
  if (/^Bearer\s+\S+/.test(auth) && !/^Bearer\s+undefined$/.test(auth)) {
    headers.set("authorization", auth);
  }

  const init: RequestInit = { method: request.method, headers };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  const upstream = await fetch(target, init);
  const out = new Headers(upstream.headers);
  out.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, headers: out });
};
