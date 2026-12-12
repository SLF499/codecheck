#!/usr/bin/env node
/*!
 * 记一笔 · 手机访问用的本地静态服务器（零依赖）
 * 用法：node serve.js   或双击「手机访问.bat」
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = __dirname;
const START_PORT = Number(process.env.PORT) || 8000;
let port = START_PORT;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8'
};

function sendText(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(text);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (e) {
    return sendText(res, 400, 'Bad Request');
  }
  if (pathname.endsWith('/')) pathname += 'index.html';

  const filePath = path.normalize(path.join(ROOT, pathname));
  const rel = path.relative(ROOT, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return sendText(res, 403, 'Forbidden');

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendText(res, 404, '404 Not Found');
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
});

function lanIps() {
  const skip = /(vmware|virtualbox|vethernet|hyper-v|wsl|loopback|docker|tap|tun)/i;
  const list = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue;
      list.push({ name, address: a.address, virtual: skip.test(name) });
    }
  }
  list.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  return list;
}

function printInfo(p) {
  const ips = lanIps();
  const line = '─'.repeat(46);
  console.log('');
  console.log('  ┌' + line + '┐');
  console.log('  │  记一笔 · 手机访问' + ' '.repeat(27) + '│');
  console.log('  └' + line + '┘');
  console.log('');
  console.log('  电脑打开：  http://localhost:' + p);
  if (ips.length) {
    console.log('');
    console.log('  手机打开（手机和电脑连同一个 Wi-Fi）：');
    ips.forEach((ip) => {
      console.log('    http://' + ip.address + ':' + p + '   (' + ip.name + ')');
    });
  } else {
    console.log('  没有找到局域网 IP，请检查网络连接。');
  }
  console.log('');
  console.log('  提示：');
  console.log('  · 手机和电脑必须在同一个 Wi-Fi 下；');
  console.log('  · 第一次运行若 Windows 弹出防火墙提示，请勾选「专用网络」并允许；');
  console.log('  · 如果手机打不开，校园网/公司网可能隔离了设备，');
  console.log('    可改用手机开热点给电脑连，或把项目部署到网上（见 README）。');
  console.log('  · 数据保存在各自手机的浏览器里，和电脑不互通；');
  console.log('    换设备时用「我的 → 导出 JSON / 导入备份」。');
  console.log('');
  console.log('  按 Ctrl + C 停止服务。');
  console.log('');
}

function listen(p) {
  server.listen(p, '0.0.0.0', () => {
    port = p;
    printInfo(p);
  });
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && port < START_PORT + 20) {
    port += 1;
    listen(port);
    return;
  }
  console.error('\n启动失败：' + err.message);
  process.exit(1);
});

process.on('SIGINT', () => {
  console.log('\n已停止。');
  process.exit(0);
});

listen(port);
