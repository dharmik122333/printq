import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

function launch(name, args) {
  const proc = spawn(npmCmd, args, {
    stdio: 'inherit',
    shell: isWin,
  });
  proc.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  return proc;
}

const api = launch('API', ['--workspace=@printq/api', 'run', 'dev']);
const web = launch('WEB', ['--workspace=@printq/web', 'run', 'dev']);

process.on('SIGINT', () => {
  api.kill('SIGINT');
  web.kill('SIGINT');
  process.exit(0);
});
