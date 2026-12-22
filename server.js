/*
 * Smart Classroom & Multi-Section Timetable Scheduler - Local Server
 *
 * Hardened Node.js HTTP server:
 *   1. Serves frontend HTML/CSS/JS safely (path traversal protected).
 *   2. Enforces security headers and request payload size limits.
 *   3. Uses the C++ binary when available locally, or falls back to
 *      the pure-JS backtracking engine (lib/scheduler.js) used on Vercel.
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { generateTimetable } = require('./lib/scheduler');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB limit

const FRONTEND_DIR = path.resolve(__dirname, 'frontend');
const DATA_DIR = path.resolve(__dirname, 'data');
const SCHEDULER_PATH = process.platform === 'win32' && fs.existsSync(path.join(__dirname, 'scheduler.exe'))
    ? path.join(__dirname, 'scheduler.exe')
    : path.join(__dirname, 'scheduler');

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
};

function setSecurityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function sendJson(res, statusCode, payload) {
    setSecurityHeaders(res);
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
}

function readRequestBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                req.destroy();
                return reject(Object.assign(new Error('Request payload exceeds 1 MB limit.'), { statusCode: 413 }));
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function runNativeScheduler(inputData) {
    return new Promise((resolve, reject) => {
        const reqId = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
        const reqInputFile = path.join(DATA_DIR, `input_${reqId}.json`);
        const reqOutputFile = path.join(DATA_DIR, `output_${reqId}.json`);

        const cleanup = () => {
            try { if (fs.existsSync(reqInputFile)) fs.unlinkSync(reqInputFile); } catch (e) {}
            try { if (fs.existsSync(reqOutputFile)) fs.unlinkSync(reqOutputFile); } catch (e) {}
        };

        try {
            const serialized = JSON.stringify(inputData, null, 2);
            fs.writeFileSync(reqInputFile, serialized);
            try { fs.writeFileSync(path.join(DATA_DIR, 'input.json'), serialized); } catch (e) {}
        } catch (err) {
            cleanup();
            return reject(err);
        }

        execFile(SCHEDULER_PATH, [reqInputFile, reqOutputFile], {
            cwd: __dirname,
            timeout: 15000,
            maxBuffer: 2 * 1024 * 1024
        }, (error, stdout, stderr) => {
            if (stdout) console.log('Scheduler output:\n', stdout);
            if (stderr) console.error('Scheduler error output:\n', stderr);

            if (error) {
                cleanup();
                return reject(new Error(stderr.trim() || stdout.trim() || error.message));
            }

            try {
                if (!fs.existsSync(reqOutputFile)) {
                    throw new Error('Scheduler failed to produce output file');
                }
                const outputJsonStr = fs.readFileSync(reqOutputFile, 'utf8');
                try { fs.writeFileSync(path.join(DATA_DIR, 'output.json'), outputJsonStr); } catch (e) {}
                resolve(JSON.parse(outputJsonStr));
            } catch (readErr) {
                reject(readErr);
            } finally {
                cleanup();
            }
        });
    });
}

const server = http.createServer(async function(req, res) {
    setSecurityHeaders(res);

    let urlPath = '/';
    try {
        urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    } catch (e) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad Request');
    }

    if (urlPath.includes('\0')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad Request');
    }

    // GET /api/sample - Return reference sample configuration
    if (req.method === 'GET' && (urlPath === '/api/sample' || urlPath === '/data/sample.json' || urlPath === '/data/graphic_era_sample.json')) {
        const sampleFile = fs.existsSync(path.join(DATA_DIR, 'sample.json'))
            ? path.join(DATA_DIR, 'sample.json')
            : path.join(FRONTEND_DIR, 'sample.json');
        fs.readFile(sampleFile, 'utf8', (err, content) => {
            if (err) {
                return sendJson(res, 404, { error: 'Sample file not found' });
            }
            sendJson(res, 200, content);
        });
        return;
    }

    // POST /generate or /api/generate - Run scheduler
    if (req.method === 'POST' && (urlPath === '/generate' || urlPath === '/api/generate')) {
        try {
            const rawBody = await readRequestBody(req);
            let inputData;
            try {
                inputData = JSON.parse(rawBody);
            } catch (parseErr) {
                return sendJson(res, 400, {
                    success: false,
                    error: 'Invalid JSON request payload.'
                });
            }

            if (!inputData || typeof inputData !== 'object' || Array.isArray(inputData)) {
                return sendJson(res, 400, {
                    success: false,
                    error: 'Request payload must be a JSON object.'
                });
            }

            const result = generateTimetable(inputData);
            if (result.success) {
                try {
                    fs.writeFileSync(path.join(DATA_DIR, 'output.json'), JSON.stringify(result, null, 2));
                } catch (e) {}
                return sendJson(res, 200, result);
            }

            // If JS engine couldn't solve and native binary exists, try native binary
            if (fs.existsSync(SCHEDULER_PATH)) {
                try {
                    const nativeResult = await runNativeScheduler(inputData);
                    return sendJson(res, nativeResult.success ? 200 : 400, nativeResult);
                } catch (nativeErr) {
                    // Fall through to report original error
                }
            }

            return sendJson(res, 400, result);
        } catch (err) {
            return sendJson(res, err.statusCode || 500, {
                success: false,
                error: err.statusCode === 413
                    ? 'Request payload exceeds 1 MB limit.'
                    : 'Failed to generate timetable.'
            });
        }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Method Not Allowed');
    }

    // Serve static files from frontend/ with strict path traversal protection
    const requested = (urlPath === '/' || urlPath === '') ? '/index.html' : urlPath;
    const resolvedPath = path.resolve(FRONTEND_DIR, '.' + requested);

    if (resolvedPath !== FRONTEND_DIR && !resolvedPath.startsWith(FRONTEND_DIR + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden');
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    fs.readFile(resolvedPath, (err, content) => {
        if (err) {
            if (err.code === 'ENOENT' || err.code === 'EISDIR') {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                return res.end('Not Found');
            }
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('Server Error');
        }
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(req.method === 'HEAD' ? undefined : content);
    });
});

server.listen(PORT, HOST, function() {
    console.log('========================================================');
    console.log('  Smart Classroom & Multi-Section Timetable Scheduler');
    console.log('  Local:   http://localhost:' + PORT);
    console.log('  Network: http://127.0.0.1:' + PORT);
    console.log('========================================================');
});
