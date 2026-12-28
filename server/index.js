const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { neon } = require('@neondatabase/serverless');
const { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { GoogleGenerativeAI } = require('@google/generative-ai');

require('dotenv').config({ path: path.resolve(__dirname, '../.env.local') });
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const app = express();
const PORT = process.env.PORT || 5001;

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '25mb' }));
app.use(cookieParser());

// Database & Storage Setup
const dbUrl = process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
if (!dbUrl) {
  console.error('FATAL: DATABASE_URL is not set.');
}
const sql = neon(dbUrl);

const s3 = new S3Client({
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  region: process.env.AWS_REGION || 'us-east-2',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
  },
  forcePathStyle: true,
});
const S3_BUCKET = process.env.NEON_S3_BUCKET_NAME || 'resume-storage';

// In-memory compiler cache for published PDF
let publishedPdfCache = { key: null, buffer: null };

async function streamToString(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
  });
}

// LaTeX Compiler function
async function compileLatexToPdf(latexCode) {
  try {
    const response = await axios.post(
      'https://latex.ytotech.com/builds/sync',
      {
        compiler: 'pdflatex',
        resources: [{ main: true, content: latexCode }],
      },
      { responseType: 'arraybuffer', timeout: 35000 }
    );
    return Buffer.from(response.data);
  } catch (err) {
    // Fallback engine
    const fallbackRes = await axios.post(
      'https://latexonline.cc/compile',
      latexCode,
      {
        headers: { 'Content-Type': 'text/plain' },
        responseType: 'arraybuffer',
        timeout: 35000,
      }
    );
    return Buffer.from(fallbackRes.data);
  }
}

// Auth Helper
async function verifySession(req) {
  try {
    let token = req.cookies?.neon_session_token;
    const authHeader = req.headers?.authorization;
    if (!token && authHeader?.startsWith('Bearer ')) {
      token = authHeader.substring(7).trim();
    }
    if (!token) return { authenticated: false };

    const sessions = await sql`
      SELECT s.id AS session_id, s.token, s."expiresAt", u.id AS user_id, u.name, u.email, u.role
      FROM neon_auth.session s
      JOIN neon_auth.user u ON s."userId" = u.id
      WHERE s.token = ${token} AND s."expiresAt" > NOW() AND (u.banned IS NULL OR u.banned = false)
      LIMIT 1;
    `;
    if (sessions.length === 0) return { authenticated: false };
    const s = sessions[0];
    return {
      authenticated: true,
      user: { id: s.user_id, name: s.name, email: s.email, role: s.role || 'admin' },
      sessionId: s.session_id,
    };
  } catch (err) {
    return { authenticated: false, error: err.message };
  }
}

// -----------------------------------------------------------------------------
// AUTH ROUTES
// -----------------------------------------------------------------------------
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  try {
    let normalizedEmail = email.toLowerCase().trim();
    if (normalizedEmail === 'shreya-roy1818@gmail.com') {
      normalizedEmail = 'shreya.roy1818@gmail.com';
    }
    const users = await sql`
      SELECT u.id, u.name, u.email, u.role, u.banned, a.id AS account_id, a.password AS password_hash
      FROM neon_auth.user u
      LEFT JOIN neon_auth.account a ON a."userId" = u.id AND a."providerId" = 'credential'
      WHERE LOWER(u.email) = ${normalizedEmail}
      LIMIT 1;
    `;

    if (users.length === 0) {
      return res.status(401).json({ error: 'Email not authorized in Neon Auth.' });
    }

    const user = users[0];
    if (user.banned) {
      return res.status(403).json({ error: 'Account suspended.' });
    }

    // Password verification
    let valid = false;
    if (user.password_hash && user.password_hash.includes('.')) {
      const [expectedHash, salt] = user.password_hash.split('.');
      const actualKey = crypto.scryptSync(password, salt, 64);
      valid = crypto.timingSafeEqual(actualKey, Buffer.from(expectedHash, 'hex'));
    } else if (user.password_hash) {
      valid = user.password_hash === password;
    } else {
      // First-time setup: store hash
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = `${crypto.scryptSync(password, salt, 64).toString('hex')}.${salt}`;
      if (user.account_id) {
        await sql`UPDATE neon_auth.account SET password = ${hash}, "updatedAt" = NOW() WHERE id = ${user.account_id}`;
      } else {
        await sql`
          INSERT INTO neon_auth.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
          VALUES (${crypto.randomUUID()}, ${user.id}, 'credential', ${user.id}, ${hash}, NOW(), NOW())
        `;
      }
      valid = true;
    }

    if (!valid) {
      return res.status(401).json({ error: 'Invalid password.' });
    }

    // Create session
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await sql`
      INSERT INTO neon_auth.session (id, "expiresAt", token, "createdAt", "updatedAt", "userId")
      VALUES (${crypto.randomUUID()}, ${expiresAt}, ${token}, NOW(), NOW(), ${user.id});
    `;

    res.cookie('neon_session_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });

    return res.json({
      success: true,
      user: { id: user.id, name: user.name, email: user.email, role: user.role || 'admin' },
      token,
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/auth/session', async (req, res) => {
  const session = await verifySession(req);
  return res.json(session);
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const token = req.cookies?.neon_session_token;
    if (token) {
      await sql`DELETE FROM neon_auth.session WHERE token = ${token}`;
    }
  } catch (e) {}
  res.clearCookie('neon_session_token', { path: '/' });
  return res.json({ success: true });
});

// -----------------------------------------------------------------------------
// PROJECTS ROUTES (portfolio_project table)
// -----------------------------------------------------------------------------
app.get('/api/projects', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    const session = await verifySession(req);
    // If admin is authenticated, return all projects; otherwise only visible ones
    let projects;
    if (session.authenticated) {
      projects = await sql`SELECT * FROM portfolio_project ORDER BY priority ASC, updated_at DESC`;
    } else {
      projects = await sql`SELECT * FROM portfolio_project WHERE is_visible = true ORDER BY priority ASC, updated_at DESC`;
    }
    return res.json(projects);
  } catch (err) {
    console.error('Projects GET error:', err);
    return res.status(500).json({ error: err.message });
  }
});

function isBlockedProbeHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') {
    return true;
  }
  return /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

app.get('/api/projects/probe-demo', async (req, res) => {
  const rawUrl = req.query?.url;
  if (!rawUrl || typeof rawUrl !== 'string') {
    return res.status(400).json({ exists: false, error: 'Missing url' });
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).json({ exists: false, error: 'Invalid url' });
  }

  if (!['http:', 'https:'].includes(parsed.protocol) || isBlockedProbeHost(parsed.hostname)) {
    return res.status(400).json({ exists: false, error: 'Unsupported url' });
  }

  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);

  try {
    let response = await fetch(parsed.toString(), {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
    });

    if (response.status === 405 || response.status === 501) {
      response = await fetch(parsed.toString(), {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        redirect: 'follow',
        signal: controller.signal,
      });
      response.body?.cancel?.().catch(() => {});
    }

    if (!response.ok) {
      return res.json({ exists: false });
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('video/')) {
      return res.json({ exists: true, mediaType: 'video', contentType });
    }
    if (contentType.startsWith('image/')) {
      return res.json({ exists: true, mediaType: 'image', contentType });
    }

    return res.json({ exists: false });
  } catch {
    return res.json({ exists: false });
  } finally {
    clearTimeout(timeout);
  }
});

app.post('/api/projects', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const body = req.body;
    // Batch update priorities
    if (Array.isArray(body)) {
      await Promise.all(
        body.map((item) => {
          if (!item.repo_name) return null;
          return sql`
            INSERT INTO portfolio_project (repo_name, display_title, priority, updated_at)
            VALUES (${item.repo_name}, ${item.display_title || item.repo_name}, ${item.priority ?? 0}, NOW())
            ON CONFLICT (repo_name) DO UPDATE
            SET priority = EXCLUDED.priority, updated_at = NOW();
          `;
        })
      );
      return res.json({ success: true, count: body.length });
    }

    // Single item update
    const { repo_name, display_title, custom_description, custom_image_url, demo_url, is_visible, priority } = body;
    if (!repo_name) return res.status(400).json({ error: 'repo_name is required' });

    const result = await sql`
      INSERT INTO portfolio_project (
        repo_name, display_title, custom_description, custom_image_url, demo_url, is_visible, priority, updated_at
      ) VALUES (
        ${repo_name},
        ${display_title || null},
        ${custom_description || null},
        ${custom_image_url || null},
        ${demo_url || null},
        ${is_visible ?? true},
        ${priority ?? 0},
        NOW()
      )
      ON CONFLICT (repo_name) DO UPDATE SET
        display_title = COALESCE(EXCLUDED.display_title, portfolio_project.display_title),
        custom_description = COALESCE(EXCLUDED.custom_description, portfolio_project.custom_description),
        custom_image_url = COALESCE(EXCLUDED.custom_image_url, portfolio_project.custom_image_url),
        demo_url = EXCLUDED.demo_url,
        is_visible = COALESCE(EXCLUDED.is_visible, portfolio_project.is_visible),
        priority = COALESCE(EXCLUDED.priority, portfolio_project.priority),
        updated_at = NOW()
      RETURNING *;
    `;
    return res.json({ success: true, project: result[0] });
  } catch (err) {
    console.error('Projects POST error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------------
// RESUMES ROUTES (portfolio_resume table + S3)
// -----------------------------------------------------------------------------
app.get('/api/resumes', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const rows = await sql`SELECT * FROM portfolio_resume ORDER BY updated_at DESC`;
    return res.json({ resumes: rows });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/resumes', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { title, latex, target_role, target_company, jd_text } = req.body;
  if (!title || !latex) return res.status(400).json({ error: 'Title and LaTeX code are required' });

  try {
    const id = 'shreya_' + Date.now();
    const s3Key = `resumes/${id}.tex`;

    await s3.send(new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: s3Key,
      Body: latex,
      ContentType: 'text/x-tex',
    }));

    const result = await sql`
      INSERT INTO portfolio_resume (id, title, s3_key, template_name, target_role, target_company, jd_text, is_published, created_at, updated_at)
      VALUES (${id}, ${title}, ${s3Key}, 'jake-resume', ${target_role || null}, ${target_company || null}, ${jd_text || null}, false, NOW(), NOW())
      RETURNING *;
    `;
    return res.json({ success: true, resume: result[0] });
  } catch (err) {
    console.error('Save resume error:', err);
    return res.status(500).json({ error: err.message });
  }
});

