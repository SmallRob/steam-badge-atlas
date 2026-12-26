'use strict';
/**
 * 零依赖本地预览服务器（仅服务本仓库目录）
 * 用法：node preview/serve.js [port]   默认 http://127.0.0.1:8188/preview/badges.html
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.argv[2]) || 8188;

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.md': 'text/plain; charset=utf-8',
};

function createServer() {
    return http.createServer((req, res) => {
        try {
            const url = new URL(req.url, 'http://127.0.0.1');
            let pathname = decodeURIComponent(url.pathname);
            if (pathname === '/') pathname = '/preview/badges.html';
            const file = path.resolve(ROOT, '.' + pathname);
            if (!file.startsWith(ROOT + path.sep)) {
                res.writeHead(403).end('Forbidden');
                return;
            }
            if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
                res.writeHead(404).end('Not Found');
                return;
            }
            const ext = path.extname(file).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            fs.createReadStream(file).pipe(res);
        } catch (e) {
            res.writeHead(500).end('Internal Error');
        }
    });
}

if (require.main === module) {
    createServer().listen(PORT, '127.0.0.1', () => {
        console.log(`SBC 本地预览已启动：http://127.0.0.1:${PORT}/preview/badges.html`);
    });
}

module.exports = { createServer };
