/*
 * Minimal supervisor for `npm start`.
 * Runs index.js and starts it again when it exits cleanly, which is how the
 * Setup > Updates (and DevIDE) restart buttons work. Crashes are not retried.
 * Under PM2 this file is not needed: PM2 runs index.js and restarts it itself.
 * */
const { spawn } = require('child_process');
const path = require('path');

let child = null;
let stopping = false;

function start() {
    child = spawn(process.execPath, ['--experimental-sqlite', path.join(__dirname, 'index.js')], {
        cwd: __dirname,
        stdio: 'inherit',
        env: { ...process.env, HYPERAPPS_SUPERVISED: '1' }
    });

    child.on('exit', (code, signal) => {
        if (!stopping && code === 0) {
            console.log('\nRestarting HyperApps...\n');
            return start();
        }
        process.exit(signal ? 1 : code);
    });
}

['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(sig => process.on(sig, () => {
    stopping = true;
    child.kill(sig);
}));

start();
