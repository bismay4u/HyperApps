// Every path built from request or AI input goes through here
const NAME_PATTERN = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/; // same rule as the plugin loader: never "." or ".."

const pluginRoot = () => path.resolve(_CONFIG.PLUGIN_PATH);

function isInside(base, target) {
    const rel = path.relative(base, target);
    return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

const hasGitSegment = rel => rel.split(path.sep).some(part => part.toLowerCase() === '.git');

function checkName(name) {
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw new Error('Invalid plugin name');
    return name;
}

// Core plugins are versioned with the platform repo and are not editable here
function checkNotCore(name) {
    if (getCorePluginName(name)) throw new Error(`"${name}" is a core plugin and cannot be changed from DevIDE`);
    return name;
}

// Directory of an existing plugin. The name must match the folder exactly, so
// aliases on case-insensitive disks (e.g. "devIDE") are rejected.
function pluginDir(name) {
    checkName(name);
    checkNotCore(name);
    const root = pluginRoot();
    const dir = path.join(root, name);
    if (!fs.readdirSync(root).includes(name) || !fs.statSync(dir).isDirectory()) {
        throw new Error(`Plugin "${name}" not found`);
    }
    return dir;
}

// Absolute path of something strictly inside a plugin folder, outside its .git
function filePath(name, file) {
    const base = pluginDir(name);
    if (typeof file !== 'string' || !file || file.includes('\0')) throw new Error('Invalid file path');
    const abs = path.resolve(base, file);
    if (!isInside(base, abs)) throw new Error('Path traversal denied');
    const rel = path.relative(base, abs);
    if (hasGitSegment(rel)) throw new Error('The .git folder cannot be accessed');

    // A symlink inside the plugin must not lead outside it
    const realBase = fs.realpathSync(base);
    let current = base;
    for (const part of rel.split(path.sep)) {
        current = path.join(current, part);
        let stat;
        try { stat = fs.lstatSync(current); }
        catch (e) { if (e.code === 'ENOENT') break; throw e; }
        if (!stat.isSymbolicLink()) continue;
        let real;
        try { real = fs.realpathSync(current); }
        catch (e) { throw new Error('Broken symbolic link in path'); }
        if (!isInside(realBase, real) || hasGitSegment(path.relative(realBase, real))) {
            throw new Error('Symbolic link leads outside the plugin');
        }
    }
    return abs;
}

module.exports = { checkName, checkNotCore, pluginDir, filePath, pluginRoot };
