// FieldEstimate prototype backend.
// Pure Node.js (built-in http + node:sqlite + crypto) -- no external dependencies required.
// Run: node server.js   then open http://localhost:3000

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const DB_PATH = path.join(DATA_DIR, "fieldestimate.db");
const PORT = process.env.PORT || 3000;
const SESSION_DAYS = 30;

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT DEFAULT 'owner',
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    client_name TEXT DEFAULT '',
    status TEXT DEFAULT 'draft',
    markup_pct REAL DEFAULT 18,
    tax_pct REAL DEFAULT 8.25,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS line_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    description TEXT NOT NULL,
    unit TEXT DEFAULT 'ea',
    qty REAL DEFAULT 1,
    unit_cost REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    scale_px_per_unit REAL,
    scale_unit TEXT DEFAULT 'ft',
    uploaded_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS measurements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    plan_id INTEGER,
    type TEXT NOT NULL,
    label TEXT NOT NULL,
    value REAL NOT NULL,
    unit TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// ---------- auth helpers ----------

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = (stored || "").split(":");
  if (!salt || !hash) return false;
  const hashBuffer = Buffer.from(hash, "hex");
  const suppliedBuffer = crypto.scryptSync(password, salt, 64);
  if (hashBuffer.length !== suppliedBuffer.length) return false;
  return crypto.timingSafeEqual(hashBuffer, suppliedBuffer);
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  header.split(";").forEach((pair) => {
    const idx = pair.indexOf("=");
    if (idx === -1) return;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function setSessionCookie(res, token) {
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  res.setHeader("Set-Cookie", `fe_session=${token}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Lax`);
}
function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `fe_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`);
}

function createSession(userId) {
  const token = crypto.randomUUID();
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(token, userId, expires);
  return token;
}

function getSession(req) {
  const token = parseCookies(req)["fe_session"];
  if (!token) return null;
  const session = db
    .prepare(
      `SELECT sessions.token AS token, sessions.expires_at AS expires_at,
              users.id AS user_id, users.email AS email, users.company_id AS company_id, users.role AS role,
              companies.name AS company_name
       FROM sessions
       JOIN users ON sessions.user_id = users.id
       JOIN companies ON users.company_id = companies.id
       WHERE sessions.token = ?`
    )
    .get(token);
  if (!session) return null;
  if (new Date(session.expires_at) < new Date()) {
    db.prepare("DELETE FROM sessions WHERE token=?").run(token);
    return null;
  }
  return session;
}

function requireAuth(req, res) {
  const session = getSession(req);
  if (!session) {
    sendJSON(res, 401, { error: "not authenticated" });
    return null;
  }
  return session;
}

// ---------- seed demo data ----------

const companyCount = db.prepare("SELECT COUNT(*) AS n FROM companies").get().n;
if (companyCount === 0) {
  const companyId = Number(
    db.prepare("INSERT INTO companies (name) VALUES (?)").run("Cleaton Builders").lastInsertRowid
  );
  db.prepare("INSERT INTO users (company_id, email, password_hash, role) VALUES (?, ?, ?, ?)").run(
    companyId,
    "demo@fieldestimate.test",
    hashPassword("demo1234"),
    "owner"
  );
  const projectId = Number(
    db
      .prepare("INSERT INTO projects (company_id, name, client_name, markup_pct, tax_pct) VALUES (?, ?, ?, ?, ?)")
      .run(companyId, "Maple St. kitchen remodel", "Jordan Ellis", 18, 8.25).lastInsertRowid
  );
  const insertItem = db.prepare(
    "INSERT INTO line_items (project_id, description, unit, qty, unit_cost, sort_order) VALUES (?, ?, ?, ?, ?, ?)"
  );
  insertItem.run(projectId, "Cabinet assembly — base run", "ft", 18, 210, 0);
  insertItem.run(projectId, "Quartz countertop, install", "sf", 42, 85, 1);
  insertItem.run(projectId, "Electrical rough-in, 6 circuits", "ea", 6, 310, 2);
  insertItem.run(projectId, "Labor — install crew", "hr", 40, 65, 3);
}

// ---------- helpers ----------

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
};

function serveStatic(req, res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
}

