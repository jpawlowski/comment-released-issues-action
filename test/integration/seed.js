// Seed a throwaway repository on a local Gitea or Forgejo: two releases, and between them a merged pull request
// and a direct commit that close issues.

async function request(url, token, method, path, body) {
  const response = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: { authorization: `token ${token}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

export async function seed({ url, ownerToken, reporterToken }) {
  const name = `seed-${Date.now()}`;
  const repo = `owner/${name}`;
  const api = (token, ...args) => request(url, token, ...args);
  const owner = (...args) => api(ownerToken, ...args);
  const file = (path, message, extra = {}) =>
    owner("POST", `/repos/${repo}/contents/${path}`, { content: btoa(path), message, ...extra });
  const release = (tag) =>
    owner("POST", `/repos/${repo}/releases`, { tag_name: tag, name: tag, target_commitish: "main" });

  await owner("POST", "/user/repos", { name, auto_init: true, default_branch: "main", private: false });
  await release("v1.0.0");

  const open = (token, title) => api(token, "POST", `/repos/${repo}/issues`, { title });
  await open(reporterToken, "closed by the pull request");
  await open(reporterToken, "closed by a commit message");
  await open(ownerToken, "reported by the maintainer");
  await open(reporterToken, "only mentioned");

  await file("a.txt", "feat: add a", { new_branch: "change" });
  const pull = await owner("POST", `/repos/${repo}/pulls`, {
    head: "change",
    base: "main",
    title: "feat: add a",
    body: "Closes #1\n\nFixes: #3\n\nSee #4.",
  });
  // The merge is refused while the pull request is still being checked for conflicts.
  for (let attempt = 1; ; attempt++) {
    try {
      await owner("POST", `/repos/${repo}/pulls/${pull.number}/merge`, { Do: "squash" });
      break;
    } catch (error) {
      if (attempt === 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  await file("b.txt", "fix: add b\n\nfixes #2");
  // The server closes what a pushed commit names a moment later.
  const closed = async (number) => {
    for (let attempt = 1; (await owner("GET", `/repos/${repo}/issues/${number}`)).state !== "closed"; attempt++) {
      if (attempt === 40) throw new Error(`issue #${number} was not closed by the commit message`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };
  await closed(2);
  await open(reporterToken, "closed by a commit that was reverted");
  const added = await file("c.txt", "fix: add c\n\nfixes #6");
  await file("d.txt", `Revert "fix: add c"\n\nThis reverts commit ${added.commit.sha}.`);
  await closed(6);
  await release("v1.1.0");

  return { repository: repo, api: (path) => owner("GET", `/repos/${repo}${path}`) };
}
