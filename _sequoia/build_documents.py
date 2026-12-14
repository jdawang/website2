#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["pyyaml>=6", "pillow>=11"]
# ///
"""Build standard.site sidecar documents for sequoia from the rendered Quarto site.

Sequoia (>= 0.5.8) can scan ``.qmd``, but it builds ``textContent`` from the raw source
body, so it would publish R code and miss every computed figure, table and inline R
value. This script writes one document per post into ``_sequoia/content/`` instead, with
metadata taken from the Quarto source front matter and the text taken as plaintext from
the *rendered* HTML. The text goes in the ``textContent`` front-matter field
(``textContentField`` in sequoia.json), which sequoia publishes verbatim; a markdown body
would go through remark, which escapes ``_`` and eats HTML- and LaTeX-looking text.

Publishing happens in CI, on pushes to main, from the same ``_site`` that is deployed
(see .github/workflows/build-and-deploy.yml). ``.sequoia-state.json`` is not in main: CI
fetches it from, and saves it back to, the ``sequoia-state`` branch. The steps are:

    uv run --script _sequoia/build_documents.py --reconcile   # main, before publishing
    sequoia publish
    uv run --script _sequoia/build_documents.py --verify      # main, before deploying
    uv run --script _sequoia/build_documents.py --report      # PRs: what merging publishes
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import html
import json
import re
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
from io import BytesIO
from pathlib import Path

import yaml
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "_site"
CONTENT = ROOT / "_sequoia" / "content"
STATE = ROOT / ".sequoia-state.json"
SEQUOIA_CONFIG = ROOT / "sequoia.json"

# sequoia's validatePost rejects any cover >= 1MB outright, and several of ours are
# multi-megabyte originals, so downscale into this budget.
COVER_MAX_BYTES = 900_000
COVER_MAX_WIDTH = 1200

PLC_DIRECTORY = "https://plc.directory"
DOCUMENT_COLLECTION = "site.standard.document"
# Written in place of a real hash when --reconcile restores a lost state entry: it can never
# match, so sequoia sees the post as changed and *updates* the existing record.
RECONCILED_HASH = "reconciled-from-pds"

# Non-greedy: Quarto emits exactly one <main> and never nests it, so stopping at the
# first </main> is correct and avoids swallowing anything that follows.
OG_IMAGE_RE = re.compile(r'<meta property="og:image" content="([^"]+)"')
MAIN_RE = re.compile(
    r'<main[^>]*id="quarto-document-content"[^>]*>(.*?)</main>', re.DOTALL
)
# Dropped wholesale: their text content is code or binary, never prose.
DROP_ELEMENTS = ("script", "style", "noscript", "svg")


def fail(msg: str) -> None:
    sys.exit(f"error: {msg}")


def post_paths() -> list[str]:
    """Blog post output paths, in listing order, from Quarto's own listing manifest."""
    manifest = SITE / "listings.json"
    if not manifest.exists():
        fail(f"{manifest} not found - run `quarto render` first")
    listings = json.loads(manifest.read_text())
    for listing in listings:
        if listing["listing"] == "/blog.html":
            return listing["items"]
    fail("no /blog.html listing in _site/listings.json")


def source_file(slug_dir: Path) -> Path:
    """The Quarto source for a post.

    ``.md`` wins over ``.qmd`` because that is what _quarto.yml renders where both
    exist (blog/2022/election-maps-2022 has its index.qmd explicitly excluded).
    """
    for name in ("index.md", "index.qmd"):
        candidate = ROOT / slug_dir / name
        if candidate.exists():
            return candidate
    fail(f"no index.md or index.qmd under {slug_dir}")


