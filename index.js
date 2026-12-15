const { spawn } = require('child_process');
const Path = require('path');

class ShinraMeter {
    constructor(m) {
        const meterPath = Path.join(__dirname, 'ShinraMeter.exe');

        m.clientInterface.once('ready', () => {
            m.log('Starting Shinra Meter...');
            const shinra = spawn(meterPath, ['--toolbox'], { stdio: 'ignore', detached: true });
            // Without this listener a failed start (file missing, removed by an antivirus, no access) throws in Toolbox.
            shinra.on('error', e => m.error(`Could not start Shinra Meter (${e.code || e.message}: ${meterPath}). Reinstall the mod, and check that your antivirus did not remove or block ShinraMeter.exe.`));
            shinra.on('exit', () => m.log('Shinra exited because it closed or it is already running.'));
        });
    }
}
exports.ClientMod = ShinraMeter;
