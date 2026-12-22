'use strict';

const fs = require('fs');
const path = require('path');

module.exports = function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (req.method !== 'GET') {
        res.statusCode = 405;
        return res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    }

    const candidates = [
        path.join(process.cwd(), 'data', 'sample.json'),
        path.join(process.cwd(), 'frontend', 'sample.json')
    ];

    for (const filePath of candidates) {
        if (fs.existsSync(filePath)) {
            try {
                const content = fs.readFileSync(filePath, 'utf8');
                res.statusCode = 200;
                return res.end(content);
            } catch (err) {
                res.statusCode = 500;
                return res.end(JSON.stringify({ error: 'Failed to read sample configuration' }));
            }
        }
    }

    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Sample file not found' }));
};
