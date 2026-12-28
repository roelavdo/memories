import crypto from "node:crypto";
import { list } from "@vercel/blob";
import { guard, put, del } from "./_lib.js";

// The Blob store is public, so everything here is encrypted with a key made from ADMIN_PASSWORD.
// Changing the password makes the saved plan unreadable.
const key = () => crypto.scryptSync(process.env.ADMIN_PASSWORD, "roel-plan", 32);
function seal(obj) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}
function open(text) {
  const b = Buffer.from(text, "base64"), d = crypto.createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
}
const write = (path, obj) => put(path, seal(obj), { access: "public", addRandomSuffix: false, contentType: "text/plain" });
async function read(blob) {
  const r = await fetch(blob.url);
  if (!r.ok) throw new Error("Nuk u lexua plani.");
  return open(await r.text());
}
const EMPTY = { slots: [], plans: [], tasks: [], friends: [] };
// Each save gets a new file name, so a cached old copy is never read back.
async function states() {
  const { blobs } = await list({ prefix: "plan/state-", limit: 100 });
  return blobs.sort((a, b) => b.pathname.localeCompare(a.pathname));
}
async function load() {
  const [latest] = await states();
  return latest ? { ...EMPTY, ...(await read(latest)) } : { ...EMPTY };
}
async function save(state) {
  const old = await states();
  await write("plan/state-" + Date.now() + "-" + crypto.randomUUID() + ".txt", state);
  if (old.length) await del(old.map((b) => b.url));
}
const requestBlobs = async () => (await list({ prefix: "plan/req/", limit: 200 })).blobs;
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const freeSlots = (s) => {
  const today = new Date().toISOString().slice(0, 10);
  return s.slots.filter((x) => !x.who && x.date >= today);
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!process.env.ADMIN_PASSWORD) return res.status(503).json({ error: "ADMIN_PASSWORD mungon në Vercel." });
    let body = req.body || {};
    if (typeof body === "string") body = JSON.parse(body);

    if (req.method === "GET") {
      const slots = freeSlots(await load()).map(({ id, date, time, place }) => ({ id, date, time, place }));
      return res.status(200).json({ slots });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Use GET or POST." });

    if (body.action === "book") {
      const entry = { slot: str(body.slot, 60), name: str(body.name, 40), contact: str(body.contact, 80), note: str(body.note, 160) };
      if (!entry.name || !entry.contact) return res.status(400).json({ error: "Shkruaj emrin dhe kontaktin." });
      if (!freeSlots(await load()).some((x) => x.id === entry.slot)) return res.status(409).json({ error: "Ky orar nuk është më i lirë." });
      if ((await requestBlobs()).length >= 100) return res.status(429).json({ error: "Ka shumë kërkesa në pritje. Provo më vonë." });
      await write("plan/req/" + crypto.randomUUID() + ".txt", entry);
      return res.status(200).json({ ok: true });
    }

    if (!(await guard(req, res))) return;
    if (body.action === "save") {
      const s = body.state || {};
      const state = {};
      for (const k of Object.keys(EMPTY)) state[k] = Array.isArray(s[k]) ? s[k].slice(0, 1000) : [];
      await save(state);
    } else if (body.action === "dismiss") {
      const hit = (await requestBlobs()).find((b) => b.pathname === body.path);
      if (hit) await del(hit.url);
    } else if (body.action !== "load") {
      return res.status(400).json({ error: "Unknown action." });
    }
    const requests = await Promise.all((await requestBlobs()).map(async (b) => ({ ...(await read(b)), path: b.pathname })));
    return res.status(200).json({ state: await load(), requests });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) });
  }
}
