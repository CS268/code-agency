#!/usr/bin/env python3
"""Traduit un brouillon FR (.md) en chinois simplifie, pour relecture. Ne publie rien.

Usage : python3 translate_zh.py BROUILLON_FR.md [--slug slug-de-l-article-fr]
Ecrit : blog-drafts/zh/<meme nom>.md
Cle API : variable d'environnement MISTRAL_API_KEY (jamais dans le depot ni dans un chat).
"""
import json, os, re, sys, urllib.request, urllib.error

ROOT = os.path.expanduser("~/jcode-agency")
MODEL = os.environ.get("ZH_MODEL", "mistral-large-latest")
KEY = os.environ.get("MISTRAL_API_KEY", "")

def die(msg):
    print("❌ " + msg)
    sys.exit(1)

argv = sys.argv[1:]
slug_arg = None
if "--slug" in argv:
    i = argv.index("--slug")
    if i + 1 >= len(argv):
        die("--slug demande une valeur")
    slug_arg = argv[i + 1]
    del argv[i:i + 2]
args = [a for a in argv if not a.startswith("--")]
if len(args) != 1:
    print(__doc__); sys.exit(1)
if not KEY:
    die("MISTRAL_API_KEY absente. Dans le terminal : read -s 'MISTRAL_API_KEY?Clé : '; export MISTRAL_API_KEY")

draft = os.path.expanduser(args[0])
raw = open(draft, encoding="utf-8").read()
meta = {}
m = re.match(r"\s*---\n(.*?)\n---\s*\n", raw, re.S)
if m:
    for line in m.group(1).split("\n"):
        if ":" in line:
            k, v = line.split(":", 1)
            meta[k.strip()] = v.strip()
    raw = raw[m.end():]
raw = re.sub(r"\n---\n\*\[[^\]]*\]\*\s*$", "", raw, flags=re.S).strip()   # note finale pour l'humain
if not raw.startswith("# ") and meta.get("title"):
    raw = "# " + meta["title"] + "\n\n" + raw
if not raw.startswith("# "):
    die("le brouillon doit commencer par un titre « # … »")
slug = meta.get("slug") or slug_arg
if not slug:
    die("slug inconnu : ajoutez « slug: ... » en tête du brouillon, ou --slug slug-de-l-article-fr")

out_path = os.path.join(ROOT, "blog-drafts", "zh", os.path.basename(draft))
if os.path.exists(out_path):
    die(out_path + " existe déjà — arrêt pour éviter d'écraser.")

SYSTEM = """Tu es traducteur professionnel du français vers le chinois simplifié (zh-CN) pour le blog d'une agence web belge, JCODE Agency.
Règles strictes :
- Traduis tout le texte en chinois simplifié, dans un ton professionnel et accessible.
- Conserve exactement la structure Markdown : mêmes titres (#, ##), mêmes paragraphes, mêmes listes, même gras, mêmes liens.
- Ne modifie JAMAIS une URL ni un chemin de lien ; traduis seulement le texte affiché du lien.
- Garde tels quels : JCODE, JCODE Agency, les noms de produits et d'outils (Studio Marketing, AI Concierge, Cadence BTP, Analytics AI, Stripe, Gumroad, TikTok, Instagram, Reels, Sora, Runway, etc.), les prix, les chiffres, les devises et les formats (9:16).
- N'ajoute rien, ne supprime rien, n'explique rien, n'invente aucune information.
- Réponds uniquement par le Markdown traduit, sans commentaire."""

payload = {"model": MODEL, "max_tokens": 8000, "temperature": 0.2,
           "messages": [{"role": "system", "content": SYSTEM},
                        {"role": "user", "content": raw}]}
req = urllib.request.Request(
    "https://api.mistral.ai/v1/chat/completions", data=json.dumps(payload).encode("utf-8"),
    headers={"content-type": "application/json", "accept": "application/json",
             "authorization": "Bearer " + KEY, "user-agent": "jcode-translate/1.0"})
try:
    with urllib.request.urlopen(req, timeout=240) as r:
        data = json.load(r)
except urllib.error.HTTPError as e:
    die("erreur API %s : %s" % (e.code, e.read().decode("utf-8", "replace")[:300]))
except Exception as e:
    die("appel impossible : %s" % e)
choice = (data.get("choices") or [{}])[0]
if choice.get("finish_reason") == "length":
    die("traduction tronquée (article trop long) — rien n'est écrit.")
content = (choice.get("message") or {}).get("content") or ""
if isinstance(content, list):
    content = "".join(c if isinstance(c, str) else (c.get("text") or "") for c in content)
zh = content.strip()

# ---------- contrôles avant d'écrire ----------
URL_RE = r"https?://[A-Za-z0-9\-._~:/?#@!$&'*+,;=%]+"
def urls(t):
    return set(re.findall(r"\]\(([^)\s]+)\)", t)) | set(u.rstrip(".,;:!?") for u in re.findall(URL_RE, t))
def heads(t):
    return len([l for l in t.split("\n") if l.startswith("#")])
problems = []
if not zh.startswith("# "):
    problems.append("la traduction ne commence pas par un titre « # … »")
if not re.search(r"[\u4e00-\u9fff]", zh):
    problems.append("aucun caractère chinois dans la réponse")
if urls(raw) != urls(zh):
    problems.append("liens différents : source %s / traduction %s" % (sorted(urls(raw) - urls(zh)), sorted(urls(zh) - urls(raw))))
if heads(raw) != heads(zh):
    problems.append("nombre de titres différent : %d / %d" % (heads(raw), heads(zh)))
if problems:
    print("❌ Traduction rejetée, rien n'est écrit :")
    for p in problems:
        print("   - " + p)
    sys.exit(1)

title = zh.split("\n")[0].lstrip("#").strip()
os.makedirs(os.path.dirname(out_path), exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("---\ntitle: %s\nslug: %s\nlang: zh\n---\n\n%s\n" % (title, slug, zh))
print("✅ Brouillon chinois écrit :", out_path)
print("   à relire, puis : python3 publish_article_lang.py %s zh fr=/blog/%s.html [en=...] [nl=...] --check" % (out_path, slug))
