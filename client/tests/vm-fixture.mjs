// Synthetic guest boundary only. The actual Rust auth, revision gates and media SFU stay in path.
import { createServer } from 'node:net';
import { request } from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';

export async function startVmFixture(directory) {
  const socket = `${directory}/qmp.sock`;
  const events = [];
  let ledger = Promise.resolve();
  const server = createServer(connection => {
    connection.setEncoding('utf8');
    connection.write(JSON.stringify({ QMP: { version: { qemu: { major: 8, minor: 0, micro: 0 }, package: '' }, capabilities: [] } }) + '\r\n');
    let input = '';
    connection.on('data', chunk => {
      input += chunk;
      for (let end; (end = input.indexOf('\n')) >= 0;) {
        const line = input.slice(0, end); input = input.slice(end + 1);
        try {
          const message = JSON.parse(line);
          if (message.execute === 'input-send-event') events.push(...message.arguments.events);
          if (!['qmp_capabilities', 'input-send-event'].includes(message.execute)) throw Error('unexpected QMP command');
          const snapshot = JSON.stringify(events);
          // Publish atomically before acknowledging QMP so readers never see a partial ledger.
          ledger = ledger.then(async () => {
            await writeFile(`${directory}/vm-events.next`, snapshot);
            await rename(`${directory}/vm-events.next`, `${directory}/vm-events.json`);
            connection.write(JSON.stringify({ return: {}, id: message.id }) + '\r\n');
          }).catch(() => connection.destroy());
        } catch { connection.destroy(); }
      }
    });
    connection.on('error', () => {});
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  await writeFile(`${directory}/vm-events.json`, '[]');
  return { env: { HOUSECALL_VM_QMP_SOCKET: socket, HOUSECALL_VM_MEDIA_SOCKET: `${directory}/publisher.sock`, HOUSECALL_VM_MEDIA_UID: String(process.getuid()) }, stop: () => new Promise(resolve => server.close(resolve)) };
}

export async function vmBridge(directory, action, body) {
  if (!['status', 'join', 'heartbeat', 'leave'].includes(action)) throw Error('unknown fixture bridge action');
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: `${directory}/publisher.sock`, path: `/v1/vm-publisher/${action}`, method: action === 'status' ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, timeout: 10000 }, response => {
      let content = '';
      response.setEncoding('utf8'); response.on('data', chunk => { content += chunk; if (content.length > 131072) req.destroy(Error('fixture bridge response too large')); });
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(Error(`VM bridge HTTP ${response.statusCode}`));
        try { resolve(JSON.parse(content)); } catch (error) { reject(error); }
      });
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(Error('fixture bridge deadline')));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

export async function vmEvents(directory) { return JSON.parse(await readFile(`${directory}/vm-events.json`, 'utf8')); }