app.put('/api/resumes', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { id, title, latex, is_published, target_role, target_company, jd_text } = req.body;
  if (!id) return res.status(400).json({ error: 'Resume id is required' });

  try {
    // If setting as published, toggle others off
    if (is_published === true) {
      await sql`UPDATE portfolio_resume SET is_published = false`;
      await sql`UPDATE portfolio_resume SET is_published = true, updated_at = NOW() WHERE id = ${id}`;
      publishedPdfCache = { key: null, buffer: null };
      return res.json({ success: true, message: 'Resume set as active public display' });
    }

    // Overwrite latex content in S3 if provided
    let resume = await sql`SELECT * FROM portfolio_resume WHERE id = ${id} LIMIT 1`;
    if (resume.length === 0) return res.status(404).json({ error: 'Resume not found' });

    if (latex) {
      await s3.send(new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: resume[0].s3_key,
        Body: latex,
        ContentType: 'text/x-tex',
      }));
    }

    const updatedTitle = title !== undefined && String(title).trim() ? String(title).trim() : resume[0].title;
    const updatedRole = target_role !== undefined ? (String(target_role).trim() || null) : resume[0].target_role;
    const updatedCompany = target_company !== undefined ? (String(target_company).trim() || null) : resume[0].target_company;
    const updatedJd = jd_text !== undefined ? jd_text : resume[0].jd_text;

    const updated = await sql`
      UPDATE portfolio_resume SET
        title = ${updatedTitle},
        target_role = ${updatedRole},
        target_company = ${updatedCompany},
        jd_text = ${updatedJd},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *;
    `;
    publishedPdfCache = { key: null, buffer: null };
    return res.json({ success: true, resume: updated[0] });
  } catch (err) {
    console.error('Update resume error:', err);
    return res.status(500).json({ error: err.message });
  }
});

app.delete('/api/resumes', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { id } = req.query;
  if (!id) return res.status(400).json({ error: 'Resume id is required' });

  try {
    const resume = await sql`SELECT * FROM portfolio_resume WHERE id = ${id} LIMIT 1`;
    if (resume.length > 0) {
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: resume[0].s3_key }));
      } catch (e) {}
      await sql`DELETE FROM portfolio_resume WHERE id = ${id}`;
    }
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Dynamic Public Resume PDF Stream
app.get('/api/resumes/published-pdf', async (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  try {
    const rows = await sql`
      SELECT id, title, s3_key, updated_at
      FROM portfolio_resume
      ORDER BY is_published DESC, updated_at DESC
      LIMIT 1;
    `;

    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: 'No published resume found in database.' });
    }

    const resume = rows[0];
    const cacheKey = `${resume.id}_${new Date(resume.updated_at).getTime()}`;

    if (publishedPdfCache.key === cacheKey && publishedPdfCache.buffer) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${(resume.title || 'Shreya_Roy_Resume').replace(/\.tex$/i, '')}.pdf"`);
      return res.send(publishedPdfCache.buffer);
    }

    const s3Res = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: resume.s3_key }));
    const latex = await streamToString(s3Res.Body);
    const pdfBuffer = await compileLatexToPdf(latex);

    publishedPdfCache = { key: cacheKey, buffer: pdfBuffer };
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${(resume.title || 'Shreya_Roy_Resume').replace(/\.tex$/i, '')}.pdf"`);
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('Published PDF error:', err);
    return res.status(500).json({ error: 'Compilation failed: ' + err.message });
  }
});

