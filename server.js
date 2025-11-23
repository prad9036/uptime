require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const { chromium } = require('playwright');
const cron = require('node-cron');
const path = require('path');

process.on('unhandledRejection', (err) => console.error('Unhandled Rejection:', err));
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

const app = express();
const PORT = process.env.PORT || 8080;

app.use(bodyParser.urlencoded({ extended: true }));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// --- Database ---
const db = new sqlite3.Database('./urls.db');
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS urls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    url TEXT NOT NULL,
    interval TEXT NOT NULL,
    last_status TEXT,
    last_visit TEXT
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    param1 TEXT,
    param2 TEXT,
    sequence_order INTEGER,
    FOREIGN KEY(url_id) REFERENCES urls(id) ON DELETE CASCADE
  )`);
  console.log(`[${new Date().toISOString()}] Database initialized`);
});

// --- Routes ---
app.get('/', (req, res) => {
  db.all(`
    SELECT 
      urls.*, 
      COUNT(steps.id) as step_count 
    FROM urls 
    LEFT JOIN steps ON urls.id = steps.url_id 
    GROUP BY urls.id
  `, [], (err, urls) => {
    if (err) return res.status(500).send(err.message);
    res.render('index', { urls });
  });
});

// Add URL
app.post('/add', (req, res) => {
  const { name, url, interval } = req.body;
  db.run('INSERT INTO urls(name,url,interval) VALUES(?,?,?)', [name, url, interval], function(err){
    if(err) return res.status(500).send(err.message);
    console.log(`[${new Date().toISOString()}] Added URL: ${url}`);
    scheduleVisit(this.lastID, interval);
    res.redirect('/');
  });
});

// Delete URL
app.post('/delete/:id', (req, res) => {
  const id = req.params.id;
  db.run('DELETE FROM urls WHERE id=?', [id], (err)=>{
    if(err) return res.status(500).send(err.message);
    console.log(`[${new Date().toISOString()}] Deleted URL ID ${id}`);
    res.redirect('/');
  });
});

// Edit URL
app.post('/edit/:id', (req,res)=>{
  const id = req.params.id;
  const { name, url, interval } = req.body;
  db.run('UPDATE urls SET name=?, url=?, interval=? WHERE id=?', [name,url,interval,id], (err)=>{
    if(err) return res.status(500).send(err.message);
    console.log(`[${new Date().toISOString()}] Edited URL ID ${id}`);
    res.redirect('/');
  });
});

// Add Step
app.post('/step/add/:url_id', (req,res)=>{
  const url_id = req.params.url_id;
  const { action, param1, param2 } = req.body;
  db.get('SELECT MAX(sequence_order) as maxOrder FROM steps WHERE url_id=?',[url_id],(err,row)=>{
    if(err) return res.status(500).send(err.message);
    const seq = (row?.maxOrder||0)+1;
    db.run('INSERT INTO steps(url_id,action,param1,param2,sequence_order) VALUES(?,?,?,?,?)',
      [url_id,action,param1,param2,seq],(err)=>{
      if(err) return res.status(500).send(err.message);
      console.log(`[${new Date().toISOString()}] Added step ${action} for URL ${url_id}`);
      res.redirect('/');
    });
  });
});

// Delete Step
app.post('/step/delete/:id', (req,res)=>{
  const id = req.params.id;
  db.run('DELETE FROM steps WHERE id=?',[id],(err)=>{
    if(err) return res.status(500).send(err.message);
    console.log(`[${new Date().toISOString()}] Deleted step ID ${id}`);
    res.redirect('/');
  });
});

app.get('/steps/:url_id', (req, res) => {
  const url_id = req.params.url_id;
  db.all('SELECT * FROM steps WHERE url_id = ? ORDER BY sequence_order', [url_id], (err, steps) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(steps);
  });
});

// --- Visit Function ---
async function executeSteps(url_id, url) {
  const browser = await chromium.launch({ headless:true, args:['--no-sandbox']});
  const page = await browser.newPage();
  console.log(`[${new Date().toISOString()}] Visiting URL ID ${url_id}: ${url}`);

  db.all('SELECT * FROM steps WHERE url_id=? ORDER BY sequence_order', [url_id], async (err, steps)=>{
    if(err){
      console.error(err); await browser.close(); return;
    }
    for(const step of steps){
      try{
        switch(step.action){
          case 'open':
            await page.goto(step.param1, {waitUntil:'networkidle'});
            console.log(`Opened ${step.param1}`);
            break;
          case 'scroll':
            await page.evaluate(({x,y})=>window.scrollTo(x,y), {x:parseInt(step.param1),y:parseInt(step.param2)});
            console.log(`Scrolled to ${step.param1},${step.param2}`);
            break;
          case 'zoom':
            await page.evaluate(level=>document.body.style.zoom=level, parseFloat(step.param1));
            console.log(`Zoom set to ${step.param1}`);
            break;
          case 'screenshot':
            await page.screenshot({path:step.param1||`ss_${Date.now()}.png`});
            console.log(`Screenshot ${step.param1}`);
            break;
          case 'wait':
            await page.waitForTimeout(parseInt(step.param1)||1000);
            console.log(`Waited ${step.param1} ms`);
            break;
          case 'reload':
            await page.reload({waitUntil:'networkidle'});
            console.log(`Page reloaded`);
            break;
          default:
            console.warn(`Unknown action ${step.action}`);
        }
      }catch(e){
        console.error(`Error in step ${step.action}:`, e.message);
      }
    }
    const now = new Date().toISOString();
    db.run('UPDATE urls SET last_status=?, last_visit=? WHERE id=?', ['done',now,url_id]);
    await browser.close();
    console.log(`[${new Date().toISOString()}] Finished visiting URL ID ${url_id}`);
  });
}

// --- Cron Scheduler ---
function humanToCron(text){
  // Simple converter: "every 5 minutes", "every 2 hours"
  if(/every (\d+) minutes?/i.test(text)){
    const minutes=text.match(/every (\d+)/i)[1];
    return `*/${minutes} * * * *`;
  }
  if(/every (\d+) hours?/i.test(text)){
    const hours=text.match(/every (\d+)/i)[1];
    return `0 */${hours} * * *`;
  }
  return text; // fallback as cron
}

function scheduleVisit(url_id, interval){
  const cronStr = humanToCron(interval);
  db.get('SELECT url FROM urls WHERE id=?',[url_id],(err,row)=>{
    if(err || !row) return;
    const url = row.url;
    cron.schedule(cronStr, ()=>{ executeSteps(url_id,url); });
    console.log(`[${new Date().toISOString()}] Scheduled URL ID ${url_id} with interval "${interval}"`);
  });
}

// --- Initialize existing URLs ---
db.all('SELECT * FROM urls',[],(err,rows)=>{
  if(err) return;
  rows.forEach(r=>scheduleVisit(r.id,r.interval));
  rows.forEach(r=>executeSteps(r.id,r.url));
});

// --- Start server ---
app.listen(PORT,()=>console.log(`[${new Date().toISOString()}] Dashboard running on http://localhost:${PORT}`));
