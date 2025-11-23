require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const { chromium } = require('playwright');
const cron = require('node-cron');
const path = require('path');

// Global error handlers
process.on('unhandledRejection', (err) => console.error('Unhandled Rejection:', err));
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

const app = express();
const PORT = process.env.PORT || 8080;

app.use(bodyParser.urlencoded({ extended: true }));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// --- Database Setup ---
const db = new sqlite3.Database('./urls.db');
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS urls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    interval TEXT NOT NULL,
    last_status TEXT,
    last_visit TEXT
  )`);
  console.log(`[${new Date().toISOString()}] Database initialized`);
});

// --- Homepage ---
app.get('/', (req, res) => {
  db.all('SELECT * FROM urls', [], (err, rows) => {
    if (err) {
      console.error(`[${new Date().toISOString()}] DB fetch error:`, err);
      res.status(500).send('Database error');
      return;
    }
    res.render('index', { urls: rows });
  });
});

// --- Add new URL ---
app.post('/add', (req, res) => {
  const { url, interval } = req.body;
  db.run('INSERT INTO urls(url, interval) VALUES(?,?)', [url, interval], function(err) {
    if (err) {
      console.error(`[${new Date().toISOString()}] DB insert error:`, err);
      res.status(500).send('Database error');
      return;
    }
    console.log(`[${new Date().toISOString()}] Added URL: ${url} with interval: ${interval}`);
    
    visitPage(url);       // visit immediately
    scheduleVisit(url, interval); // schedule future visits
    res.redirect('/');
  });
});

// --- Visit function ---
async function visitPage(url) {
  if (!/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
  }
  console.log(`\n[${new Date().toISOString()}] Visiting: ${url}`);
  console.log(`\n[${new Date().toISOString()}] Visiting: ${url}`);
  let browser;
  try {
    // Try Playwright Chromium
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    console.log(`[${new Date().toISOString()}] Browser launched`);
    
    const response = await page.goto(url, { waitUntil: 'networkidle' });
    const status = response ? response.status() : 'N/A';
    console.log(`[${new Date().toISOString()}] Page loaded with status: ${status}`);

    await page.waitForTimeout(10000);
    console.log(`[${new Date().toISOString()}] Waited 10 seconds`);

    await page.reload({ waitUntil: 'networkidle' });
    console.log(`[${new Date().toISOString()}] Page refreshed`);

    const now = new Date().toISOString();
    db.run('UPDATE urls SET last_status=?, last_visit=? WHERE url=?', [status, now, url], (err) => {
      if (err) console.error(`[${new Date().toISOString()}] DB update error for ${url}:`, err);
      else console.log(`[${new Date().toISOString()}] DB updated: status=${status}, last_visit=${now}`);
    });

  } catch (err) {
    console.error(`[${new Date().toISOString()}] Chromium visit failed for ${url}:`, err.message);
    console.log(`[${new Date().toISOString()}] Falling back to HTTP fetch`);

    // Fallback using native fetch
    try {
      const res = await global.fetch(url);
      const status = res.status;
      console.log(`[${new Date().toISOString()}] HTTP fetch status: ${status}`);
      const now = new Date().toISOString();
      db.run('UPDATE urls SET last_status=?, last_visit=? WHERE url=?', [status, now, url], (err) => {
        if (err) console.error(`[${new Date().toISOString()}] DB update error for ${url}:`, err);
        else console.log(`[${new Date().toISOString()}] DB updated via fetch: status=${status}, last_visit=${now}`);
      });
    } catch (fetchErr) {
      console.error(`[${new Date().toISOString()}] HTTP fetch failed for ${url}:`, fetchErr.message);
    }
  } finally {
    if (browser) {
      await browser.close();
      console.log(`[${new Date().toISOString()}] Browser closed`);
    }
  }
}

// --- Schedule visits ---
function scheduleVisit(url, interval) {
  cron.schedule(interval, () => {
    console.log(`[${new Date().toISOString()}] Cron triggered for: ${url}`);
    visitPage(url);
  });
  console.log(`[${new Date().toISOString()}] Scheduled cron for ${url} with interval "${interval}"`);
}

// --- Initialize scheduled visits from DB ---
db.all('SELECT * FROM urls', [], (err, rows) => {
  if (err) {
    console.error(`[${new Date().toISOString()}] DB fetch error on startup:`, err);
    return;
  }
  rows.forEach(row => scheduleVisit(row.url, row.interval));
});

// --- Immediately visit all URLs on startup ---
db.all('SELECT * FROM urls', [], (err, rows) => {
  if (err) {
    console.error(`[${new Date().toISOString()}] DB fetch error for initial visits:`, err);
    return;
  }
  rows.forEach(row => {
    console.log(`[${new Date().toISOString()}] Initial visit for: ${row.url}`);
    visitPage(row.url);
  });
});

// --- Start server ---
app.listen(PORT, () => console.log(`[${new Date().toISOString()}] Dashboard running on http://localhost:${PORT}`));
