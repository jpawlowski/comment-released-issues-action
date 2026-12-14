// The differences between GitHub and Gitea or Forgejo, behind one set of methods.

const MAINTAINER_PERMISSIONS = { owner: "OWNER", admin: "COLLABORATOR", write: "COLLABORATOR" };

export function detectProvider(apiUrl) {
  return /\/api\/v1\/?$/.test(apiUrl) ? "gitea" : "github";
}

export function createForge({ provider, client, apiUrl, graphqlUrl, repository }) {
  const base = `${apiUrl.replace(/\/$/, "")}/repos/${repository}`;
  const size = provider === "gitea" ? "limit=50" : "per_page=100";

  let login;
  const shared = {
    releases: () => client.pages(`${base}/releases?${size}`),
    /** The login behind the token, or null where the token cannot say, as GitHub's workflow token cannot. */
    self() {
      login ??= client.get(`${apiUrl.replace(/\/$/, "")}/user`).then(
        (user) => user.login,
        () => null,
      );
      return login;
    },
    issue: (number) => client.get(`${base}/issues/${number}`),
    comments: (number) => client.pages(`${base}/issues/${number}/comments?${size}`),
    comment: (number, body) => client.post(`${base}/issues/${number}/comments`, { body }),
    addLabels: (number, labels) => client.post(`${base}/issues/${number}/labels`, { labels }),
  };
  const names = (files) => files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const toCommit = (c) => ({ sha: c.sha, message: c.commit.message, merge: c.parents?.length > 1 });
  shared.pullFiles = async (number) => names(await client.pages(`${base}/pulls/${number}/files?${size}`));
  shared.pullCommits = async (number) =>
    (await client.pages(`${base}/pulls/${number}/commits?${size}`)).map((commit) => commit.sha);
  const basehead = (from, to) => `${encodeURIComponent(from)}...${encodeURIComponent(to)}`;

  return provider === "gitea" ? gitea() : github();

  function github() {
    return {
      ...shared,
      /** Whether `from` is behind `to` on the same history. */
      async isAncestor(from, to) {
        // Page 2 leaves out the changed files, which the first page always carries.
        const data = await client.get(`${base}/compare/${basehead(from, to)}?per_page=1&page=2`);
        return data.status === "ahead";
      },
      async files(sha) {
        const pages = await client.pages(`${base}/commits/${sha}?per_page=100`, (d) => d.files ?? []);
        return names(pages);
      },
      async commits(from, to) {
        const commits = await client.pages(`${base}/compare/${basehead(from, to)}?per_page=100`, (d) => d.commits);
        return commits.map(toCommit);
      },
      /** The merged pull requests behind the commits, each with the issues linked to it and its commits. */
      async linked(commits, warn) {
        const [owner, name] = repository.split("/");
        const pulls = new Map();
        for (let start = 0; start < commits.length; start += 50) {
          const batch = commits.slice(start, start + 50);
          const fields = batch.map(
            (c, i) => `c${i}: object(oid: "${c.sha}") { ... on Commit { associatedPullRequests(first: 10) { nodes {
              number merged body closingIssuesReferences(first: 50) { nodes { number repository { nameWithOwner } } }
            } } } }`,
          );
          const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`;
          try {
            const answer = await client.query(graphqlUrl, { query, variables: { owner, name } });
            if (answer.errors) throw new Error(answer.errors.map((e) => e.message).join("; "));
            for (const [alias, commit] of Object.entries(answer.data.repository)) {
              for (const node of commit?.associatedPullRequests?.nodes ?? []) {
                if (!node.merged) continue;
                const issues = node.closingIssuesReferences.nodes
                  .filter((issue) => issue.repository.nameWithOwner.toLowerCase() === repository.toLowerCase())
                  .map((issue) => issue.number);
                const pull = pulls.get(node.number) ?? { issues, body: "", description: node.body, shas: [] };
                pull.shas.push(batch[Number(alias.slice(1))].sha);
                pulls.set(node.number, pull);
              }
            }
          } catch (error) {
            warn(
              `Could not look up the pull requests of ${batch.length} commit(s) from ${batch[0].sha}: ${error.message}`,
            );
          }
        }
        return pulls;
      },
      association: async (item) => item.author_association,
    };
  }

  function gitea() {
    const count = async (from, to) => (await client.get(`${base}/compare/${basehead(from, to)}`)).total_commits;
    const associations = new Map();
    let known;
    return {
      ...shared,
      /**
       * A name neither the repository nor its organization has is silently dropped, so it is created first. A label
       * of the repository would shadow the organization's one of the same name.
       */
      async addLabels(number, labels) {
        known ??= await labelNames();
        for (const name of labels.filter((label) => !known.has(label.toLowerCase()))) {
          await client.post(`${base}/labels`, { name, color: "#0e8a16" });
          known.set(name.toLowerCase(), name);
        }
        await shared.addLabels(
          number,
          labels.map((label) => known.get(label.toLowerCase())),
        );
      },
      async isAncestor(from, to) {
        // There is no status field: behind means commits one way and none the other.
        return (await count(from, to)) > 0 && (await count(to, from)) === 0;
      },
      async files(sha) {
        const data = await client.get(`${base}/git/commits/${sha}`);
        return names(data.files ?? []);
      },
      async commits(from, to) {
        const data = await client.get(`${base}/compare/${basehead(from, to)}`);
        return data.commits.map(toCommit);
      },
      /** There is no list of linked issues, so the description is returned to be read for keywords. */
      async linked(commits, warn) {
        const pulls = new Map();
        for (const { sha } of commits) {
          try {
            const found = await client.get(`${base}/commits/${sha}/pull`);
            if (!found.merged) continue;
            const pull = pulls.get(found.number) ?? { issues: [], body: found.body, description: found.body, shas: [] };
            pull.shas.push(sha);
            pulls.set(found.number, pull);
          } catch (error) {
            // 404 is a commit that came without a pull request.
            if (error.status !== 404) warn(`Could not look up the pull request of commit ${sha}: ${error.message}`);
          }
        }
        return pulls;
      },
      /** Gitea reports no author association, so it is derived from the permission on the repository. */
      async association(item) {
        const login = item.user.login;
        if (login.toLowerCase() === repository.split("/")[0].toLowerCase()) return "OWNER";
        if (!associations.has(login)) {
          associations.set(login, permissionOf(login));
        }
        return associations.get(login);
      },
    };

    /** Every label an issue of this repository can carry, by its lower-case name. */
    async function labelNames() {
      const owner = repository.split("/")[0];
      let shared = [];
      try {
        shared = await client.pages(`${apiUrl.replace(/\/$/, "")}/orgs/${owner}/labels?${size}`);
      } catch (error) {
        // The owner is a user, or the token may not read the organization.
        if (error.status !== 403 && error.status !== 404) throw error;
      }
      const own = await client.pages(`${base}/labels?${size}`);
      return new Map([...shared, ...own].map(({ name }) => [name.toLowerCase(), name]));
    }

    async function permissionOf(login) {
      const user = `${base}/collaborators/${encodeURIComponent(login)}`;
      try {
        const { permission } = await client.get(`${user}/permission`);
        return MAINTAINER_PERMISSIONS[permission] ?? "NONE";
      } catch (error) {
        if (error.status !== 403 && error.status !== 404) throw error;
      }
      // Asking for another user's permission takes admin rights; the collaborator list needs less.
      try {
        await client.get(user);
        return "COLLABORATOR";
      } catch (error) {
        if (error.status !== 404) throw error;
        return "NONE";
      }
    }
  }
}