function computeTotals(projectRow, items) {
  const subtotal = items.reduce((s, it) => s + (it.qty || 0) * (it.unit_cost || 0), 0);
  const markupAmt = subtotal * ((projectRow.markup_pct || 0) / 100);
  const afterMarkup = subtotal + markupAmt;
  const taxAmt = afterMarkup * ((projectRow.tax_pct || 0) / 100);
  const total = afterMarkup + taxAmt;
  return { subtotal, markupAmt, taxAmt, total };
}

function getProjectFull(id) {
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
  if (!project) return null;
  const items = db
    .prepare("SELECT * FROM line_items WHERE project_id = ? ORDER BY sort_order, id")
    .all(id);
  const plan = db
    .prepare("SELECT * FROM plans WHERE project_id = ? ORDER BY id DESC LIMIT 1")
    .get(id);
  const measurements = plan
    ? db.prepare("SELECT * FROM measurements WHERE project_id = ? ORDER BY id").all(id)
    : [];
  const totals = computeTotals(project, items);
  return { project, items, plan: plan || null, measurements, totals };
}

// Returns the full project only if it belongs to the given company, else null.
function getOwnedProjectFull(id, companyId) {
  const full = getProjectFull(id);
  if (!full || full.project.company_id !== companyId) return null;
  return full;
}

