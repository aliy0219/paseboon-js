import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Raw input never crosses the native process boundary.
export class AntiGari {
  status = 'Off';
  child = null;
  busy = false;

  constructor({ helper, changed, respond }) {
    Object.assign(this, { helper, changed, respond });
  }

  update(status) {
    this.status = status;
    this.changed(status);
  }

  stop(status = 'Off') {
    const child = this.child;
    this.child = null;
    child?.kill();
    this.update(status);
  }

  start(config) {
    this.stop('Starting…');
    const child = spawn(this.helper, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    const failed = (code, signal) => {
      if (this.child !== child) return;
      const reason = signal || code?.code || code;
      if (code === 3) this.stop('Allow Input Monitoring, then restart Paseboon.');
      else if (code === 4) this.stop('Keyboard event tap failed. Check Input Monitoring and restart.');
      else this.stop(`Helper unavailable (${reason}). Rebuild and save again.`);
    };
    child.once('error', failed);
    child.once('exit', failed);
    child.stdin.on('error', () => {}); // exit handler reports a closed pipe
    child.stdin.end(JSON.stringify(config) + '\n');
    createInterface({ input: child.stdout }).on('line', async (line) => {
      if (this.child !== child) return;
      if (line === 'ready') this.update('Armed');
      if (line !== 'match' || this.busy || this.status !== 'Armed') return;
      this.busy = true;
      try {
        await this.respond();
      } catch {
        this.changed('Response failed. Check the lock status.');
      } finally {
        this.busy = false;
      }
    });
  }
}

export async function captureAndLock({ options, camera, screen, lock, timeout, report }) {
  const sources = { camera, screen };
  const selected = Object.keys(sources).filter(key => options[key] === true);
  if (!selected.length) return lock();

  let timer;
  const captures = Promise.allSettled(selected.map(key => Promise.resolve().then(sources[key])));
  try {
    await Promise.race([captures, new Promise(resolve => { timer = setTimeout(resolve, timeout); })]);
  } finally {
    clearTimeout(timer);
    void captures.then(results => report(selected.filter((_, i) => results[i].status === 'rejected')));
    await lock();
  }
}
