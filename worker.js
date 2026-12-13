// ConformShop – API d'analyse (Cloudflare Worker). Reçoit { url }, renvoie des lignes JSON en direct.
const ALLOW = ["https://jcode.store", "https://www.jcode.store", "http://localhost:8000", "http://localhost:8123"];
const LIMIT_IP = 3, LIMIT_ALL = 100; // analyses par jour : par visiteur / au total
const MODEL = "mistral-small-latest";
const CMP = /cookiebot|axeptio|onetrust|didomi|tarteaucitron|iubenda|usercentrics|complianz|cookieyes|quantcast|consentmanager|cookie[- ]?consent|(accepter|accept|accepteer)[^<]{0,40}cookies/i;

// [pays, gravité, titre, regex, base légale, conseil, sanction]
const R = [
  ["EU", "ko", "Mentions légales / identité du commerçant", /mentions?\s+l[ée]gales|legal\s+notice|impressum|wettelijke\s+vermeldingen/i, "Directive 2000/31/CE art. 5", "Publie raison sociale, adresse, e-mail, numéro d'entreprise et de TVA.", "Sanctions fixées par chaque État membre"],
  ["EU", "ko", "Politique de confidentialité", /politique\s+de\s+confidentialit|privacy\s*(policy|statement)|privacybeleid|privacyverklaring|\bRGPD\b|\bGDPR\b|\bAVG\b/i, "RGPD art. 13-14", "Indique finalités, durées de conservation, droits et droit de plainte.", "RGPD : jusqu'à 20 M€ ou 4 % du CA mondial"],
  ["EU", "ko", "Bandeau de consentement aux cookies", CMP, "Directive ePrivacy art. 5(3)", "Installe un outil de consentement avec Accepter et Refuser.", "Sanctions fixées par chaque État membre (ex. en France : 150 M€ pour Google, CNIL, 2022)"],
  ["EU", "ko", "Conditions générales de vente", /conditions\s+g[ée]n[ée]rales|\bCGV\b|terms\s+(and|&)\s+conditions|terms\s+of\s+(sale|service)|algemene\s+voorwaarden/i, "Directive 2011/83/UE art. 5-6", "Publie des CGV : prix, livraison, paiement, retours, garanties.", "Sanction civile : nullité des clauses abusives + dommages-intérêts"],
  ["EU", "ko", "Droit de rétractation de 14 jours", /r[ée]tractation|withdrawal|herroeping|bedenktijd/i, "Directive 2011/83/UE art. 6 et 9", "Informe sur le délai de 14 jours et fournis un formulaire type.", "Sanctions fixées par chaque État membre"],
  ["EU", "warn", "Prix toutes taxes comprises", /\bTTC\b|incl(uding|\.)?\s*VAT|incl\.?\s*btw|inclusief\s*btw|TVA\s+incluse/i, "Directive 98/6/CE", "Indique que les prix incluent la TVA.", "Sanctions fixées par chaque État membre"],
  ["EU", "warn", "Garantie légale de 2 ans", /garantie\s+l[ée]gale|legal\s+guarantee|wettelijke\s+garantie|garantie\s+de\s+conformit/i, "Directive (UE) 2019/771", "Rappelle la garantie légale de conformité.", "Sanctions fixées par chaque État membre"],
  ["EU", "warn", "Médiation / règlement des litiges", /m[ée]diat|ombuds|geschillen|dispute\s+resolution|\bADR\b/i, "Directive 2013/11/UE", "Indique l'organisme de règlement des litiges compétent.", "Sanctions fixées par chaque État membre"],
  ["EU", "warn", "Déclaration d'accessibilité", /accessibilit|toegankelijk/i, "Directive (UE) 2019/882 (depuis le 28/06/2025)", "Publie une déclaration d'accessibilité (à vérifier selon le type et la taille du site : l'obligation vise surtout les services de commerce en ligne, avec des exemptions possibles pour les microentreprises).", "Sanctions fixées par chaque État membre"],
  ["BE", "ko", "Numéro d'entreprise BCE/KBO", /\bBCE\b|\bKBO\b|num[ée]ro\s+d['']entreprise|ondernemingsnummer|\b0\d{3}[. ]\d{3}[. ]\d{3}\b/i, "Code de droit économique, livre XII", "Affiche le numéro d'entreprise.", "Sanctions prévues par le Code de droit économique belge"],
  ["BE", "warn", "Mention de l'APD/GBA", /autorit[ée]\s+de\s+protection\s+des\s+donn[ée]es|gegevensbeschermingsautoriteit|\bAPD\b|\bGBA\b/i, "RGPD art. 13(2)(d)", "Indique le droit de plainte auprès de l'APD.", "RGPD : jusqu'à 20 M€ ou 4 % du CA mondial"],
  ["FR", "ko", "Mentions LCEN (SIREN, RCS, capital)", /\bSIRET\b|\bSIREN\b|\bRCS\b|capital\s+social/i, "LCEN art. 6-III", "Ajoute forme juridique, capital, SIREN/RCS, siège.", "Sanctions prévues par la loi française"],
  ["FR", "ko", "Hébergeur et directeur de publication", /h[ée]bergeur|directeur\s+de\s+(la\s+)?publication/i, "LCEN art. 6-III", "Indique l'hébergeur et le directeur de la publication.", "Sanctions prévues par la loi française"],
  ["FR", "ko", "Médiateur de la consommation", /m[ée]diateur/i, "Code de la consommation L612-1", "Indique le médiateur compétent.", "Sanctions prévues par la loi française"],
  ["FR", "warn", "Bouton « Tout refuser » (cookies)", /tout\s+refuser|continuer\s+sans\s+accepter/i, "CNIL délibération 2020-091", "Refuser doit être aussi simple qu'accepter.", "Sanctions prévues par la loi française"],
  ["NL", "ko", "Inschrijving KvK", /\bKvK\b|Kamer\s+van\s+Koophandel/i, "Handelsregisterwet", "Affiche le numéro KvK.", "Amende ACM : jusqu'à 900 000 €"],
  ["NL", "ko", "BTW-nummer", /\bNL\s?\d{9}\s?B\s?\d{2}\b/i, "Burgerlijk Wetboek, boek 3", "Affiche le BTW-nummer.", "Amende Belastingdienst : variable selon infraction"],
  ["NL", "warn", "Cookies : option de refus", /weiger|alles\s+weigeren|alleen\s+noodzakelijke/i, "Telecommunicatiewet art. 11.7a", "Propose de refuser les cookies non essentiels.", "AP : jusqu'à 20 M€ ou 4 % du CA mondial"],
  ["UK", "ko", "Identité de l'entreprise (nom, n° d'enregistrement, siège)", /registered\s+(in\s+england|office|company)|company\s+(number|no\.?|registration)|companies\s+house/i, "Companies Act 2006, E-Commerce Regulations 2002 reg. 6", "Affiche nom, numéro d'enregistrement, siège social et e-mail.", "Sanctions pénales et administratives (Companies Act)"],
  ["UK", "warn", "Numéro de TVA britannique", /\bGB\s?\d{3}\s?\d{4}\s?\d{2}\b|VAT\s+(reg|number|no)/i, "E-Commerce Regulations 2002 reg. 6", "Affiche le numéro de TVA si tu y es assujetti.", "Trading Standards : sanctions civiles et pénales"],
  ["UK", "ko", "Politique de confidentialité", /privacy\s*(policy|notice)/i, "UK GDPR art. 13-14, Data Protection Act 2018", "Détaille finalités, durées, droits et droit de plainte auprès de l'ICO.", "ICO : jusqu'à 17,5 M£ ou 4 % du CA mondial"],
  ["UK", "warn", "Mention de l'ICO", /\bICO\b|information\s+commissioner/i, "UK GDPR art. 13(2)(d)", "Indique le droit de plainte auprès de l'ICO.", "ICO : jusqu'à 17,5 M£ ou 4 % du CA mondial"],
  ["UK", "ko", "Consentement aux cookies", CMP, "PECR reg. 6", "Obtiens le consentement avant les cookies non essentiels, avec option de refus.", "ICO : amendes substantielles (PECR)"],
  ["UK", "ko", "Droit d'annulation de 14 jours", /cancel(l)?ation\s+(right|period)|14\s+days|right\s+to\s+cancel|cooling[- ]off/i, "Consumer Contracts Regulations 2013", "Informe sur le droit d'annulation de 14 jours.", "Trading Standards / CMA : sanctions civiles et pénales"],
  ["UK", "ko", "Conditions générales de vente", /terms\s+(and|&)\s+conditions|terms\s+of\s+(sale|service)/i, "Consumer Contracts Regs 2013, Consumer Rights Act 2015", "Publie des conditions claires et équitables.", "Clauses inapplicables et sanctions Trading Standards"],
  ["UK", "warn", "Retours et remboursements", /(returns?|refund)\s+policy|consumer\s+rights/i, "Consumer Rights Act 2015", "Explique retours et remboursements conformément à la loi.", "Remboursements forcés et sanctions Trading Standards"],
  ["UK", "warn", "Prix tout compris (VAT incluse)", /incl(uding|\.)?\s*VAT|VAT\s+included|inc\.?\s*VAT/i, "DMCC Act 2024 (prix tout compris, depuis avril 2025)", "Affiche des prix tout compris, sans frais cachés.", "CMA : jusqu'à 10 % du CA mondial (DMCC Act 2024)"],
  ["US", "ko", "Politique de confidentialité (CalOPPA)", /privacy\s*(policy|notice)/i, "CalOPPA (Cal. Bus. & Prof. Code §22575)", "Publie une politique de confidentialité accessible depuis chaque page.", "Procureur de Californie : amende par infraction"],
  ["US", "ko", "Lien « Do Not Sell or Share » / « Your Privacy Choices »", /do\s+not\s+sell|your\s+privacy\s+choices|opt[- ]out\s+of\s+(sale|sharing)/i, "CCPA/CPRA, Cal. Civ. Code §1798.135", "Ajoute ce lien si tu vends ou partages des données (selon les seuils de la loi).", "CPPA : 2 500 $ par infraction, 7 500 $ si intentionnelle (montants indexés)"],
  ["US", "warn", "Avis de collecte (Notice at Collection)", /notice\s+at\s+collection|categories\s+of\s+personal\s+information/i, "CCPA/CPRA §1798.100", "Indique les catégories de données collectées et leurs finalités.", "CPPA : 2 500 $ par infraction, 7 500 $ si intentionnelle (montants indexés)"],
  ["US", "ko", "Conditions d'utilisation / de vente", /terms\s+(of\s+(use|service|sale)|and\s+conditions|&\s+conditions)/i, "FTC Act §5 (pratiques loyales)", "Publie des conditions claires : prix, livraison, retours.", "FTC : injonctions et sanctions"],
  ["US", "warn", "Politique de retour et remboursement", /(return|refund)s?\s+policy|returns\s+&\s+refunds/i, "FTC Act §5 et lois d'État", "Affiche les conditions de retour avant l'achat.", "FTC et procureurs d'État : injonctions et sanctions"],
  ["US", "warn", "Délais de livraison annoncés", /shipping\s+(policy|information|times?)|delivery\s+(time|policy)/i, "FTC Mail, Internet or Telephone Order Rule (16 CFR 435)", "Annonce un délai de livraison réaliste avant la commande.", "FTC : pénalités civiles par infraction"],
  ["US", "warn", "Déclaration d'accessibilité (WCAG)", /accessibilit|wcag|ada\s+compliance/i, "ADA Title III (jurisprudence), WCAG 2.1 AA", "Publie une déclaration d'accessibilité et vise WCAG 2.1 AA.", "Actions en justice privées : dommages et frais d'avocat"]
];

