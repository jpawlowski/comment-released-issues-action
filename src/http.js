// A small JSON client. Reads are repeated after a server error or a rate limit; writes never are, because a
// comment that was stored before the connection broke would be posted twice.

export class HttpError extends Error {
  constructor(method, url, status, message) {
    super(`${method} ${url}: ${status} ${message}`);
    this.status = status;
  }
}

export function createClient({
  token,
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  async function send(method, url, body) {
    const attempts = method === "GET" || url.endsWith("/graphql") ? 4 : 1;
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(url, {
        method,
        headers: {
          accept: "application/json",
          authorization: `token ${token}`,
          "content-type": "application/json",
          "user-agent": "comment-released-issues-action",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) {
        const text = await response.text();
        return { data: text ? JSON.parse(text) : null, headers: response.headers };
      }
      const limited = response.status === 429 || (response.status === 403 && response.headers.get("retry-after"));
      if (attempt >= attempts || !(limited || response.status >= 500)) {
        const detail = await response.text();
        throw new HttpError(method, url, response.status, detail.slice(0, 300));
      }
      const wait = Number(response.headers.get("retry-after")) || 2 ** attempt;
      await sleep(Math.min(wait, 60) * 1000);
    }
  }

  return {
    get: async (url) => (await send("GET", url)).data,
    post: async (url, body) => (await send("POST", url, body)).data,
    patch: async (url, body) => (await send("PATCH", url, body)).data,
    /** Every page of a list, following the Link header that GitHub, Gitea and Forgejo send. */
    async pages(url, pick = (data) => data) {
      const items = [];
      for (let next = url; next; ) {
        const { data, headers } = await send("GET", next);
        items.push(...pick(data));
        next = headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
      }
      return items;
    },
  };
}
