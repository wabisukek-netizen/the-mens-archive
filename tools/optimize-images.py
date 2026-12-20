#!/usr/bin/env python3
"""THE MEN'S ARCHIVE: 新規画像の自動最適化（公開前1回実行）。

管理画面でアップロードされた原本（Supabase archive-media、削除しない）から
未生成分だけ取得し、images/ に WebP 2サイズ（large 長辺1600px q82 /
thumb 長辺800px q80）を生成して image-manifest.json を更新する。
生成物とマニフェストをコミットしてデプロイすると、build.mjs が
公開画像を Cloudflare Pages の /images/ から配信する。
マニフェストにない画像は従来の Supabase URL へフォールバックする。

使い方: python3 tools/optimize-images.py [画像ファイル名 ...]
  引数なし: 公開サイトのサイトマップ全ページから参照画像を収集して未生成分を処理
  引数あり: 指定ファイル名（例 abc123.png）だけ処理
依存: Pillow
"""
import hashlib, io, json, re, sys, urllib.request
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
IMG_DIR = ROOT / "images"
MANIFEST = IMG_DIR / "image-manifest.json"
SUPABASE = "https://vgyefpswvnkzhciudium.supabase.co"
SITE = "https://themensarchive.com"
UA = {"User-Agent": "Mozilla/5.0 (image-optimization; site owner)"}
IMG_RE = re.compile(r"https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/archive-media/([A-Za-z0-9._\-/]+)")

def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()

def variant(img, max_w, quality):
    w, h = img.size
    if w > max_w:
        img = img.resize((max_w, round(h * max_w / w)), Image.LANCZOS)
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "WEBP", quality=quality, method=6)
    return buf.getvalue(), img.size

def collect_names():
    names = set()
    for lang in ["ja", "en", "fr", "it", "ko"]:
        try:
            xml = fetch(f"{SITE}/sitemaps/{lang}.xml").decode("utf-8", "ignore")
        except Exception:
            xml = fetch(f"{SITE}/sitemap.xml").decode("utf-8", "ignore")
        for u in re.findall(r"<loc>([^<]+)</loc>", xml):
            try:
                html = fetch(u).decode("utf-8", "ignore")
            except Exception as e:
                print("skip", u, e); continue
            names.update(IMG_RE.findall(html))
    return sorted(names)

def main():
    IMG_DIR.mkdir(exist_ok=True)
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else []
    known = {e["name"] for e in manifest}
    names = sys.argv[1:] or collect_names()
    todo = [n for n in names if n not in known]
    print(f"referenced={len(names)} known={len(known)} new={len(todo)}")
    for name in todo:
        data = fetch(f"{SUPABASE}/storage/v1/object/public/archive-media/{name}")
        img = Image.open(io.BytesIO(data)); img.load()
        stem = Path(name).stem
        entry = {"name": name, "original_bytes": len(data), "width": img.width,
                 "height": img.height, "format": img.format,
                 "sha256": hashlib.sha256(data).hexdigest()}
        for label, max_w, q in [("large", 1600, 82), ("thumb", 800, 80)]:
            blob, size = variant(img, max_w, q)
            (IMG_DIR / f"{stem}-{label}.webp").write_bytes(blob)
            entry[label] = {"path": f"/images/{stem}-{label}.webp", "bytes": len(blob),
                            "width": size[0], "height": size[1]}
        manifest.append(entry)
        print(name, entry["original_bytes"], "->", entry["large"]["bytes"], entry["thumb"]["bytes"])
    manifest.sort(key=lambda e: e["name"])
    MANIFEST.write_text(json.dumps(manifest, indent=1, ensure_ascii=False))
    print("manifest entries:", len(manifest))

if __name__ == "__main__":
    main()
