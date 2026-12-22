'use strict';

const { generateTimetable } = require('../lib/scheduler');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function readJsonBody(req) {
    if (req.body && typeof req.body === 'object') {
        return Promise.resolve(req.body);
    }
    if (typeof req.body === 'string') {
        if (Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) {
            return Promise.reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        }
        return Promise.resolve(JSON.parse(req.body));
    }

    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                req.destroy();
                return reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                const raw = Buffer.concat(chunks).toString('utf8');
                resolve(JSON.parse(raw));
            } catch (err) {
                reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
            }
        });
        req.on('error', reject);
    });
}

module.exports = async function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (req.method !== 'POST') {
        res.statusCode = 405;
        return res.end(JSON.stringify({ success: false, error: 'Method Not Allowed' }));
    }

    try {
        const inputData = await readJsonBody(req);
        const result = generateTimetable(inputData);
        res.statusCode = result.success ? 200 : 400;
        return res.end(JSON.stringify(result));
    } catch (err) {
        res.statusCode = err.statusCode || 400;
        return res.end(JSON.stringify({
            success: false,
            error: err.statusCode === 413
                ? 'Request payload exceeds 1 MB limit.'
                : 'Invalid JSON request payload.'
        }));
    }
};
