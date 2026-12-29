// Envoi des notifications de https://justdorith.github.io/runs-virtuels/ (Cloudflare Workers, offre gratuite).
// Chaque minute : prévient 30 minutes avant un run et, en journée, quand de nouveaux runs apparaissent dans runs.json.
// Gardé par abonné : l'adresse d'envoi créée par son navigateur et ses deux choix. Ni nom, ni numéro, ni adresse IP.
import { DurableObject } from "cloudflare:workers";

const SITE = "https://justdorith.github.io", PAGE = SITE + "/runs-virtuels/", LISTE = PAGE + "runs.json";
const MIN = 6e4, LOT = 20, PLACES = 5000;
// seuls services de notification acceptés : Google, Mozilla, Apple, Microsoft
const SERVICES = /^(fcm\.googleapis\.com|jmt17\.google\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// groupes qui ne publient leurs runs sur adidas.fr qu'au départ : rappel aussi pour leurs soirs habituels, à confirmer dans l'app. jours (0 = dimanche) et h : jour et heure UTC du départ. Même réglage dans index.html
const HABITUELS = [{ groupe: "Buenos Aires", groupeId: "76453e06-ffcb-47cb-a250-e349c1c590ae", jours: [1, 2, 4, 6], h: 23, duree: 120 }];
// un abonnement tout neuf est parfois refusé (404 ou 410) le temps que Google le reconnaisse : on insiste, en secondes, pendant 40 minutes environ
const INSISTE = [5, 10, 20, 40, 60, 120, 300, 600, 1200], RELANCE = [60, 180, 540];
// réglages d'essai, absents en ligne
const essai = env => (env.ESSAI ? JSON.parse(env.ESSAI) : {});

// ---------- textes ----------
const f = (t, o) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", ...o }).format(t);
const heure = t => {
  const [h, m] = f(t, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).split(":");
  return +h || +m ? +h + "h" + (+m ? m : "") : "minuit";
};
const maj = s => s[0].toUpperCase() + s.slice(1);
const long = t => f(t, { weekday: "long", day: "numeric", month: "long" });
const court = t => f(t, { weekday: "short", day: "numeric", month: "short" });
const nom = r => r.titre + (r.km ? ` (${String(r.km).replace(".", ",")} km)` : "") + (r.prevu ? " (à confirmer)" : "");
const ouverture = r => r.d - 30 * MIN;
const liste = (l, texte) => l.slice(0, 4).map(texte).join("\n") + (l.length > 4 ? `\net ${l.length - 4} autre${l.length > 5 ? "s" : ""}` : "");

function rappel(l, t) {
  if (l.length > 1) return ["avant", `${l.length} validations ouvertes`, liste(l, r => `${nom(r)}, début à ${heure(r.d)}`)];
  const [r] = l;
  if (r.prevu) return ["avant", nom(r), `Soir habituel de ce groupe. Si le run est dans l'app, la validation est ouverte. Début à ${heure(r.d)}.`];
  return ["avant", `Validation ouverte : ${nom(r)}`, `Valide dans l'app adidas Running. Le run ${t < r.d ? "commence" : "a commencé"} à ${heure(r.d)}.`];
}
function annonce(l) {
  if (l.length > 1) return ["nouveaux", `${l.length} nouveaux runs virtuels`, liste(l, r => `${nom(r)}, ${court(r.d)}`)];
  const [r] = l, v = ouverture(r), veille = long(v) !== long(r.d);
  return ["nouveaux", `Nouveau run : ${nom(r)}`, `${maj(long(r.d))}, de ${heure(r.d)} à ${heure(r.e)}. Validation ${veille ? f(v, { weekday: "long" }) + " " : ""}dès ${heure(v)}.`];
}
function accueil(avant, nouveaux, suivant) {
  const quoi = [avant && "30 minutes avant chaque run", nouveaux && "à l'arrivée de nouveaux runs"].filter(Boolean).join(" et ");
  return ["accueil", "Notifications activées", `Tu recevras un message ${quoi}.` + (avant && suivant ? ` Prochaine validation : ${long(ouverture(suivant))} à ${heure(ouverture(suivant))}.` : "")];
}
// format lu directement par Safari (« declarative web push »), et par sw.js ailleurs
const message = ([tag, title, body]) => JSON.stringify({ web_push: 8030, notification: { title, body, navigate: PAGE, lang: "fr", tag } });

// ---------- liste des runs : une donnée, nettoyée avant usage ----------
function runs(l, t) {
  const net = (s, n) => [...String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim()].slice(0, n).join("");
  return (Array.isArray(l) ? l : []).slice(0, 200)
    .map(r => ({ id: String(r?.id), g: String(r?.groupeId), titre: net(r?.titre, 80), km: r?.km > 0 && r.km < 1000 ? Number(r.km) : 0, d: Date.parse(r?.debut), e: Date.parse(r?.fin) }))
    .filter(r => UUID.test(r.id) && r.titre && r.e > r.d && r.e > t)
    .sort((a, b) => a.d - b.d || a.e - b.e);
}

// soirs habituels, de la veille à 7 jours, sauf si un vrai run du groupe est déjà dans la liste autour de la même heure
function prevus(l, t) {
  const o = [];
  for (const g of HABITUELS) for (let i = -1; i < 8; i++) {
    const a = new Date(t + i * 1440 * MIN), d = Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate(), g.h), e = d + g.duree * MIN;
    if (g.jours.includes(new Date(d).getUTCDay()) && e > t && !l.some(r => r.g === g.groupeId && Math.abs(r.d - d) < 360 * MIN))
      o.push({ id: "prevu-" + g.groupeId, g: g.groupeId, titre: "Run de " + g.groupe, km: 0, d, e, prevu: true });
  }
  return o;
}
const agenda = (l, t) => [...l, ...prevus(l, t)].sort((a, b) => a.d - b.d || a.e - b.e);

