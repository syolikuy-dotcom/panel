import type { ServerRuntime } from './types';

export interface ServerBlueprint {
  id: string;
  runtime: ServerRuntime;
  name: string;
  description: string;
  startupCommand: string;
  files: { path: string; content: string }[];
}

export const SERVER_BLUEPRINTS: ServerBlueprint[] = [
  {
    id: 'blank-node',
    runtime: 'nodejs',
    name: 'Workspace Kosong',
    description: 'Direktori kosong siap diisi file proyek Node.js Anda.',
    startupCommand: 'node index.js',
    files: [],
  },
  {
    id: 'node-http',
    runtime: 'nodejs',
    name: 'Node.js HTTP Server',
    description: 'Server HTTP bawaan Node.js dengan endpoint healthcheck JSON.',
    startupCommand: 'node index.js',
    files: [
      {
        path: 'package.json',
        content: JSON.stringify(
          {
            name: 'cmnty-node-service',
            version: '1.0.0',
            private: true,
            main: 'index.js',
            scripts: {
              start: 'node index.js',
            },
          },
          null,
          2
        ) + '\n',
      },
      {
        path: 'index.js',
        content: `const http = require('node:http');

const port = Number(process.env.PORT) || 3000;
const startedAt = Date.now();

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', \`http://\${req.headers.host || 'localhost'}\`);
  console.log(\`[\${new Date().toISOString()}] \${req.method} \${url.pathname}\`);

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, uptimeSec: Math.floor((Date.now() - startedAt) / 1000) }));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      service: 'cmnty-node-service',
      status: 'running',
      port,
      timestamp: new Date().toISOString(),
    })
  );
});

server.listen(port, '0.0.0.0', () => {
  console.log(\`Server listening on http://0.0.0.0:\${port}\`);
});
`,
      },
    ],
  },
  {
    id: 'node-interactive',
    runtime: 'nodejs',
    name: 'Node.js Worker & CLI',
    description: 'Worker interaktif yang menerima perintah langsung via Console stdin.',
    startupCommand: 'node index.js',
    files: [
      {
        path: 'index.js',
        content: `const readline = require('node:readline');

console.log('Worker started. Ketik "help", "status", atau "exit" di console.');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: '',
});

const startedAt = Date.now();

rl.on('line', (line) => {
  const cmd = line.trim().toLowerCase();
  if (cmd === 'help') {
    console.log('Perintah tersedia: help, status, ping, exit');
  } else if (cmd === 'status') {
    const up = Math.floor((Date.now() - startedAt) / 1000);
    console.log(\`Status: OK | Uptime: \${up}s | Mem: \${Math.round(process.memoryUsage().rss / 1024 / 1024)} MiB\`);
  } else if (cmd === 'ping') {
    console.log('pong');
  } else if (cmd === 'exit') {
    console.log('Shutting down worker...');
    process.exit(0);
  } else if (cmd) {
    console.log(\`Unknown command: \${cmd}\`);
  }
});
`,
      },
    ],
  },
  {
    id: 'blank-python',
    runtime: 'python',
    name: 'Workspace Kosong',
    description: 'Direktori kosong siap diisi skrip atau aplikasi Python Anda.',
    startupCommand: 'python3 -u main.py',
    files: [],
  },
  {
    id: 'python-http',
    runtime: 'python',
    name: 'Python HTTP Server',
    description: 'Server HTTP standar Python dengan endpoint status JSON.',
    startupCommand: 'python3 -u main.py',
    files: [
      {
        path: 'main.py',
        content: `import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "3000"))
STARTED_AT = time.time()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        payload = {
            "service": "cmnty-python-service",
            "status": "running",
            "path": self.path,
            "uptime_sec": int(time.time() - STARTED_AT),
        }
        body = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        print(f"[HTTP] {self.address_string()} - {fmt % args}", flush=True)


if __name__ == "__main__":
    print(f"Python server listening on http://0.0.0.0:{PORT}", flush=True)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.serve_forever()
`,
      },
    ],
  },
  {
    id: 'python-interactive',
    runtime: 'python',
    name: 'Python Interactive CLI',
    description: 'Skrip Python interaktif dengan pembacaan stdin langsung dari Console.',
    startupCommand: 'python3 -u main.py',
    files: [
      {
        path: 'main.py',
        content: `import sys
import time

started_at = time.time()
print("Python worker siap. Ketik 'help', 'status', atau 'exit' di console.", flush=True)

while True:
    try:
        line = input()
    except EOFError:
        break

    cmd = line.strip().lower()
    if cmd == "help":
        print("Perintah: help, status, ping, exit", flush=True)
    elif cmd == "status":
        print(f"Uptime: {int(time.time() - started_at)}s | Python: {sys.version.split()[0]}", flush=True)
    elif cmd == "ping":
        print("pong", flush=True)
    elif cmd == "exit":
        print("Berhenti...", flush=True)
        break
    elif cmd:
        print(f"Perintah tidak dikenal: {cmd}", flush=True)
`,
      },
    ],
  },
];

export interface FileTemplateOption {
  id: string;
  label: string;
  defaultName: string;
  content: string;
}

export const FILE_TEMPLATES: FileTemplateOption[] = [
  {
    id: 'empty',
    label: 'File Kosong',
    defaultName: 'index.js',
    content: '',
  },
  {
    id: 'node-http',
    label: 'Node.js HTTP Server',
    defaultName: 'index.js',
    content: `const http = require('node:http');
const port = Number(process.env.PORT) || 3000;

http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, path: req.url }));
}).listen(port, '0.0.0.0', () => {
  console.log(\`Listening on :\${port}\`);
});
`,
  },
  {
    id: 'python-main',
    label: 'Python Main Script',
    defaultName: 'main.py',
    content: `import os

port = int(os.environ.get("PORT", "3000"))
print(f"Service initialized on port {port}", flush=True)
`,
  },
  {
    id: 'package-json',
    label: 'package.json',
    defaultName: 'package.json',
    content: JSON.stringify(
      {
        name: 'app',
        version: '1.0.0',
        private: true,
        main: 'index.js',
        scripts: {
          start: 'node index.js',
        },
        dependencies: {},
      },
      null,
      2
    ) + '\n',
  },
  {
    id: 'requirements',
    label: 'requirements.txt',
    defaultName: 'requirements.txt',
    content: `# Tambahkan dependensi Python di bawah ini\n`,
  },
  {
    id: 'dotenv',
    label: '.env',
    defaultName: '.env',
    content: `NODE_ENV=production\n`,
  },
];

export const STARTUP_PRESETS: Record<ServerRuntime, { label: string; command: string }[]> = {
  nodejs: [
    { label: 'node index.js', command: 'node index.js' },
    { label: 'npm start', command: 'npm start' },
    { label: 'npx tsx src/index.ts', command: 'npx tsx src/index.ts' },
    { label: 'nodemon index.js', command: 'nodemon index.js' },
  ],
  python: [
    { label: 'python3 -u main.py', command: 'python3 -u main.py' },
    { label: 'python3 -u app.py', command: 'python3 -u app.py' },
    { label: 'uvicorn main:app', command: 'uvicorn main:app --host 0.0.0.0' },
    { label: 'gunicorn app:app', command: 'gunicorn app:app --bind 0.0.0.0:4001' },
  ],
};