def read_front_matter(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    match = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n", text, re.DOTALL)
    if not match:
        fail(f"no YAML front matter in {path}")
    try:
        return yaml.safe_load(match.group(1)) or {}
    except yaml.YAMLError as exc:
        fail(f"cannot parse front matter in {path}: {exc}")


def cover_source(html_path: Path, site_url: str) -> str | None:
    """The cover Quarto actually chose for the post, as a path under _site.

    Reading og:image rather than the source front matter matters: most posts set no
    ``image:`` at all and Quarto picks the first figure from the rendered page, and the
    few that do set one may spell it site-absolute. Returns None for remote images.
    """
    match = OG_IMAGE_RE.search(html_path.read_text(encoding="utf-8"))
    if not match:
        return None
    url = match.group(1)
    return url.removeprefix(site_url).lstrip("/") if url.startswith(site_url) else None


def extract_text(html_path: Path) -> str:
    """Plaintext of the article body, per the lexicon's "no markdown" requirement."""
    source = html_path.read_text(encoding="utf-8")
    match = MAIN_RE.search(source)
    if not match:
        fail(f"no <main id=quarto-document-content> in {html_path}")
    body = match.group(1)
    for tag in DROP_ELEMENTS:
        body = re.sub(rf"<{tag}\b.*?</{tag}>", "", body, flags=re.DOTALL | re.IGNORECASE)
    text = html.unescape(re.sub(r"<[^>]+>", " ", body))
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def normalize_date(value) -> str:
    """Render any of Quarto's date spellings as the ISO form sequoia's Date() wants."""
    if isinstance(value, dt.datetime):
        return value.isoformat()
    if isinstance(value, dt.date):
        return value.isoformat()
    if isinstance(value, str) and value.strip():
        return value.strip()
    fail(f"unusable date: {value!r}")


def build_cover(src: Path, dest: Path) -> int:
    """Copy the cover image to dest, downscaling until it fits the blob budget."""
    if src.stat().st_size <= COVER_MAX_BYTES and src.suffix.lower() in {".jpg", ".jpeg"}:
        shutil.copyfile(src, dest)
        return dest.stat().st_size

    with Image.open(src) as img:
        img = img.convert("RGB")
        if img.width > COVER_MAX_WIDTH:
            height = round(img.height * COVER_MAX_WIDTH / img.width)
            img = img.resize((COVER_MAX_WIDTH, height), Image.LANCZOS)
        for quality in (88, 80, 72, 64, 55, 45):
            buffer = BytesIO()
            img.save(buffer, "JPEG", quality=quality, optimize=True, progressive=True)
            if buffer.tell() <= COVER_MAX_BYTES:
                dest.write_bytes(buffer.getvalue())
                return dest.stat().st_size
    fail(f"cannot fit {src} under {COVER_MAX_BYTES} bytes")


def render_document(meta: dict, text: str) -> str:
    """Serialize the sidecar. JSON strings are valid YAML double-quoted scalars.

    ``atUri`` must be carried forward: sequoia decides update-vs-create from it, so
    dropping it would duplicate every post. When sequoia does create a record it
    rewrites the whole front matter with js-yaml, which this layout cannot match byte
    for byte, so a newly created post needs one more build + publish pass before its
    stored hash matches what this script generates. CI always runs that second pass.
    """
    lines = ["---"]
    for key in ("title", "date", "description"):
        if meta.get(key):
            lines.append(f"{key}: {json.dumps(str(meta[key]), ensure_ascii=False)}")
    if meta.get("categories"):
        tags = ", ".join(json.dumps(str(t), ensure_ascii=False) for t in meta["categories"])
        lines.append(f"categories: [{tags}]")
    if meta.get("image"):
        lines.append(f"image: {meta['image']}")
    lines.append(f"textContent: {json.dumps(text, ensure_ascii=False)}")
    if meta.get("atUri"):
        lines.append(f'atUri: "{meta["atUri"]}"')
    lines.append("---")
    return "\n".join(lines) + "\n"


def load_at_uris() -> dict[str, str]:
    """slug -> atUri for everything already published, so regenerating never re-creates."""
    if not STATE.exists():
        return {}
    state = json.loads(STATE.read_text())
    return {
        entry["slug"]: entry["atUri"]
        for entry in state.get("posts", {}).values()
        if entry.get("slug") and entry.get("atUri")
    }


def fetch_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": "sequoia-adapter"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        fail(f"cannot fetch {url}: {exc}")


def published_records(publication_uri: str) -> dict[str, str]:
    """Record path -> AT URI for every document of this publication on the PDS.

    Uses the public com.atproto.repo.listRecords, so it needs no credentials.
    """
    did = publication_uri.removeprefix("at://").split("/", 1)[0]
    if not did.startswith("did:plc:"):
        fail(f"cannot resolve {did}: only did:plc is supported")
    services = fetch_json(f"{PLC_DIRECTORY}/{did}").get("service", [])
    pds = next(
        (s["serviceEndpoint"] for s in services if s.get("id") == "#atproto_pds"), None
    )
    if pds is None:
        fail(f"no #atproto_pds service in the DID document of {did}")

    records: dict[str, str] = {}
    cursor = None
    while True:
        params = {"repo": did, "collection": DOCUMENT_COLLECTION, "limit": 100}
        if cursor:
            params["cursor"] = cursor
        page = fetch_json(
            f"{pds.rstrip('/')}/xrpc/com.atproto.repo.listRecords?"
            + urllib.parse.urlencode(params)
        )
        for record in page.get("records", []):
            value = record.get("value", {})
            path = value.get("path")
            if value.get("site") != publication_uri or not path:
                continue
            if path in records:
                print(
                    f"warning: duplicate records for {path}: {records[path]} and "
                    f"{record['uri']} - delete one",
                    file=sys.stderr,
                )
                continue
            records[path] = record["uri"]
        cursor = page.get("cursor")
        if not cursor or not page.get("records"):
            return records


def reconcile_state(slugs: list[str], publication_uri: str) -> None:
    """Restore state entries for posts that have a record on the PDS but none in state.

    Sequoia *creates* a record for any post missing from state, whatever its front
    matter says, so a lost state entry (a run killed between creating a record and
    saving state, say) would otherwise produce a duplicate on the next publish. With
    the entry restored under a hash that cannot match, sequoia updates instead.
    """
    state = json.loads(STATE.read_text()) if STATE.exists() else {"posts": {}}
    posts = state.setdefault("posts", {})
    known = {entry.get("slug") for entry in posts.values()}
    records = published_records(publication_uri)

    restored = 0
    for slug in slugs:
        uri = records.get(f"/{slug}/")
        if slug in known or uri is None:
            continue
        key = str((CONTENT / slug / "index.md").relative_to(ROOT))
        posts[key] = {
            "contentHash": RECONCILED_HASH,
            "atUri": uri,
            "lastPublished": dt.datetime.now(dt.timezone.utc).isoformat(),
            "slug": slug,
        }
        restored += 1
        print(f"reconcile: restored lost state entry for {slug} -> {uri}")

    if restored:
        # Same serialization as sequoia's saveState: JSON.stringify(state, null, 2).
        STATE.write_text(json.dumps(state, indent=2, ensure_ascii=False))
    print(
        f"reconcile: {len(records)} records on the PDS, "
        f"{restored} missing state entr{'y' if restored == 1 else 'ies'} restored"
    )


def content_hash(document: Path, cover: Path | None) -> str:
    """Sequoia's getContentHash (0.5.8): SHA-256 over the file, then the base64 cover."""
    digest = hashlib.sha256(document.read_bytes())
    if cover is not None:
        digest.update(base64.b64encode(cover.read_bytes()))
    return digest.hexdigest()


def verify_publish_state(
    generated: dict[str, tuple[Path, Path | None]], strict: bool
) -> int:
    """Check the freshly generated documents against the publish state.

    This mirrors sequoia's own create/update/skip decision without needing
    credentials: it hashes each document the way `getContentHash` does and compares
    against `.sequoia-state.json`. On main (``strict``) this runs right after the
    publish step, and anything that does not line up means that step did not publish
    everything: `sequoia publish` exits 0 even when posts fail. On a PR it is just a
    preview of what merging will publish.
    """
    if not STATE.exists():
        print(
            f"error: {STATE.name} is missing - fetch it from the sequoia-state branch",
            file=sys.stderr,
        )
        return 1 if strict else 0

    state = json.loads(STATE.read_text()).get("posts", {})
    unpublished, changed = [], []
    for rel, (document, cover) in sorted(generated.items()):
        entry = state.get(rel)
        if entry is None:
            unpublished.append(rel)
        elif content_hash(document, cover) != entry.get("contentHash"):
            changed.append(rel)
    stale = sorted(set(state) - set(generated))

    for rel in unpublished:
        print(f"never published:            {rel}", file=sys.stderr)
    for rel in changed:
        print(f"changed since publish:      {rel}", file=sys.stderr)
    for rel in stale:
        print(f"stale entry (post renamed): {rel}", file=sys.stderr)

    problems = len(unpublished) + len(changed) + len(stale)
    if problems and not strict:
        print(
            f"\n{problems} document(s) will be published when this is merged to main.",
            file=sys.stderr,
        )
        return 0
    if problems:
        print(
            f"\n{problems} document(s) out of sync with the published records after the\n"
            "publish step. Look in its log for 'Errors:' or a cover over 1MB, then re-run\n"
            "the latest main run. A stale entry means a post was renamed or removed:\n"
            "delete its record and its entry on the sequoia-state branch.",
            file=sys.stderr,
        )
        return 1

    print(f"publish state is up to date ({len(generated)} documents)")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--verify",
        action="store_true",
        help="write, then fail if any document is unpublished or changed since publish",
    )
    mode.add_argument(
        "--report",
        action="store_true",
        help="write, then list what is unpublished or changed, without failing",
    )
    parser.add_argument(
        "--reconcile",
        action="store_true",
        help="first restore state entries for posts already on the PDS (run before publish)",
    )
    args = parser.parse_args()

    config = json.loads(SEQUOIA_CONFIG.read_text())
    site_url = config["siteUrl"]
    # "/blog/2026/q3-building-permits/index.html" -> "blog/2026/q3-building-permits"
    slugs = [item.strip("/").rsplit("/", 1)[0] for item in post_paths()]
    if args.reconcile:
        reconcile_state(slugs, config["publicationUri"])
    at_uris = load_at_uris()
    warnings: list[str] = []
    rows: list[tuple[str, int, str]] = []
    generated: dict[str, tuple[Path, Path | None]] = {}

    if CONTENT.exists():
        shutil.rmtree(CONTENT)

    for slug in slugs:
        html_path = SITE / f"{slug}/index.html"
        if not html_path.exists():
            fail(f"{html_path} missing - is _site stale?")

        source = source_file(Path(slug))
        front = read_front_matter(source)
        body = extract_text(html_path)
        out_dir = CONTENT / slug

        meta = {
            "title": front.get("title"),
            "date": normalize_date(front.get("date")),
            "description": front.get("description"),
            "categories": front.get("categories") or [],
            "atUri": at_uris.get(slug),
        }
        if not meta["title"]:
            fail(f"{source} has no title")

        cover_note, cover = "-", None
        relative_cover = cover_source(html_path, site_url)
        if relative_cover is None:
            warnings.append(f"{slug}: no local cover image, publishing without one")
        else:
            cover_src = SITE / relative_cover
            if not cover_src.exists():
                warnings.append(f"{slug}: cover {relative_cover} missing from _site, skipping")
            else:
                out_dir.mkdir(parents=True, exist_ok=True)
                cover = out_dir / "cover.jpg"
                size = build_cover(cover_src, cover)
                # Relative to contentDir, where sequoia's resolveImagePath finds it.
                meta["image"] = f"{slug}/cover.jpg"
                cover_note = f"{size // 1024}K"

        out_dir.mkdir(parents=True, exist_ok=True)
        document = out_dir / "index.md"
        document.write_text(render_document(meta, body), encoding="utf-8")
        # Key it the way sequoia keys its state: relative to the config directory.
        generated[str(document.relative_to(ROOT))] = (document, cover)

        rows.append((slug, len(body), cover_note))

    width = max(len(slug) for slug, _, _ in rows)
    for slug, length, cover in rows:
        marker = "+" if slug in at_uris else " "
        print(f"{marker} {slug:<{width}}  {length:>6} chars  cover {cover}")
    for warning in warnings:
        print(f"warning: {warning}", file=sys.stderr)
    print(f"\nwrote {len(rows)} documents to {CONTENT.relative_to(ROOT)}"
          f" ({len(at_uris)} already published)")

    if args.verify or args.report:
        sys.exit(verify_publish_state(generated, strict=args.verify))


if __name__ == "__main__":
    main()