// -----------------------------------------------------------------------------
// DYNAMIC RESUME ROUTING & RENDERING (e.g. /resumes/{filename}.pdf)
// -----------------------------------------------------------------------------
const dynamicPdfCache = new Map();

function normalizeSlug(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\.(pdf|tex)$/i, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function findResume(resumes, reqName, owner = 'shreya') {
  const raw = String(reqName || '').replace(/\.(pdf|tex)$/i, '').trim();
  const norm = normalizeSlug(raw);

  // 1. Direct ID match
  const byId = resumes.find(
    (r) => r.id.toLowerCase() === raw.toLowerCase() || normalizeSlug(r.id) === norm
  );
  if (byId) return { match: byId, reason: 'id' };

  // 2. Exact Title match (case-insensitive, ignoring .tex)
  const byExactTitle = resumes.find(
    (r) => r.title.replace(/\.tex$/i, '').toLowerCase() === raw.toLowerCase()
  );
  if (byExactTitle) return { match: byExactTitle, reason: 'exact_title' };

  // 3. Slug match on Title
  const bySlugTitle = resumes.find((r) => normalizeSlug(r.title) === norm);
  if (bySlugTitle) return { match: bySlugTitle, reason: 'slug_title' };

  // 4. Target Company or Role match
  const byCompany = resumes.find(
    (r) => r.target_company && normalizeSlug(r.target_company) === norm
  );
  if (byCompany) return { match: byCompany, reason: 'target_company' };

  const byRole = resumes.find(
    (r) => r.target_role && normalizeSlug(r.target_role) === norm
  );
  if (byRole) return { match: byRole, reason: 'target_role' };

  // 5. Common aliases for published resume
  const publishedAliases = new Set([
    '',
    'resume',
    'cv',
    'default',
    'published',
    'active',
    'current',
    'latest',
    owner.toLowerCase(),
    `${owner.toLowerCase()}_resume`,
    `${owner.toLowerCase()}_cv`,
    `${owner.toLowerCase()}s_resume`,
    `${owner.toLowerCase()}_s_resume`,
    'shreya_roy',
    'shreya_roy_resume',
    'shreya_roy_cv',
  ]);

  const published = resumes.find((r) => r.is_published) || resumes[0];

  if (publishedAliases.has(norm)) {
    return { match: published, reason: 'published_alias' };
  }

  // 6. Partial / substring match on Title
  const bySubstring = resumes.find((r) => {
    const rNorm = normalizeSlug(r.title);
    return rNorm && norm && (rNorm.includes(norm) || norm.includes(rNorm));
  });
  if (bySubstring) return { match: bySubstring, reason: 'substring' };

  return null;
}

async function handleResumeRender(req, res) {
  const filename = req.params?.filename || req.query?.filename || '';

  try {
    const resumes = await sql`
      SELECT id, title, target_company, target_role, template_name, s3_key, is_published, updated_at
      FROM portfolio_resume
      ORDER BY is_published DESC, updated_at DESC;
    `;

    if (!resumes || resumes.length === 0) {
      return res.status(404).json({ error: 'No resumes found in database.' });
    }

    const resolution = findResume(resumes, filename, 'shreya');

    if (!resolution || !resolution.match) {
      return res.status(404).json({
        error: `Resume not found matching '${filename || ''}'`,
        available_resumes: resumes.map((r) => ({
          title: r.title,
          url: `/resumes/${r.title.replace(/\.tex$/i, '').replace(/\s+/g, '_')}.pdf`,
        })),
      });
    }

    const resume = resolution.match;
    const updatedMs = new Date(resume.updated_at).getTime();
    const cacheKey = `${resume.id}_${updatedMs}`;
    const safeTitle = (resume.title || 'Shreya_Roy_Resume')
      .replace(/\.tex$/i, '')
      .replace(/[^a-zA-Z0-9_\-]/g, '_');
    const downloadFilename = `${safeTitle}.pdf`;
    const isVersionedMatch = req.query.v && String(req.query.v) === String(updatedMs);
    const cacheControlHeader = isVersionedMatch
      ? 'public, max-age=31536000, immutable'
      : 'no-cache, no-store, must-revalidate';

    // HTTP 304 If-None-Match check
    const clientEtag = req.headers['if-none-match'];
    if (clientEtag && clientEtag.replace(/^W\//, '') === `"${cacheKey}"`) {
      res.setHeader('ETag', `"${cacheKey}"`);
      res.setHeader('Cache-Control', cacheControlHeader);
      return res.status(304).end();
    }

    // Check in-memory cache
    if (dynamicPdfCache.has(cacheKey)) {
      const cachedBuffer = dynamicPdfCache.get(cacheKey);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${downloadFilename}"`);
      res.setHeader('ETag', `"${cacheKey}"`);
      res.setHeader('Cache-Control', cacheControlHeader);
      return res.send(cachedBuffer);
    }

    // Fetch .tex content from Neon S3
    const s3Res = await s3.send(new GetObjectCommand({
      Bucket: S3_BUCKET,
      Key: resume.s3_key,
    }));
    const latex = await streamToString(s3Res.Body);

    // Compile to PDF
    const pdfBuffer = await compileLatexToPdf(latex);

    // Cache the result in memory
    dynamicPdfCache.set(cacheKey, pdfBuffer);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${downloadFilename}"`);
    res.setHeader('ETag', `"${cacheKey}"`);
    res.setHeader('Cache-Control', cacheControlHeader);
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('Dynamic resume PDF serving error:', err);
    return res.status(500).json({ error: 'Failed to render resume PDF: ' + err.message });
  }
}

app.get('/api/resumes/render/:filename', handleResumeRender);
app.get('/api/resumes/render', handleResumeRender);
app.get('/resumes/:filename', handleResumeRender);
app.get('/resumes', handleResumeRender);

app.get('/api/resumes/resolve', async (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const filename = req.query.filename || '';

  try {
    const resumes = await sql`
      SELECT id, title, target_company, target_role, template_name, s3_key, is_published, updated_at
      FROM portfolio_resume
      ORDER BY is_published DESC, updated_at DESC;
    `;

    if (!resumes || resumes.length === 0) {
      return res.json({
        found: false,
        error: 'No resumes found in database.',
        available_resumes: [],
      });
    }

    const resolution = findResume(resumes, filename, 'shreya');

    if (!resolution || !resolution.match) {
      return res.json({
        found: false,
        error: `Resume not found matching '${filename || ''}'`,
        available_resumes: resumes.map((r) => ({
          title: r.title,
          url: `/resumes/${r.title.replace(/\.tex$/i, '').replace(/\s+/g, '_')}.pdf`,
        })),
      });
    }

    const resume = resolution.match;
    const safeTitle = (resume.title || 'Shreya_Roy_Resume')
      .replace(/\.tex$/i, '')
      .replace(/[^a-zA-Z0-9_\-]/g, '_');
    const updatedMs = new Date(resume.updated_at).getTime();

    return res.json({
      found: true,
      resume: {
        id: resume.id,
        title: resume.title,
        safe_title: safeTitle,
        target_role: resume.target_role || null,
        target_company: resume.target_company || null,
        pdf_url: `/api/resumes/render/${encodeURIComponent(safeTitle)}.pdf?v=${updatedMs}`,
      },
    });
  } catch (err) {
    console.error('Resolve resume error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Preview PDF by ID
app.get('/api/resumes/single', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { id } = req.query;
  if (!id) return res.status(400).json({ error: 'id is required' });

  try {
    const rows = await sql`SELECT * FROM portfolio_resume WHERE id = ${id} LIMIT 1`;
    if (!rows || rows.length === 0) return res.status(404).json({ error: 'Resume not found' });

    const meta = rows[0];
    const s3Res = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: meta.s3_key }));
    const latex = await streamToString(s3Res.Body);

    return res.json({
      id: meta.id,
      title: meta.title,
      target_role: meta.target_role || '',
      target_company: meta.target_company || '',
      jd_text: meta.jd_text || '',
      template_name: meta.template_name || 'custom',
      is_published: meta.is_published,
      s3_key: meta.s3_key,
      updated_at: meta.updated_at,
      latex_content: latex,
    });
  } catch (err) {
    console.error('Get single resume error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Preview PDF by ID
app.get('/api/resumes/preview-pdf', async (req, res) => {
  const { id } = req.query;
  if (!id) return res.status(400).json({ error: 'id is required' });

  try {
    const rows = await sql`SELECT s3_key, title FROM portfolio_resume WHERE id = ${id} LIMIT 1`;
    if (!rows || rows.length === 0) return res.status(404).json({ error: 'Not found' });

    const s3Res = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: rows[0].s3_key }));
    const latex = await streamToString(s3Res.Body);
    const pdfBuffer = await compileLatexToPdf(latex);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${rows[0].title}.pdf"`);
    return res.send(pdfBuffer);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------------
// MASTER CONTEXT & COMPILATION ROUTES
// -----------------------------------------------------------------------------
app.get('/api/storage/master-context', async (req, res) => {
  try {
    const s3Res = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: 'shreya_master_context.md' }));
    const content = await streamToString(s3Res.Body);
    return res.json({ content });
  } catch (err) {
    // If not yet uploaded, return default template
    return res.json({ content: '# Shreya Roy — Master Career Context\n\n## Professional Summary\nCybersecurity specialist, Machine Learning practitioner, and Full-Stack Developer.\n\n## Projects\n- **EchoMind**: AI conversational insights.\n- **Phishing-Sentinel**: ML-powered phishing attack detection.\n- **OmniShield**: Comprehensive defense suite.\n' });
  }
});

app.post('/api/storage/master-context', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { content } = req.body;
  try {
    await s3.send(new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: 'shreya_master_context.md',
      Body: content || '',
      ContentType: 'text/markdown',
    }));
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/compile', async (req, res) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ error: 'code is required' });

  const startTime = Date.now();
  try {
    const pdfBuffer = await compileLatexToPdf(code);
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    return res.json({
      success: true,
      pdfBase64: pdfBuffer.toString('base64'),
      duration: `${duration}s`,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------------
// GOOGLE GEMINI AI STUDIO
// -----------------------------------------------------------------------------
app.post('/api/ai/generate', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { masterContext, targetRole, targetCompany, jobDescription, templateLatex } = req.body;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'GEMINI_API_KEY is not configured in .env.local' });

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });

    const prompt = `
You are an elite executive resume writer and ATS optimization specialist.
Generate a high-impact, single-page LaTeX resume tailored precisely to the target role.

TARGET ROLE: ${targetRole || 'Software Engineer'}
TARGET COMPANY: ${targetCompany || 'Top Tech'}
JOB DESCRIPTION:
${jobDescription || 'Standard software engineering qualifications'}

MASTER CONTEXT & CAREER HISTORY:
${masterContext || 'Shreya Roy - Full-stack developer and cybersecurity specialist'}

BASE LATEX TEMPLATE:
${templateLatex || ''}

RULES:
1. Output ONLY valid, compilable LaTeX code.
2. DO NOT wrap output in markdown codeblocks (no \`\`\`latex or \`\`\`). Return raw LaTeX only.
3. Keep margins and formatting strictly ATS-friendly.
4. Ensure every LaTeX command is properly closed. Escape special symbols (%, &, $, _, #) correctly.
`;

    const result = await model.generateContent(prompt);
    let output = result.response.text().trim();
    if (output.startsWith('```latex')) output = output.replace(/^```latex\s*/, '');
    if (output.startsWith('```')) output = output.replace(/^```\s*/, '');
    if (output.endsWith('```')) output = output.replace(/\s*```$/, '');

    return res.json({ success: true, latex: output });
  } catch (err) {
    console.error('AI Generate error:', err);
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/ai/refine', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { currentLatex, prompt: userPrompt } = req.body;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'GEMINI_API_KEY not configured' });

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });

    const instruction = `
You are an expert LaTeX developer.
Refine the following LaTeX resume document according to the user's instructions.

USER INSTRUCTION:
${userPrompt}

CURRENT LATEX CODE:
${currentLatex}

RULES:
1. Return ONLY the complete, updated compilable LaTeX code.
2. Do NOT include markdown code blocks (no \`\`\`latex).
3. Preserve all document class, packages, and syntax integrity.
`;

    const result = await model.generateContent(instruction);
    let output = result.response.text().trim();
    if (output.startsWith('```latex')) output = output.replace(/^```latex\s*/, '');
    if (output.startsWith('```')) output = output.replace(/^```\s*/, '');
    if (output.endsWith('```')) output = output.replace(/\s*```$/, '');

    return res.json({ success: true, latex: output });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ============================================================
// INTRO VIDEOS: Stream-Only, Exact-Match & Admin Management
// ============================================================

const INITIAL_PRELOAD_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB initial preload runway
const DEFAULT_CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB subsequent chunks

function normalizeIntroSlug(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Public Exact-Match Resolve (NO fuzzy matching, NO listing of other videos)
app.get('/api/intros/resolve', async (req, res) => {
  const slug = req.query.slug || '';
  if (!slug || typeof slug !== 'string' || !slug.trim()) {
    return res.status(404).json({ found: false });
  }

  try {
    const rows = await sql`
      SELECT iv.id, iv.slug, iv.title, iv.company_name, iv.file_size, iv.paired_resume_id,
             r.title as resume_title, r.target_company as resume_company
      FROM public.intro_videos iv
      LEFT JOIN portfolio_resume r ON r.id = iv.paired_resume_id
      WHERE LOWER(iv.slug) = LOWER(${slug.trim()}) AND iv.is_active = true
      LIMIT 1;
    `;

    if (!rows || rows.length === 0) {
      return res.status(404).json({ found: false });
    }

    const video = rows[0];
    const safeTitle = video.resume_title
      ? video.resume_title.replace(/\.tex$/i, '').replace(/\s+/g, '_')
      : null;

    const pairedResumeUrl = safeTitle
      ? `/resumes/${encodeURIComponent(safeTitle)}.pdf`
      : video.paired_resume_id
      ? `/resumes/${encodeURIComponent(video.paired_resume_id)}.pdf`
      : null;

    return res.json({
      found: true,
      video: {
        id: video.id,
        slug: video.slug,
        title: video.title,
        displayTitle: `Video Introduction - ${video.company_name}`,
        companyName: video.company_name,
        streamUrl: `/api/intros/stream?slug=${encodeURIComponent(video.slug)}`,
        pairedResumeId: video.paired_resume_id || null,
        pairedResumeUrl,
      },
    });
  } catch (err) {
    console.error('Resolve intro error:', err);
    return res.status(500).json({ found: false, error: 'Failed to resolve intro video' });
  }
});

// Stream-Only HTTP 206 Partial Content Video Endpoint
async function handleIntroStream(req, res) {
  const slug = req.query.slug;
  if (!slug || typeof slug !== 'string' || !slug.trim()) {
    return res.status(404).json({ error: 'Video not found' });
  }

  try {
    const rows = await sql`
      SELECT id, slug, title, company_name, s3_key, mime_type, file_size
      FROM public.intro_videos
      WHERE LOWER(slug) = LOWER(${slug.trim()}) AND is_active = true
      LIMIT 1;
    `;

    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: 'Video not found' });
    }

    const video = rows[0];
    const totalSize = parseInt(video.file_size, 10);
    const mimeType = video.mime_type || 'video/mp4';

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': totalSize,
        'Content-Type': mimeType,
        'Content-Disposition': 'inline',
        'Cache-Control': 'public, max-age=3600, s-maxage=86400',
      });
      return res.end();
    }

    const rangeHeader = req.headers.range;
    let start = 0;
    let effectiveChunkSize = INITIAL_PRELOAD_CHUNK_SIZE;
    let end = Math.min(effectiveChunkSize - 1, totalSize - 1);

    if (rangeHeader) {
      const parts = rangeHeader.replace(/bytes=/, '').split('-');
      const parsedStart = parseInt(parts[0], 10);
      if (!isNaN(parsedStart)) {
        start = parsedStart;
      }
      effectiveChunkSize = start === 0 ? INITIAL_PRELOAD_CHUNK_SIZE : DEFAULT_CHUNK_SIZE;
      if (parts[1]) {
        const parsedEnd = parseInt(parts[1], 10);
        if (!isNaN(parsedEnd)) {
          end = Math.min(parsedEnd, start + effectiveChunkSize - 1, totalSize - 1);
        }
      } else {
        end = Math.min(start + effectiveChunkSize - 1, totalSize - 1);
      }
    }

    if (start >= totalSize) {
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
      return res.end();
    }

    const contentLength = end - start + 1;
    const s3Cmd = new GetObjectCommand({
      Bucket: S3_BUCKET,
      Key: video.s3_key,
      Range: `bytes=${start}-${end}`,
    });

    const s3Res = await s3.send(s3Cmd);

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': contentLength,
      'Content-Type': mimeType,
      'Content-Disposition': 'inline',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });

    s3Res.Body.pipe(res);
  } catch (err) {
    console.error('Video stream error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to stream video: ' + err.message });
    }
  }
}

app.head('/api/intros/stream', handleIntroStream);
app.get('/api/intros/stream', handleIntroStream);

// Admin: List all intro videos
app.get('/api/admin/intros', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const rows = await sql`
      SELECT
        iv.id, iv.slug, iv.title, iv.company_name, iv.s3_key,
        iv.mime_type, iv.file_size, iv.is_active, iv.paired_resume_id,
        iv.created_at, iv.updated_at,
        r.title as resume_title, r.target_company as resume_company, r.target_role as resume_role
      FROM public.intro_videos iv
      LEFT JOIN portfolio_resume r ON r.id = iv.paired_resume_id
      ORDER BY iv.created_at DESC;
    `;
    return res.json(rows);
  } catch (err) {
    console.error('Admin list intros error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Admin: Create intro video
app.post('/api/admin/intros', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const {
      slug,
      title,
      company_name,
      s3_key,
      mime_type = 'video/mp4',
      file_size = 0,
      is_active = true,
      paired_resume_id = null,
    } = req.body;

    if (!company_name || !company_name.trim()) {
      return res.status(400).json({ error: 'Company name is required.' });
    }

    const cleanSlug = normalizeIntroSlug(slug || company_name);
    if (!cleanSlug) {
      return res.status(400).json({ error: 'A valid URL slug is required.' });
    }

    if (!s3_key || !s3_key.trim()) {
      return res.status(400).json({ error: 'S3 key for the video is required.' });
    }

    const existing = await sql`
      SELECT id FROM public.intro_videos WHERE LOWER(slug) = LOWER(${cleanSlug}) LIMIT 1;
    `;
    if (existing && existing.length > 0) {
      return res.status(400).json({ error: `The URL slug "${cleanSlug}" is already in use. Please choose another.` });
    }

    const videoTitle = title?.trim() || `Video Introduction - ${company_name.trim()}`;
    const newId = crypto.randomUUID();

    const inserted = await sql`
      INSERT INTO public.intro_videos (
        id, slug, title, company_name, s3_key, mime_type, file_size, is_active, paired_resume_id, created_at, updated_at
      ) VALUES (
        ${newId}, ${cleanSlug}, ${videoTitle}, ${company_name.trim()}, ${s3_key.trim()},
        ${mime_type}, ${parseInt(String(file_size || 0), 10) || 0}, ${Boolean(is_active)}, ${paired_resume_id || null}, NOW(), NOW()
      )
      RETURNING *;
    `;

    return res.status(201).json(inserted[0]);
  } catch (err) {
    console.error('Admin create intro error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Admin: Presigned S3 upload URL
app.post('/api/admin/intros/upload-url', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { contentType = 'video/mp4', slug } = req.body;
    const baseSlug = normalizeIntroSlug(slug || 'intro');
    const s3Key = `intros/${baseSlug || 'video'}-${Date.now()}.mp4`;

    const command = new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: s3Key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 3600 });
    return res.json({ uploadUrl, s3Key, bucket: S3_BUCKET });
  } catch (err) {
    console.error('Presigned URL error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Admin: Update intro video
app.put('/api/admin/intros/:id', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { id } = req.params;
  try {
    const { slug, title, company_name, s3_key, mime_type, file_size, is_active, paired_resume_id } = req.body;

    const existingRows = await sql`SELECT * FROM public.intro_videos WHERE id = ${id} LIMIT 1;`;
    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ error: 'Intro video not found.' });
    }
    const current = existingRows[0];

    let cleanSlug = current.slug;
    if (slug !== undefined) {
      cleanSlug = normalizeIntroSlug(slug);
      if (!cleanSlug) return res.status(400).json({ error: 'Slug cannot be empty.' });
      const slugCheck = await sql`
        SELECT id FROM public.intro_videos WHERE LOWER(slug) = LOWER(${cleanSlug}) AND id != ${id} LIMIT 1;
      `;
      if (slugCheck && slugCheck.length > 0) {
        return res.status(400).json({ error: `The URL slug "${cleanSlug}" is already taken by another intro.` });
      }
    }

    const updatedCompanyName = company_name !== undefined ? company_name.trim() : current.company_name;
    const updatedTitle = title !== undefined && title.trim()
      ? title.trim()
      : (updatedCompanyName ? `Video Introduction - ${updatedCompanyName}` : current.title);
    const updatedS3Key = s3_key !== undefined ? s3_key.trim() : current.s3_key;
    const updatedMime = mime_type !== undefined ? mime_type : current.mime_type;
    const updatedFileSize = file_size !== undefined ? (parseInt(String(file_size), 10) || 0) : current.file_size;
    const updatedIsActive = is_active !== undefined ? Boolean(is_active) : current.is_active;
    const updatedPairedResume = paired_resume_id !== undefined ? (paired_resume_id || null) : current.paired_resume_id;

    const updated = await sql`
      UPDATE public.intro_videos
      SET
        slug = ${cleanSlug},
        title = ${updatedTitle},
        company_name = ${updatedCompanyName},
        s3_key = ${updatedS3Key},
        mime_type = ${updatedMime},
        file_size = ${updatedFileSize},
        is_active = ${updatedIsActive},
        paired_resume_id = ${updatedPairedResume},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *;
    `;

    return res.json(updated[0]);
  } catch (err) {
    console.error('Admin update intro error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Admin: Delete intro video
app.delete('/api/admin/intros/:id', async (req, res) => {
  const session = await verifySession(req);
  if (!session.authenticated) return res.status(401).json({ error: 'Unauthorized' });

  const { id } = req.params;
  try {
    await sql`DELETE FROM public.intro_videos WHERE id = ${id};`;
    return res.json({ success: true, id });
  } catch (err) {
    console.error('Admin delete intro error:', err);
    return res.status(500).json({ error: err.message });
  }
});

if (process.env.VERCEL !== '1') {
  app.listen(PORT, () => {
    console.log(`Backend API server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
