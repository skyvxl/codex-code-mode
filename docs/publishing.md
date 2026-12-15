# Publish Codex Code Mode

Use the GitHub marketplace to share the plugin with its optional startup hook. For a listing in the OpenAI directory, submit the separate desktop package for review.

## Check the release

Run these commands from the repository root. The local tests need Node.js 22.13 or later. The integration checks use Codex CLI on macOS or Linux. Packaging uses the Python 3.10+ standard library.

```sh
node --test
node tools/measure.mjs
node tools/verify-codex.mjs cli
node tools/verify-codex.mjs untrusted
python3 tools/package.py
```

The build creates two archives in `dist/`.

| Archive | Contents |
| --- | --- |
| `codex-code-mode-marketplace.zip` | Repository, marketplace index, plugin, hook, tests, and guides |
| `codex-code-mode-directory.zip` | Desktop submission candidate with the skill, reader, and `.codex-plugin/plugin.json` at the ZIP root. No hook. |

Update the file list in [tools/package.py](../tools/package.py) when adding resources. Review the archive contents before sharing. Keep credentials and private execution logs out of both packages.

## Share through GitHub

1. Extract the marketplace archive or use the source directory. Keep the [marketplace index](../.agents/plugins/marketplace.json) and [plugin](../plugins/codex-code-mode) in place, including the hidden `.agents` and `.codex-plugin` directories. GitHub needs the extracted source tree.
2. Choose a license and include it in the commit. The package leaves licensing and publisher identity to the owner. Add verified author details and the repository URL to the [manifest](../plugins/codex-code-mode/.codex-plugin/plugin.json) if desired.
3. Create an empty GitHub repository named `codex-code-mode`. For a fresh checkout without Git history, run the commands below. Replace `OWNER` with the GitHub user or organization. If you already have a repository, keep its history, branch, and remote.

```sh
git init -b main
git add .agents .github .gitignore README.md docs plugins tests tools
git add LICENSE
git status --short
git diff --cached --stat
```

Adjust the license filename if needed. Review the staged files before publishing.

```sh
git commit -m "Add the Codex Code Mode plugin and marketplace"
git remote add origin https://github.com/OWNER/codex-code-mode.git
git push -u origin main
```

Once CI passes, you can tag the tested version and push that tag. Share these commands with users after replacing `OWNER`.

```sh
codex plugin marketplace add OWNER/codex-code-mode
codex plugin add codex-code-mode@code-mode-tools
```

To pin a published tag, append its ref to the first command, for example `--ref v0.1.1`. Each user reviews the installed hook in `/hooks`. See [marketplace sources](https://developers.openai.com/plugins/build/plugins) and [hook trust](https://learn.chatgpt.com/docs/hooks). Organization policies may restrict access to third-party plugins.

For a new release, bump the manifest version, repeat the checks, and publish the changes. Users can refresh the source with `codex plugin marketplace upgrade code-mode-tools` and check the installed version. If a client keeps the old copy, remove and reinstall just this plugin. Users who pinned a release must select the new tag.

## Submit to the OpenAI directory

The desktop archive targets **Skills only** and sets `requires_local_executor` to `true` because the reader runs locally. The skill supports discovery and explicit invocation without a hook. The package includes no MCP server. See the [desktop submission guide](https://developers.openai.com/plugins/deploy/desktop-only) and [packaging rules](https://developers.openai.com/plugins/build/plugins).

1. Test a clean desktop installation. Try a single file, several logs, and a query across authorized MCP connections.
2. Prepare the publisher identity, icon, contact details, public URLs, and privacy information requested by the portal.
3. Sign in with submission access and verify your individual or business identity. Follow the [submission guide](https://developers.openai.com/plugins/deploy/submission) to upload `codex-code-mode-directory.zip`.
4. Resolve the portal's findings and submit for review. If the portal rejects the local execution field, check your organization's eligibility in the desktop guide.
5. After approval, confirm publication in the portal. Upload a new package for skill or metadata changes.

The included desktop archive has not been reviewed by the portal.
