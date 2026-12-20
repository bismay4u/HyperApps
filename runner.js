/*
 * Minimal supervisor for `npm start`.
 * Runs index.js and starts it again when it stops: at once after a clean exit
 * (the Setup > Updates and DevIDE restart buttons), and after a short pause when
 * it crashed. It gives up after repeated crashes in a short time.
 * Under PM2 this file is not needed: PM2 runs index.js and restarts it itself.
 * */
const { spawn } = require('child_process');
const path = require('path');

let child = null;
let stopping = false;
let crashes = [];
const MAX_CRASHES = 5;
const CRASH_WINDOW_MS = 60000;
const RESTART_DELAY_MS = 2000;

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
        if (stopping) process.exit(signal ? 1 : code);

        crashes = [...crashes.filter(t => Date.now() - t < CRASH_WINDOW_MS), Date.now()];
        if (crashes.length > MAX_CRASHES) {
            console.error('\nHyperApps keeps crashing. Not restarting; see logs/.');
            process.exit(1);
        }
        console.error(`\nHyperApps stopped unexpectedly (${signal || code}). Restarting…\n`);
        setTimeout(() => { if (!stopping) start(); }, RESTART_DELAY_MS);
    });
}

['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(sig => process.on(sig, () => {
    stopping = true;
    if (child.exitCode !== null || child.signalCode !== null) process.exit(0); // waiting to restart
    child.kill(sig);
}));

start();