// ---------- chiffrement et signature (RFC 8291 et 8292) ----------
const te = new TextEncoder();
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const oct = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const colle = (...l) => { const r = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of l) { r.set(x, i); i += x.length; } return r; };
const derive = async (secret, salt, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info },
  await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]), n * 8));
const cleAbonne = p => crypto.subtle.importKey("raw", oct(p), { name: "ECDH", namedCurve: "P-256" }, false, []);

async function chiffre(texte, p256dh, auth) {
  const sel = crypto.getRandomValues(new Uint8Array(16));
  const moi = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", moi.publicKey));
  const commun = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await cleAbonne(p256dh) }, moi.privateKey, 256));
  const ikm = await derive(commun, oct(auth), colle(te.encode("WebPush: info\0"), oct(p256dh), pub), 32);
  const cle = await crypto.subtle.importKey("raw", await derive(ikm, sel, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await derive(ikm, sel, te.encode("Content-Encoding: nonce\0"), 12);
  const corps = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cle, colle(te.encode(texte), new Uint8Array([2]))));
  return colle(sel, new Uint8Array([0, 0, 16, 0, 65]), pub, corps);
}

// ---------- le service : un seul objet, qui garde les abonnés et la file d'envoi ----------
export class Agence extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.jetons = new Map();
    this.debit = new Map();
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS abonnes(endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, avant INTEGER NOT NULL, nouveaux INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS file(id INTEGER PRIMARY KEY AUTOINCREMENT, endpoint TEXT NOT NULL, message TEXT NOT NULL, limite INTEGER NOT NULL, bienvenue INTEGER NOT NULL DEFAULT 0, essais INTEGER NOT NULL DEFAULT 0, apres INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS faits(cle TEXT PRIMARY KEY, quand INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS reglages(nom TEXT PRIMARY KEY, valeur TEXT NOT NULL);`);
      let c = this.lis("cles");
      if (!c) {
        const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
        c = { privee: await crypto.subtle.exportKey("jwk", k.privateKey), publique: b64(await crypto.subtle.exportKey("raw", k.publicKey)) };
        this.mets("cles", c);
      }
      this.publique = c.publique;
      this.privee = await crypto.subtle.importKey("jwk", c.privee, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    });
  }
  lis(n) { const [r] = this.sql.exec("SELECT valeur FROM reglages WHERE nom=?", n); return r ? JSON.parse(r.valeur) : null; }
  mets(n, v) { this.sql.exec("INSERT OR REPLACE INTO reglages VALUES(?,?)", n, JSON.stringify(v)); }
  fait(c) { return [...this.sql.exec("SELECT 1 FROM faits WHERE cle=?", c)].length > 0; }
  note(c, t) { this.sql.exec("INSERT OR IGNORE INTO faits VALUES(?,?)", c, t); }
  compte(ou = "1") { return this.sql.exec(`SELECT COUNT(*) AS n FROM abonnes WHERE ${ou}`).one().n; }

  // ----- chaque minute -----
  async tic(t = Date.now()) {
    if (t - (this.lis("lu") ?? 0) >= (essai(this.env).relire ?? 10 * MIN)) await this.relis(t);
    this.previens(t);
    await this.envoie();
  }
  async relis(t) {
    try {
      const r = await fetch(`${essai(this.env).liste ?? LISTE}?n=${t}`, { headers: { "User-Agent": "runs-virtuels-notifs" }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error("runs.json illisible, code " + r.status);
      const j = await r.json();
      if (!Array.isArray(j.runs)) throw new Error("runs.json sans liste");
      this.mets("runs", runs(j.runs, t));
      this.mets("lu", t);
      this.sql.exec("DELETE FROM faits WHERE quand<?", t - 90 * 1440 * MIN);
    } catch (e) { this.mets("erreur", { quand: t, quoi: String(e?.message ?? e).slice(0, 200) }); }
  }
  previens(t) {
    const l = (this.lis("runs") ?? []).filter(r => r.e > t);
    // premier passage : les runs déjà affichés ne sont pas des nouveautés
    if (!this.lis("amorce")) {
      if (this.lis("lu") === null) return;
      for (const r of l) this.note("connu:" + r.id, t);
      this.mets("amorce", t);
    }
    // l'aide adidas place la fin de la validation 30 minutes après le début : au-delà, plus rien à envoyer
    // soir habituel déjà annoncé : le vrai run, qui arrive dans la liste au départ, ne sonne pas une deuxième fois
    const ouverts = agenda(l, t).filter(r => t >= ouverture(r) && t < r.d + 30 * MIN && !this.fait(`avant:${r.id}:${r.d}`) && !this.fait(`avant:prevu-${r.g}:${r.d}`));
    if (ouverts.length) {
      this.diffuse(rappel(ouverts, t), "avant=1", Math.max(...ouverts.map(r => r.d)) + 30 * MIN, t);
      for (const r of ouverts) this.note(`avant:${r.id}:${r.d}`, t);
    }
    // nouveaux runs : jamais la nuit, même si un scan tourne à ce moment-là
    const h = +f(t, { hour: "2-digit", hourCycle: "h23" }).slice(0, 2), neufs = h >= 9 && h < 21 ? l.filter(r => !this.fait("connu:" + r.id)) : [];
    if (neufs.length) {
      // déjà ouvert à la validation : ceux qui ont les deux choix viennent d'être prévenus juste au-dessus
      const utiles = neufs.filter(r => t < r.d + 30 * MIN), avenir = utiles.filter(r => t < ouverture(r));
      if (avenir.length) this.diffuse(annonce(avenir), "nouveaux=1 AND avant=1", t + 720 * MIN, t);
      if (utiles.length) this.diffuse(annonce(utiles), "nouveaux=1 AND avant=0", t + 720 * MIN, t);
      for (const r of neufs) this.note("connu:" + r.id, t);
    }
  }
  diffuse(m, qui, limite, t) {
    const abonnes = this.compte(qui);
    if (!abonnes) return;
    this.sql.exec(`INSERT INTO file(endpoint,message,limite) SELECT endpoint,?,? FROM abonnes WHERE ${qui}`, message(m), limite);
    this.mets("envois", [{ quand: t, quoi: m[1], abonnes }, ...(this.lis("envois") ?? [])].slice(0, 10));
  }

  // ----- file d'envoi : petits lots, pour rester dans les limites de l'offre gratuite -----
  async envoie() {
    if (this.occupe) return;
    this.occupe = true;
    try {
      const t = Date.now();
      this.sql.exec("DELETE FROM file WHERE limite<=?", t);
      const lot = [...this.sql.exec("SELECT f.*, a.p256dh, a.auth FROM file f JOIN abonnes a ON a.endpoint=f.endpoint WHERE f.apres<=? ORDER BY f.id LIMIT ?", t, LOT)];
      const b = this.lis("bilan") ?? { recues: 0, partis: 0, echecs: 0 };
      await Promise.all(lot.map(async x => {
        const [code, detail] = await this.pousse(x, t);
        if (code >= 200 && code < 300) { b.recues++; this.sql.exec("DELETE FROM file WHERE id=?", x.id); return; }
        b.dernier = { quand: t, service: new URL(x.endpoint).host, code, detail };
        const refus = code === 404 || code === 410, neuf = x.bienvenue || (refus && this.attend(x.endpoint));
        const pause = neuf ? (essai(this.env).insiste ?? INSISTE)[x.essais] : !refus && (!code || code === 429 || code >= 500) ? RELANCE[x.essais] : 0;
        if (pause) this.sql.exec("UPDATE file SET essais=essais+1, apres=? WHERE id=?", Date.now() + pause * 1000, x.id);
        else if (refus || x.bienvenue) { b.partis++; this.retire(x.endpoint); }
        else { b.echecs++; this.sql.exec("DELETE FROM file WHERE id=?", x.id); }
      }));
      if (lot.length) this.mets("bilan", b);
      const { a } = this.sql.exec("SELECT MIN(apres) AS a FROM file").one();
      if (a !== null) await this.ctx.storage.setAlarm(Math.max(Date.now() + 50, a));
    } finally { this.occupe = false; }
  }
  alarm() { return this.envoie(); }
  // le message de bienvenue n'est pas encore passé : l'abonnement est trop jeune pour être jugé
  attend(e) { return [...this.sql.exec("SELECT 1 FROM file WHERE endpoint=? AND bienvenue=1", e)].length > 0; }
  async pousse(x, t) {
    try {
      const r = await fetch(x.endpoint, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(10000), body: await chiffre(x.message, x.p256dh, x.auth),
        headers: {
          TTL: String(Math.max(60, Math.round((x.limite - t) / 1000))), Urgency: "high", "Content-Type": "application/octet-stream", "Content-Encoding": "aes128gcm",
          Authorization: `vapid t=${await this.jeton(new URL(x.endpoint).origin)}, k=${this.publique}`,
        },
      });
      return [r.status, r.ok ? "" : (await r.text()).slice(0, 150)];
    } catch (e) { return [0, String(e?.message ?? e).slice(0, 150)]; }
  }
  // un jeton par service, gardé 11 h : Apple refuse qu'on en change trop souvent
  async jeton(aud) {
    const j = this.jetons.get(aud), s = Math.floor(Date.now() / 1000);
    if (j && j.exp - s > 3600) return j.t;
    const exp = s + 12 * 3600, p = b64(te.encode('{"typ":"JWT","alg":"ES256"}')) + "." + b64(te.encode(JSON.stringify({ aud, exp, sub: PAGE })));
    const t = p + "." + b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.privee, te.encode(p)));
    this.jetons.set(aud, { t, exp });
    return t;
  }

  // ----- abonnements -----
  trop(ip) {
    const m = Math.floor(Date.now() / (10 * MIN));
    if (this.tranche !== m) { this.tranche = m; this.debit.clear(); }
    const n = (this.debit.get(ip) ?? 0) + 1;
    this.debit.set(ip, n);
    return n > 100; // large : un opérateur mobile met beaucoup de monde derrière une même adresse
  }
  async abonne(d, ip) {
    if (this.trop(ip)) return 429;
    try { await cleAbonne(d.p256dh); } catch { return 400; }
    const ligne = e => [...this.sql.exec("SELECT avant, nouveaux FROM abonnes WHERE endpoint=?", e)][0];
    const connu = ligne(d.endpoint), ancien = d.ancien && d.ancien !== d.endpoint ? ligne(d.ancien) : null;
    if (!connu && !ancien && this.compte() >= PLACES) return 503;
    // le navigateur a changé d'adresse tout seul : ses choix suivent
    const { avant, nouveaux } = d.reprise ? ancien ?? connu ?? { avant: 1, nouveaux: 1 } : d;
    if (ancien) this.retire(d.ancien);
    this.sql.exec("INSERT OR REPLACE INTO abonnes VALUES(?,?,?,?,?)", d.endpoint, d.p256dh, d.auth, avant ? 1 : 0, nouveaux ? 1 : 0);
    if (!connu && !ancien) {
      const t = Date.now(), suivant = agenda(this.lis("runs") ?? [], t).find(r => ouverture(r) > t);
      this.sql.exec("INSERT INTO file(endpoint,message,limite,bienvenue) VALUES(?,?,?,1)", d.endpoint, message(accueil(avant, nouveaux, suivant)), t + 60 * MIN);
      await this.ctx.storage.setAlarm(t + 50);
    }
    return 200;
  }
  desabonne(e, ip) { if (this.trop(ip)) return 429; this.retire(e); return 200; }
  retire(e) { this.sql.exec("DELETE FROM file WHERE endpoint=?", e); this.sql.exec("DELETE FROM abonnes WHERE endpoint=?", e); }
  cle() { return this.publique; }
  // chiffres seulement : aucune adresse d'abonné
  etat() {
    const t = Date.now(), d = x => (x ? f(x, { dateStyle: "short", timeStyle: "short" }) : null), l = this.lis("runs") ?? [], s = agenda(l, t).find(r => ouverture(r) > t), e = this.lis("erreur"), b = this.lis("bilan");
    return {
      abonnes: this.compte(), avant: this.compte("avant=1"), nouveaux: this.compte("nouveaux=1"),
      runs: l.length, liste_relue: d(this.lis("lu")), prochain_rappel: s ? `${d(ouverture(s))} ${nom(s)}` : null, en_attente: this.sql.exec("SELECT COUNT(*) AS n FROM file").one().n,
      envois: (this.lis("envois") ?? []).map(x => `${d(x.quand)} ${x.quoi} (${x.abonnes})`),
      bilan: b && { ...b, ...(b.dernier && { dernier: { ...b.dernier, quand: d(b.dernier.quand) } }) }, erreur: e && `${d(e.quand)} ${e.quoi}`,
    };
  }
}

// ---------- entrées ----------
const agence = env => env.AGENCE.get(env.AGENCE.idFromName("unique"), { locationHint: "weur" });
const texte = (s, n) => typeof s === "string" && s.length > 0 && s.length <= n;
function adresse(s, env) {
  if (!texte(s, 1000)) return false;
  let u; try { u = new URL(s); } catch { return false; }
  return u.host === essai(env).service || (u.protocol === "https:" && !u.port && !u.username && SERVICES.test(u.hostname));
}

export default {
  scheduled(_, env, ctx) { ctx.waitUntil(agence(env).tic()); },
  async fetch(req, env) {
    const origine = essai(env).origine ?? SITE, chemin = new URL(req.url).pathname;
    const entetes = { "Access-Control-Allow-Origin": origine, Vary: "Origin", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    const rends = (j, status = 200) => Response.json(j, { status, headers: entetes });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...entetes, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "content-type", "Access-Control-Max-Age": "86400" } });
    if (req.method === "GET" && chemin === "/cle") return rends({ cle: await agence(env).cle() });
    if (req.method === "GET" && (chemin === "/" || chemin === "/etat")) return rends(await agence(env).etat());
    if (req.method !== "POST" || !["/abonnement", "/desabonnement"].includes(chemin)) return rends({ erreur: "introuvable" }, 404);
    if (req.headers.get("Origin") !== origine) return rends({ erreur: "origine refusée" }, 403);
    if (+(req.headers.get("Content-Length") ?? 0) > 4096) return rends({ erreur: "trop long" }, 413);
    let d; try { d = JSON.parse((await req.text()).slice(0, 4096)); } catch { return rends({ erreur: "illisible" }, 400); }
    const ip = req.headers.get("CF-Connecting-IP") ?? "";
    if (!adresse(d?.endpoint, env)) return rends({ erreur: "adresse refusée" }, 400);
    if (chemin === "/desabonnement") { const s = await agence(env).desabonne(d.endpoint, ip); return rends({ ok: s === 200 }, s); }
    if (!/^[\w-]{87}$/.test(d.p256dh) || !/^[\w-]{22}$/.test(d.auth) || (d.ancien != null && !adresse(d.ancien, env)) || !(d.avant || d.nouveaux || d.reprise)) return rends({ erreur: "abonnement incomplet" }, 400);
    const s = await agence(env).abonne({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth, avant: !!d.avant, nouveaux: !!d.nouveaux, ancien: d.ancien ?? null, reprise: !!d.reprise }, ip);
    return rends({ ok: s === 200 }, s);
  },
};