// ---------- request handler ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  const method = req.method;

  try {
    // Static files (open -- pages themselves check auth via /api/auth/me)
    if (p === "/uploads" || p.startsWith("/uploads/")) {
      const filePath = path.join(UPLOADS_DIR, p.replace("/uploads/", ""));
      if (!filePath.startsWith(UPLOADS_DIR)) return sendJSON(res, 400, { error: "bad path" });
      return serveStatic(req, res, filePath);
    }
    if (!p.startsWith("/api/")) {
      let filePath = path.join(PUBLIC_DIR, p === "/" ? "index.html" : p);
      if (!filePath.startsWith(PUBLIC_DIR)) return sendJSON(res, 400, { error: "bad path" });
      if (!fs.existsSync(filePath)) filePath = path.join(PUBLIC_DIR, "index.html");
      return serveStatic(req, res, filePath);
    }

    // ---- Auth routes ----

    if (p === "/api/auth/signup" && method === "POST") {
      const body = await readBody(req);
      const email = (body.email || "").trim().toLowerCase();
      const password = body.password || "";
      const companyName = (body.company_name || "").trim();
      if (!email || !password || !companyName) {
        return sendJSON(res, 400, { error: "company name, email, and password are all required" });
      }
      if (password.length < 8) {
        return sendJSON(res, 400, { error: "password must be at least 8 characters" });
      }
      const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
      if (existing) return sendJSON(res, 400, { error: "an account with that email already exists" });

      const companyId = Number(db.prepare("INSERT INTO companies (name) VALUES (?)").run(companyName).lastInsertRowid);
      const userId = Number(
        db
          .prepare("INSERT INTO users (company_id, email, password_hash, role) VALUES (?, ?, ?, ?)")
          .run(companyId, email, hashPassword(password), "owner").lastInsertRowid
      );
      const token = createSession(userId);
      setSessionCookie(res, token);
      return sendJSON(res, 201, { email, company_name: companyName, role: "owner" });
    }

    if (p === "/api/auth/login" && method === "POST") {
      const body = await readBody(req);
      const email = (body.email || "").trim().toLowerCase();
      const password = body.password || "";
      const user = db
        .prepare(
          `SELECT users.*, companies.name AS company_name FROM users
           JOIN companies ON users.company_id = companies.id
           WHERE users.email = ?`
        )
        .get(email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        return sendJSON(res, 401, { error: "invalid email or password" });
      }
      const token = createSession(user.id);
      setSessionCookie(res, token);
      return sendJSON(res, 200, { email: user.email, company_name: user.company_name, role: user.role });
    }

    if (p === "/api/auth/logout" && method === "POST") {
      const token = parseCookies(req)["fe_session"];
      if (token) db.prepare("DELETE FROM sessions WHERE token=?").run(token);
      clearSessionCookie(res);
      return sendJSON(res, 200, { ok: true });
    }

    if (p === "/api/auth/me" && method === "GET") {
      const session = getSession(req);
      if (!session) return sendJSON(res, 401, { error: "not authenticated" });
      return sendJSON(res, 200, {
        email: session.email,
        company_name: session.company_name,
        role: session.role,
      });
    }

    // ---- Project API routes (all require auth) ----

    if (p === "/api/projects" && method === "GET") {
      const session = requireAuth(req, res);
      if (!session) return;
      const rows = db.prepare("SELECT * FROM projects WHERE company_id=? ORDER BY id DESC").all(session.company_id);
      return sendJSON(res, 200, rows);
    }

    if (p === "/api/projects" && method === "POST") {
      const session = requireAuth(req, res);
      if (!session) return;
      const body = await readBody(req);
      const info = db
        .prepare("INSERT INTO projects (company_id, name, client_name) VALUES (?, ?, ?)")
        .run(session.company_id, body.name || "Untitled project", body.client_name || "");
      return sendJSON(res, 201, getProjectFull(Number(info.lastInsertRowid)));
    }

    let m = p.match(/^\/api\/projects\/(\d+)$/);
    if (m && method === "GET") {
      const session = requireAuth(req, res);
      if (!session) return;
      const full = getOwnedProjectFull(Number(m[1]), session.company_id);
      if (!full) return sendJSON(res, 404, { error: "not found" });
      return sendJSON(res, 200, full);
    }

    if (m && method === "PUT") {
      const session = requireAuth(req, res);
      if (!session) return;
      const existing = db.prepare("SELECT * FROM projects WHERE id = ?").get(Number(m[1]));
      if (!existing || existing.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });
      const body = await readBody(req);
      const merged = { ...existing, ...body };
      db.prepare(
        "UPDATE projects SET name=?, client_name=?, status=?, markup_pct=?, tax_pct=? WHERE id=?"
      ).run(merged.name, merged.client_name, merged.status, Number(merged.markup_pct), Number(merged.tax_pct), Number(m[1]));
      return sendJSON(res, 200, getProjectFull(Number(m[1])));
    }

    m = p.match(/^\/api\/projects\/(\d+)\/line-items$/);
    if (m && method === "POST") {
      const session = requireAuth(req, res);
      if (!session) return;
      const projectId = Number(m[1]);
      const project = db.prepare("SELECT * FROM projects WHERE id=?").get(projectId);
      if (!project || project.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });
      const body = await readBody(req);
      const maxOrder =
        db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM line_items WHERE project_id=?").get(projectId).m + 1;
      db.prepare(
        "INSERT INTO line_items (project_id, description, unit, qty, unit_cost, sort_order) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(projectId, body.description || "New line item", body.unit || "ea", Number(body.qty) || 0, Number(body.unit_cost) || 0, maxOrder);
      return sendJSON(res, 201, getProjectFull(projectId));
    }

    m = p.match(/^\/api\/line-items\/(\d+)$/);
    if (m && (method === "PUT" || method === "DELETE")) {
      const session = requireAuth(req, res);
      if (!session) return;
      const id = Number(m[1]);
      const row = db.prepare("SELECT * FROM line_items WHERE id=?").get(id);
      if (!row) return sendJSON(res, 404, { error: "not found" });
      const project = db.prepare("SELECT * FROM projects WHERE id=?").get(row.project_id);
      if (!project || project.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });

      if (method === "PUT") {
        const body = await readBody(req);
        const merged = { ...row, ...body };
        db.prepare("UPDATE line_items SET description=?, unit=?, qty=?, unit_cost=? WHERE id=?").run(
          merged.description,
          merged.unit,
          Number(merged.qty),
          Number(merged.unit_cost),
          id
        );
      } else {
        db.prepare("DELETE FROM line_items WHERE id=?").run(id);
      }
      return sendJSON(res, 200, getProjectFull(row.project_id));
    }

    m = p.match(/^\/api\/projects\/(\d+)\/plan$/);
    if (m && method === "POST") {
      const session = requireAuth(req, res);
      if (!session) return;
      const projectId = Number(m[1]);
      const project = db.prepare("SELECT * FROM projects WHERE id=?").get(projectId);
      if (!project || project.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });
      const body = await readBody(req);
      if (!body.data_base64) return sendJSON(res, 400, { error: "missing data_base64" });
      const ext = path.extname(body.filename || "") || "";
      const storedName = `${crypto.randomUUID()}${ext}`;
      const storedPath = path.join(UPLOADS_DIR, storedName);
      fs.writeFileSync(storedPath, Buffer.from(body.data_base64, "base64"));
      const oldPlan = db.prepare("SELECT * FROM plans WHERE project_id=? ORDER BY id DESC LIMIT 1").get(projectId);
      if (oldPlan) {
        db.prepare("DELETE FROM measurements WHERE project_id=?").run(projectId);
        db.prepare("DELETE FROM plans WHERE id=?").run(oldPlan.id);
        const oldFile = path.join(UPLOADS_DIR, path.basename(oldPlan.stored_path));
        if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
      }
      db.prepare("INSERT INTO plans (project_id, filename, mime_type, stored_path) VALUES (?, ?, ?, ?)").run(
        projectId,
        body.filename || storedName,
        body.mime_type || "application/octet-stream",
        `/uploads/${storedName}`
      );
      return sendJSON(res, 201, getProjectFull(projectId));
    }

    m = p.match(/^\/api\/plans\/(\d+)\/scale$/);
    if (m && method === "PUT") {
      const session = requireAuth(req, res);
      if (!session) return;
      const planId = Number(m[1]);
      const plan = db.prepare("SELECT * FROM plans WHERE id=?").get(planId);
      if (!plan) return sendJSON(res, 404, { error: "not found" });
      const project = db.prepare("SELECT * FROM projects WHERE id=?").get(plan.project_id);
      if (!project || project.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });
      const body = await readBody(req);
      db.prepare("UPDATE plans SET scale_px_per_unit=?, scale_unit=? WHERE id=?").run(
        Number(body.scale_px_per_unit),
        body.scale_unit || "ft",
        planId
      );
      return sendJSON(res, 200, getProjectFull(plan.project_id));
    }

    m = p.match(/^\/api\/projects\/(\d+)\/measurements$/);
    if (m && method === "POST") {
      const session = requireAuth(req, res);
      if (!session) return;
      const projectId = Number(m[1]);
      const project = db.prepare("SELECT * FROM projects WHERE id=?").get(projectId);
      if (!project || project.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });
      const body = await readBody(req);
      db.prepare(
        "INSERT INTO measurements (project_id, plan_id, type, label, value, unit) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(projectId, body.plan_id || null, body.type, body.label, Number(body.value), body.unit);
      return sendJSON(res, 201, getProjectFull(projectId));
    }

    m = p.match(/^\/api\/measurements\/(\d+)$/);
    if (m && method === "DELETE") {
      const session = requireAuth(req, res);
      if (!session) return;
      const id = Number(m[1]);
      const row = db.prepare("SELECT * FROM measurements WHERE id=?").get(id);
      if (!row) return sendJSON(res, 404, { error: "not found" });
      const project = db.prepare("SELECT * FROM projects WHERE id=?").get(row.project_id);
      if (!project || project.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });
      db.prepare("DELETE FROM measurements WHERE id=?").run(id);
      return sendJSON(res, 200, getProjectFull(row.project_id));
    }

    m = p.match(/^\/api\/projects\/(\d+)\/send-to-estimate$/);
    if (m && method === "POST") {
      const session = requireAuth(req, res);
      if (!session) return;
      const projectId = Number(m[1]);
      const project = db.prepare("SELECT * FROM projects WHERE id=?").get(projectId);
      if (!project || project.company_id !== session.company_id) return sendJSON(res, 404, { error: "not found" });
      const body = await readBody(req);
      const ids = Array.isArray(body.measurement_ids) ? body.measurement_ids : [];
      const maxOrderRow = db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM line_items WHERE project_id=?").get(projectId);
      let order = maxOrderRow.m + 1;
      const insertItem = db.prepare(
        "INSERT INTO line_items (project_id, description, unit, qty, unit_cost, sort_order) VALUES (?, ?, ?, ?, ?, ?)"
      );
      for (const mid of ids) {
        const meas = db.prepare("SELECT * FROM measurements WHERE id=? AND project_id=?").get(mid, projectId);
        if (!meas) continue;
        insertItem.run(projectId, meas.label, meas.unit, meas.value, 0, order++);
      }
      return sendJSON(res, 201, getProjectFull(projectId));
    }

    m = p.match(/^\/api\/projects\/(\d+)\/proposal$/);
    if (m && method === "GET") {
      const session = requireAuth(req, res);
      if (!session) return;
      const full = getOwnedProjectFull(Number(m[1]), session.company_id);
      if (!full) return sendJSON(res, 404, { error: "not found" });
      return sendJSON(res, 200, full);
    }

    return sendJSON(res, 404, { error: "no such route" });
  } catch (err) {
    console.error(err);
    return sendJSON(res, 500, { error: String(err.message || err) });
  }
});

server.listen(PORT, () => {
  console.log(`FieldEstimate prototype running at http://localhost:${PORT}`);
});
