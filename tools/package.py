"""Build a Git marketplace archive and a separate desktop directory candidate."""
import json
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
output = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "dist"
output.mkdir(parents=True, exist_ok=True)
name = "codex-code-mode"
plugin = root / "plugins" / name
manifest_path = ".codex-plugin/plugin.json"
market_path = ".agents/plugins/marketplace.json"
resources = [
    "SKILL.md", "agents/openai.yaml", "references/native.md",
    "references/runtime-api.md", "references/security.md",
    "scripts/query.mjs", "scripts/files.mjs",
]
skill = [f"skills/{name}/{file}" for file in resources]
extras = [
    market_path, ".github/workflows/test.yml", ".gitignore", "README.md",
    "docs/publishing.md", "docs/design.md", "docs/measurement.md",
    "tests/files.test.mjs", "tests/query.test.mjs", "tests/usage.test.mjs",
    "tools/measure.mjs", "tools/usage.mjs", "tools/verify-codex.mjs", "tools/package.py",
]


def checked(base, path):
    file = base / path
    if not file.is_file() or file.resolve() != file:
        raise ValueError(f"Missing or linked resource: {path}")
    return file.read_bytes()


def archive(label, files):
    dest = output / f"{name}-{label}.zip"
    with ZipFile(dest, "w", compression=ZIP_DEFLATED) as bundle:
        for path, data in sorted(files.items()):
            info = ZipInfo(path)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, data, compress_type=ZIP_DEFLATED)
    with ZipFile(dest) as bundle:
        if bundle.testzip() or set(bundle.namelist()) != set(files):
            raise ValueError("Archive verification failed")
    print(dest)


market = json.loads(checked(root, market_path))
entry, = market["plugins"]
manifest = json.loads(checked(plugin, manifest_path))
if (market["name"], entry["name"], entry["source"], manifest["name"]) != (
    "code-mode-tools", name, {"source": "local", "path": f"./plugins/{name}"}, name
):
    raise ValueError("Marketplace entry and plugin manifest disagree")

source = {path: checked(root, path) for path in extras}
for optional in ["LICENSE", "LICENSE.md"]:
    if (root / optional).exists():
        source[optional] = checked(root, optional)
for path in [*skill, manifest_path, "hooks/hooks.json", "hooks/start.mjs"]:
    source[f"plugins/{name}/{path}"] = checked(plugin, path)
archive("marketplace", {f"{name}/{path}": data for path, data in source.items()})

manifest.pop("hooks")
manifest["requires_local_executor"] = True
manifest["interface"]["longDescription"] = (
    "Use the host JavaScript tool for related reads and MCP joins when available. "
    "Search known local files and group log matches with Node.js 22.13 or newer."
)
desktop = {path: checked(plugin, path) for path in skill}
desktop[manifest_path] = (json.dumps(manifest, indent=2) + "\n").encode()
archive("directory", desktop)
