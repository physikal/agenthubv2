---
title: Working with private git repos
description: The ways to clone and push private repositories from a workspace — GitHub App, gh, SSH keys, or a token — and which to reach for.
---

A workspace starts with no git credentials. There are four ways to give it access to private repos; pick by how much you want to manage and whether you're on GitHub.

## At a glance

| Method | Best for | Tokens on disk? | Setup |
|---|---|---|---|
| **GitHub App** (recommended for GitHub) | Any GitHub repo your install can access | No — minted per-operation | One-time, in Integrations |
| **`gh auth login`** | Interactive GitHub work in one session | Yes, in `~/.config/gh` | Per first use |
| **SSH deploy key** | Non-GitHub hosts, or a single repo | Yes, the key you provide | Workspace secret |
| **Personal access token** | Quick one-off, any host | Depends how you store it | Manual |

## GitHub App (recommended)

If your operator has connected a [GitHub App](/docs/integrations/github-app/), git is authenticated transparently and **no token is ever written to the workspace filesystem**. A credential helper fetches a fresh, 1-hour installation token from the AgentHub server on each git operation:

```bash
git clone https://github.com/your-org/private-repo
cd private-repo
# edit, commit…
git push        # just works — the helper mints a token per call
```

There's nothing to set up inside the session — `~/.gitconfig` is wired on session start whenever an installation is active. This is the most secure option because the token's lifetime is a single `git` invocation. See [GitHub App](/docs/integrations/github-app/) for connecting it.

## `gh auth login`

For interactive GitHub work, the [GitHub CLI](/docs/clis/supporting-tools/#gh--github-cli) is on `$PATH`:

```bash
gh auth login          # follow the device/OAuth flow
gh repo clone your-org/private-repo
```

`gh` stores its token in `~/.config/gh/` on your home volume, so it persists across sessions. This also makes `gh pr create`, `gh issue list`, etc. work. Note the token *does* sit on disk here — fine for your own sandbox, but the GitHub App option avoids it entirely.

## SSH deploy key (any host)

For GitLab, Bitbucket, a self-hosted Forgejo, or a single GitHub repo you'd rather scope with a deploy key, store the private key as a [Workspace secret](/docs/web-ui/secrets/#ssh-keys) and write it to disk on session start:

```bash
# After adding the key as a workspace secret named DEPLOY_KEY:
mkdir -p ~/.ssh
echo "$DEPLOY_KEY" > ~/.ssh/id_ed25519
chmod 600 ~/.ssh/id_ed25519
git clone git@github.com:your-org/private-repo.git
```

Add the matching public key as a deploy key (or to your account) on the host. Put the `~/.ssh` setup in `~/.bashrc` if you want it on every session.

## Personal access token

The fallback that works anywhere. Store the token as a workspace secret and use it in the clone URL or a credential helper:

```bash
# token in a workspace secret named GH_PAT
git clone https://x-access-token:${GH_PAT}@github.com/your-org/private-repo
```

Don't paste tokens directly into the terminal or commit them — route them through [Workspace secrets](/docs/web-ui/secrets/#workspace-secrets) so they're stored encrypted and never land in shell history or a file you might commit.

## Which should I use?

- **On GitHub, want it to just work with nothing on disk** → GitHub App.
- **On GitHub, doing interactive CLI work** → `gh auth login`.
- **Not on GitHub, or scoping to one repo** → SSH deploy key.
- **Anything else, quick and dirty** → token via workspace secret.

## Related

- [GitHub App](/docs/integrations/github-app/) — the zero-token-on-disk path.
- [Workspace secrets](/docs/web-ui/secrets/#workspace-secrets) — how to store keys/tokens safely.
- [Security · secrets](/docs/security/overview/#secrets-never-sit-in-plaintext) — why GitHub tokens never persist.