const LAW = { EU: "Directive ePrivacy art. 5(3)", UK: "PECR reg. 6 / UK GDPR", US: "CCPA/CPRA et lois d'État" };
const JUR = { EU: "UE (BE, FR, NL)", UK: "Royaume-Uni", US: "États-Unis" };
const SAN = { UK: "ICO : jusqu'à 17,5 M£ ou 4 % du CA mondial (UK GDPR)", US: "CPPA : amende par infraction (CCPA) ; FTC : sanctions" };
const TR = [["Google Analytics/GTM",/googletagmanager\.com\/(gtag\/js|gtm\.js)|google-analytics\.com\/(analytics|ga)\.js/i],["Meta Pixel",/connect\.facebook\.net\/[^"'\s]*fbevents\.js|fbq\(\s*['"]init['"]/i],["Hotjar",/static\.hotjar\.com|hotjar-\d/i],["Microsoft Clarity",/clarity\.ms\/tag/i],["TikTok Pixel",/analytics\.tiktok\.com/i]];

export default {
  async fetch(req, env) {
    const o = req.headers.get("Origin") || "";
    const cors = {"Access-Control-Allow-Origin": ALLOW.includes(o) ? o : ALLOW[0],"Access-Control-Allow-Methods": "POST,OPTIONS","Access-Control-Allow-Headers": "Content-Type"};
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (req.method !== "POST") return new Response("POST uniquement", { status: 405, headers: cors });
    let url, reg = "EU", lang = "fr";
    try { const b = await req.json(); url = new URL(b.url.trim().replace(/^(?!https?:)/, "https://")); if (["EU", "UK", "US"].includes(b.region)) reg = b.region; if (["nl", "en"].includes(b.lang)) lang = b.lang; } catch { return new Response("URL invalide", { status: 400, headers: cors }); }
    const h = url.hostname;
    if (!/^https?:$/.test(url.protocol) || !h.includes(".") || /^[\d.:[]/.test(h) || /(localhost|\.local|\.internal)$/.test(h)) return new Response("URL refusée", { status: 400, headers: cors });
    if (env.RATE) {
      const ip = req.headers.get("CF-Connecting-IP") || "inconnu";
      const day = new Date().toISOString().slice(0, 10);
      const kIp = "ip:" + ip + ":" + day, kAll = "all:" + day;
      const nIp = parseInt((await env.RATE.get(kIp)) || "0", 10);
      const nAll = parseInt((await env.RATE.get(kAll)) || "0", 10);
      if (nIp >= LIMIT_IP) return new Response("Limite quotidienne atteinte, réessayez demain.", { status: 429, headers: cors });
      if (nAll >= LIMIT_ALL) return new Response("Service très sollicité, réessayez demain.", { status: 429, headers: cors });
      await env.RATE.put(kIp, String(nIp + 1), { expirationTtl: 172800 });
      await env.RATE.put(kAll, String(nAll + 1), { expirationTtl: 172800 });
    }
    const { readable, writable } = new TransformStream(), w = writable.getWriter(), enc = new TextEncoder();
    const send = x => w.write(enc.encode(JSON.stringify(x) + "\n"));
    (async () => { try { await scan(url, send, env, reg, lang); } catch (e) { await send({ type: "error", msg: "Site injoignable ou analyse impossible." }); } await w.close(); })();
    return new Response(readable, { headers: { ...cors, "Content-Type": "application/x-ndjson" } });
  }
};

async function get(u) {
  const t = Date.now();
  const r = await fetch(u, { redirect: "follow", headers: { "User-Agent": "ConformShopBot/1.0 (+https://jcode.store)" }, signal: AbortSignal.timeout(9000) });
  return { r, h: (await r.text()).slice(0, 400000), ms: Date.now() - t };
}

async function scan(url, send, env, reg, lang) {
  await send({ type: "step", msg: "Chargement de la page d'accueil" });
  const home = await get(url.href), base = home.r.url, hdr = home.r.headers, bh = new URL(base).host;
  const cookies = (hdr.getSetCookie ? hdr.getSetCookie() : []).map(c => c.split("=")[0].slice(0, 40));
  const perf = { ms: home.ms, kb: Math.round(home.h.length / 1024), scripts: (home.h.match(/<script/gi) || []).length,
    hosts: new Set([...home.h.matchAll(/(?:src|href)=["']https?:\/\/([^/"']+)/gi)].map(m => m[1]).filter(x => x !== bh)).size,
    sec: ["strict-transport-security", "content-security-policy", "x-content-type-options", "referrer-policy"].filter(k => hdr.has(k)).length };
  const links = [...new Set([...home.h.matchAll(/href=["']([^"'#]+)["']/gi)].map(m => { try { return new URL(m[1], base).href; } catch { return null; } })
    .filter(x => x && new URL(x).host === bh && /mention|legal|cgv|condition|terms|voorwaarden|privacy|confidential|cookie|retract|herroep|impressum|accessib|toegankelijk/i.test(x)))].slice(0, 6);
  let text = home.h;
  for (const l of links) { await send({ type: "step", msg: "Lecture de " + new URL(l).pathname }); try { text += "\n" + (await get(l)).h; } catch {} }
  await send({ type: "step", msg: "Analyse de conformité" });
  const det = [reg];
  if (/\.be$/.test(bh) || /\bBE\s?0\d{3}[. ]?\d{3}[. ]?\d{3}\b|\b0\d{3}[. ]\d{3}[. ]\d{3}\b/.test(text) || /(Si[eè]ge|Zetel|registered office)[^<]{0,80}Belgi/i.test(text)) det.push("BE");
  if (/\.fr$/.test(bh) || /\bFR\s?[0-9A-Z]{2}\s?\d{9}\b|SIRET\W{0,12}\d{3}\s?\d{3}\s?\d{3}\s?\d{5}|SIREN\W{0,12}\d{3}\s?\d{3}\s?\d{3}\b/i.test(text) || /(Si[eè]ge|registered office)[^<]{0,80}\bFrance\b/i.test(text)) det.push("FR");
  if (/\.nl$/.test(bh) || /\bNL\s?\d{9}\s?B\s?\d{2}\b|\bKvK\W{0,12}\d{8}\b/i.test(text) || /(Si[eè]ge|Zetel|gevestigd|registered office)[^<]{0,80}(Nederland|Pays-Bas|Netherlands)/i.test(text)) det.push("NL");
  if (det.length === 1) det.push("BE", "FR", "NL");
  if (reg !== "EU") det.splice(1);
  const items = R.filter(r => det.includes(r[0])).map(r => ({ s: r[0], st: r[3].test(text) ? "ok" : r[1], t: r[2], law: r[4], tip: r[5], sanction: r[6] }));
  const tr = [...new Set([...home.h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].flatMap(([, a, b]) => (/consent/i.test(b) && !/\bsrc\s*=/i.test(a)) ? [] : TR.filter(t => t[1].test(a + " " + b)).map(t => t[0])))], seen = [...tr, ...cookies];
  items.push({ s: reg, st: !seen.length ? "ok" : CMP.test(text) ? "warn" : "ko", t: seen.length ? "Traceurs ou cookies dès le chargement : " + seen.join(", ") : "Aucun traceur ni cookie avant consentement", law: LAW[reg], tip: "Bloque tout traceur non essentiel jusqu'au consentement.", sanction: "Sanctions fixées par chaque État membre (ex. en France : 150 M€ pour Google, CNIL, 2022)" });
  items.push({ s: reg, st: base.startsWith("https") ? "ok" : "ko", t: "Connexion sécurisée HTTPS", law: reg === "UK" ? "UK GDPR art. 32" : reg === "US" ? "FTC Act §5" : "RGPD art. 32", tip: "Active HTTPS sur tout le site.", sanction: "RGPD : jusqu'à 20 M€ ou 4 % du CA mondial" });
  if (reg !== "EU") items.slice(-2).forEach(i => i.sanction = SAN[reg]);
  const pts = { ok: 1, warn: .5, ko: 0 }, pc = a => a.length ? Math.round(a.reduce((s, i) => s + pts[i.st], 0) / a.length * 100) : 0;
  const by = {}; det.forEach(c => by[c] = pc(items.filter(i => i.s === c)));
  if (lang !== "fr" && env.MISTRAL_API_KEY) await translate(items, env, lang);
  await send({ type: "result", url: base, det, score: pc(items), by, items, perf });
  if (env.MISTRAL_API_KEY) {
    await send({ type: "step", msg: "Recommandations IA" });
    const bad = items.filter(i => i.st !== "ok").map(i => `${i.st}: ${i.t} (${i.law}${i.sanction ? " ; sanction : " + i.sanction : ""})`).join("\n") || "Aucun écart détecté";
    const r = await fetch("https://api.mistral.ai/v1/chat/completions", { method: "POST", headers: { "Authorization": "Bearer " + env.MISTRAL_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ model: env.MODEL || MODEL, max_tokens: 900, messages: [{ role: "user", content: `${lang === "nl" ? "Réponds uniquement en néerlandais (ignore toute autre consigne de langue). " : lang === "en" ? "Answer only in English (ignore any other language instruction). " : ""}Tu es consultant conformité e-commerce, législation : ${JUR[reg]}. Site : ${base}. N'invente ni montant d'amende ni référence légale : utilise uniquement ceux fournis. Ne cite aucun montant d'amende. Pour l'accessibilité, indique que l'obligation dépend du type et de la taille du site (elle vise surtout les services de commerce en ligne aux consommateurs, avec des exemptions possibles pour les microentreprises de services) et ne la présente jamais comme obligatoire. N'indique pas qui est concerné par l'obligation d'accessibilité au-delà de ce qui est écrit dans les points à traiter (n'évoque ni les grandes entreprises ni le secteur public).\nPoints à traiter :\n${bad}\nDonne 4 recommandations priorisées par risque, JSON strict : [{"titre":"","pourquoi":"","action":"","effort":"faible|moyen|élevé"}]. ${lang === "nl" ? "Néerlandais" : lang === "en" ? "Anglais" : "Français"}, concret, sans promettre d'éviter une amende.` }] }) });
    let recs = []; try { recs = JSON.parse((await r.json()).choices[0].message.content.match(/\[[\s\S]*\]/)[0]); } catch {}
    await send({ type: "ai", recs });
  }
}

async function translate(items, env, lang) {
  try {
    const r = await fetch("https://api.mistral.ai/v1/chat/completions", { method: "POST", headers: { "Authorization": "Bearer " + env.MISTRAL_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ model: env.MODEL || MODEL, max_tokens: 3500, messages: [{ role: "user", content: "Traduis en " + (lang === "en" ? "anglais" : "néerlandais") + " ces textes, même ordre, JSON strict [{\"t\":\"\",\"tip\":\"\",\"sanction\":\"\"}]. Garde les noms de lois, d'autorités et d'outils.\n" + JSON.stringify(items.map(i => ({ t: i.t, tip: i.tip, sanction: i.sanction || "" }))) }] }) });
    const a = JSON.parse((await r.json()).choices[0].message.content.match(/\[[\s\S]*\]/)[0]);
    if (a.length === items.length) items.forEach((i, k) => { i.t = String(a[k].t || i.t); i.tip = String(a[k].tip || i.tip); if (i.sanction) i.sanction = String(a[k].sanction || i.sanction); });
  } catch {}
}
